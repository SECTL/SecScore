//! 桌面端自动更新。
//!
//! 流程：
//! 1. 解析目标版本：优先 SECTL `latest-tag`（服务端已按 stable / beta 通道算好），
//!    不可用时回落 GitHub Releases API，按 semver 自行计算。
//! 2. 拉取该版本 Release 里的 `latest.json` 清单，按下载源顺序（SECTL 镜像 →
//!    ghproxy.sectl.cn → GitHub 直连）逐个尝试；清单与安装包都走同一套源。
//! 3. 后台流式下载到磁盘，停滞或过慢时换下一个源；下载完用内置公钥做 minisign 验签，
//!    并核对签名里的文件名与版本号，防止「新版本号 + 旧安装包」的替换。
//! 4. 安装时机：应用真正退出时（不重启）、用户点「立即重启更新」或「重启应用」时
//!    （安装后自动拉起）；上次会话没装上的（例如直接关机），下次启动时先装再进入。
//!
//! 只有 Windows（NSIS）支持应用内安装；其它平台只做检查，提示前往下载页。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::Engine;
use futures_util::StreamExt;
use parking_lot::Mutex;
use semver::Version;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::AsyncWriteExt;

/// 更新包签名公钥（`tauri signer generate` 生成的 .pub 文件内容，base64）。
/// 私钥只存在发版机与 GitHub Secrets 中；更换密钥会导致旧客户端无法验签。
pub const UPDATER_PUBKEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDIwQ0QxMkUxN0U0REI0MTQKUldRVXRFMSs0UkxOSUNqTy83cUlpOU9xQkc1YVFvelBUWkk0a3V0Y1RWcEdLaU8rdFVKVlN5N1cK";

pub const STATE_EVENT: &str = "updater://state";

const PROJECT_SLUG: &str = "SecScore";
const GITHUB_REPO: &str = "SECTL/SecScore";
const SECTL_API_BASE: &str = "https://appwrite.sectl.cn";
const GHPROXY_PREFIX: &str = "https://ghproxy.sectl.cn/";
const MANIFEST_FILE: &str = "latest.json";
const PLATFORM_KEY: &str = "windows-x86_64";

const FIRST_CHECK_DELAY: Duration = Duration::from_secs(60);
const CHECK_INTERVAL: Duration = Duration::from_secs(6 * 60 * 60);
const RETRY_INTERVAL: Duration = Duration::from_secs(30 * 60);
const META_TIMEOUT: Duration = Duration::from_secs(10);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const STALL_TIMEOUT: Duration = Duration::from_secs(30);
const SPEED_WINDOW: Duration = Duration::from_secs(15);
const MIN_SPEED_BYTES_PER_SEC: u64 = 50 * 1024;
const MAX_INSTALLER_BYTES: u64 = 512 * 1024 * 1024;
const PROGRESS_EMIT_INTERVAL: Duration = Duration::from_millis(400);
const MAX_STARTUP_INSTALL_ATTEMPTS: u32 = 2;

const CONFIG_FILE: &str = "config.json";
const PENDING_DIR: &str = "pending";
const PENDING_META: &str = "pending.json";

// ---------------------------------------------------------------------------
// 类型
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum UpdateChannel {
    Stable,
    Beta,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum SourcePreference {
    #[default]
    Auto,
    Mirror,
    Ghproxy,
    Github,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum UpdateSource {
    Mirror,
    Ghproxy,
    Github,
}

impl UpdateSource {
    const ALL: [UpdateSource; 3] = [
        UpdateSource::Mirror,
        UpdateSource::Ghproxy,
        UpdateSource::Github,
    ];

    fn file_url(self, tag: &str, file: &str) -> String {
        let tag = urlencoding::encode(tag);
        let file = urlencoding::encode(file);
        match self {
            UpdateSource::Mirror => format!(
                "{SECTL_API_BASE}/api/software/update-file?projectSlug={PROJECT_SLUG}&tag={tag}&file={file}"
            ),
            UpdateSource::Ghproxy => format!(
                "{GHPROXY_PREFIX}github.com/{GITHUB_REPO}/releases/download/{tag}/{file}"
            ),
            UpdateSource::Github => {
                format!("https://github.com/{GITHUB_REPO}/releases/download/{tag}/{file}")
            }
        }
    }

    fn label(self) -> &'static str {
        match self {
            UpdateSource::Mirror => "SECTL 镜像",
            UpdateSource::Ghproxy => "GitHub 代理",
            UpdateSource::Github => "GitHub",
        }
    }
}

/// 持久化的更新设置（与工作区无关，切换班级不受影响）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct UpdaterConfig {
    /// `None` 表示跟随当前版本：正式版装机走 stable，测试版装机走 beta。
    pub channel: Option<UpdateChannel>,
    pub source: SourcePreference,
    pub auto_update: bool,
    /// 「自动」选源时记住上次成功的源，下次优先用。
    pub last_good_source: Option<UpdateSource>,
}

impl Default for UpdaterConfig {
    fn default() -> Self {
        Self {
            channel: None,
            source: SourcePreference::Auto,
            auto_update: true,
            last_good_source: None,
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterConfigPatch {
    pub channel: Option<UpdateChannel>,
    pub source: Option<SourcePreference>,
    pub auto_update: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum UpdaterStatus {
    Idle,
    Checking,
    UpToDate,
    /// 有新版本但未下载（关闭了自动更新，或当前平台不支持应用内安装）。
    Available,
    Downloading,
    /// 已下载并验签，等待安装时机。
    Ready,
    Error,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AvailableUpdate {
    pub version: String,
    pub tag: String,
    pub notes: Option<String>,
    pub pub_date: Option<String>,
    pub mandatory: bool,
    pub release_url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    pub downloaded: u64,
    pub total: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterState {
    pub supported: bool,
    pub status: UpdaterStatus,
    pub current_version: String,
    pub channel: UpdateChannel,
    pub source: SourcePreference,
    pub auto_update: bool,
    pub available: Option<AvailableUpdate>,
    pub progress: Option<DownloadProgress>,
    pub active_source: Option<UpdateSource>,
    pub last_checked_at: Option<String>,
    pub error: Option<String>,
}

/// 已下载、待安装的更新，落盘以便跨会话（关机后下次启动）安装。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PendingUpdate {
    version: String,
    tag: String,
    file_name: String,
    signature: String,
    notes: Option<String>,
    pub_date: Option<String>,
    mandatory: bool,
    #[serde(default)]
    install_attempts: u32,
}

impl PendingUpdate {
    fn to_available(&self) -> AvailableUpdate {
        AvailableUpdate {
            version: self.version.clone(),
            tag: self.tag.clone(),
            notes: self.notes.clone(),
            pub_date: self.pub_date.clone(),
            mandatory: self.mandatory,
            release_url: release_page_url(&self.tag),
        }
    }
}

/// Release 资产 `latest.json`，与 Tauri updater 静态清单格式兼容。
#[derive(Debug, Deserialize)]
struct Manifest {
    version: String,
    notes: Option<String>,
    pub_date: Option<String>,
    #[serde(default)]
    minimum_version: Option<String>,
    platforms: HashMap<String, ManifestPlatform>,
}

#[derive(Debug, Deserialize)]
struct ManifestPlatform {
    url: String,
    signature: String,
}

#[derive(Debug, Clone)]
struct ReleaseTarget {
    tag: String,
    version: Version,
}

// ---------------------------------------------------------------------------
// 纯函数（便于单测）
// ---------------------------------------------------------------------------

pub fn parse_version_tag(tag: &str) -> Option<Version> {
    let trimmed = tag.trim();
    let raw = trimmed.strip_prefix('v').unwrap_or(trimmed);
    Version::parse(raw).ok()
}

fn is_beta_prerelease(version: &Version) -> bool {
    let pre = version.pre.as_str();
    pre.starts_with("beta") || pre.starts_with("rc")
}

fn channel_accepts(channel: UpdateChannel, version: &Version) -> bool {
    if version.pre.is_empty() {
        return true;
    }
    channel == UpdateChannel::Beta && is_beta_prerelease(version)
}

fn default_channel_for(version: &Version) -> UpdateChannel {
    if version.pre.is_empty() {
        UpdateChannel::Stable
    } else {
        UpdateChannel::Beta
    }
}

fn pick_highest(candidates: impl IntoIterator<Item = ReleaseTarget>) -> Option<ReleaseTarget> {
    candidates
        .into_iter()
        .max_by(|a, b| a.version.cmp(&b.version))
}

fn release_page_url(tag: &str) -> String {
    format!("https://github.com/{GITHUB_REPO}/releases/tag/{tag}")
}

fn source_order(config: &UpdaterConfig) -> Vec<UpdateSource> {
    let mut order = Vec::with_capacity(3);
    let first = match config.source {
        SourcePreference::Auto => config.last_good_source,
        SourcePreference::Mirror => Some(UpdateSource::Mirror),
        SourcePreference::Ghproxy => Some(UpdateSource::Ghproxy),
        SourcePreference::Github => Some(UpdateSource::Github),
    };
    if let Some(source) = first {
        order.push(source);
    }
    for source in UpdateSource::ALL {
        if !order.contains(&source) {
            order.push(source);
        }
    }
    order
}

fn decode_base64_text(value: &str) -> Result<String, String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(value.trim())
        .map_err(|e| format!("base64 解码失败: {e}"))?;
    String::from_utf8(bytes).map_err(|_| "签名内容不是 UTF-8".to_string())
}

fn trusted_field<'a>(comment: &'a str, key: &str) -> Option<&'a str> {
    comment
        .split('\t')
        .find_map(|field| field.trim().strip_prefix(key))
}

/// 用内置公钥校验安装包，并核对签名里记录的文件名 / 版本号。
pub fn verify_installer(
    pubkey_b64: &str,
    bytes: &[u8],
    signature_b64: &str,
    file_name: &str,
    version: &str,
) -> Result<(), String> {
    let public_key = minisign_verify::PublicKey::decode(&decode_base64_text(pubkey_b64)?)
        .map_err(|e| format!("公钥无效: {e}"))?;
    let signature = minisign_verify::Signature::decode(&decode_base64_text(signature_b64)?)
        .map_err(|e| format!("签名格式无效: {e}"))?;
    public_key
        .verify(bytes, &signature, true)
        .map_err(|e| format!("签名校验失败: {e}"))?;

    // 只有验签通过后 trusted comment 才可信。
    let comment = signature.trusted_comment();
    if let Some(signed_version) = trusted_field(comment, "version:") {
        if signed_version != version {
            return Err(format!(
                "签名版本 {signed_version} 与清单版本 {version} 不一致"
            ));
        }
    }
    let signed_file = trusted_field(comment, "file:").ok_or("签名缺少文件名信息")?;
    if signed_file != file_name {
        return Err(format!(
            "签名文件名 {signed_file} 与安装包 {file_name} 不一致"
        ));
    }
    if !file_name.contains(&format!("_{version}_")) {
        return Err(format!("安装包 {file_name} 与版本 {version} 不匹配"));
    }
    Ok(())
}

fn now_string() -> String {
    chrono::Local::now().to_rfc3339()
}

// ---------------------------------------------------------------------------
// 服务
// ---------------------------------------------------------------------------

pub struct UpdaterService {
    app: AppHandle,
    dir: PathBuf,
    current_version: Version,
    config: Mutex<UpdaterConfig>,
    state: Mutex<UpdaterState>,
    pending: Mutex<Option<PendingUpdate>>,
    run_lock: tokio::sync::Mutex<()>,
    installer_launched: AtomicBool,
}

pub type SafeUpdater = Arc<UpdaterService>;

impl UpdaterService {
    pub fn new(app: &AppHandle) -> Result<SafeUpdater, String> {
        let dir = app
            .path()
            .app_local_data_dir()
            .map_err(|e| format!("无法获取本地数据目录: {e}"))?
            .join("updater");
        std::fs::create_dir_all(dir.join(PENDING_DIR))
            .map_err(|e| format!("无法创建更新目录: {e}"))?;

        let current_version = app.package_info().version.clone();
        let config: UpdaterConfig = std::fs::read_to_string(dir.join(CONFIG_FILE))
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default();
        let channel = config
            .channel
            .unwrap_or_else(|| default_channel_for(&current_version));

        let state = UpdaterState {
            supported: cfg!(target_os = "windows"),
            status: UpdaterStatus::Idle,
            current_version: current_version.to_string(),
            channel,
            source: config.source,
            auto_update: config.auto_update,
            available: None,
            progress: None,
            active_source: None,
            last_checked_at: None,
            error: None,
        };

        let service = Arc::new(Self {
            app: app.clone(),
            dir,
            current_version,
            config: Mutex::new(config),
            state: Mutex::new(state),
            pending: Mutex::new(None),
            run_lock: tokio::sync::Mutex::new(()),
            installer_launched: AtomicBool::new(false),
        });
        service.restore_pending();
        Ok(service)
    }

    pub fn snapshot(&self) -> UpdaterState {
        self.state.lock().clone()
    }

    fn set_state(&self, apply: impl FnOnce(&mut UpdaterState)) {
        let snapshot = {
            let mut state = self.state.lock();
            apply(&mut state);
            state.clone()
        };
        let _ = self.app.emit(STATE_EVENT, snapshot);
    }

    fn effective_channel(&self) -> UpdateChannel {
        self.config
            .lock()
            .channel
            .unwrap_or_else(|| default_channel_for(&self.current_version))
    }

    fn pending_dir(&self) -> PathBuf {
        self.dir.join(PENDING_DIR)
    }

    fn save_config(&self) {
        let text = match serde_json::to_string_pretty(&*self.config.lock()) {
            Ok(text) => text,
            Err(_) => return,
        };
        if let Err(error) = std::fs::write(self.dir.join(CONFIG_FILE), text) {
            eprintln!("[updater] 保存更新设置失败: {error}");
        }
    }

    pub fn update_config(self: &Arc<Self>, patch: UpdaterConfigPatch) -> UpdaterState {
        let channel_changed = {
            let mut config = self.config.lock();
            let before = config
                .channel
                .unwrap_or_else(|| default_channel_for(&self.current_version));
            if let Some(channel) = patch.channel {
                config.channel = Some(channel);
            }
            if let Some(source) = patch.source {
                config.source = source;
            }
            if let Some(auto_update) = patch.auto_update {
                config.auto_update = auto_update;
            }
            patch.channel.is_some_and(|channel| channel != before)
        };
        self.save_config();

        let config = self.config.lock().clone();
        let channel = self.effective_channel();
        self.set_state(|state| {
            state.channel = channel;
            state.source = config.source;
            state.auto_update = config.auto_update;
        });

        if channel_changed {
            self.spawn_check(false);
        }
        self.snapshot()
    }

    // ----- 待安装更新 -----------------------------------------------------

    fn clear_pending(&self) {
        *self.pending.lock() = None;
        let dir = self.pending_dir();
        if let Ok(entries) = std::fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }

    fn write_pending(&self, pending: &PendingUpdate) {
        if let Ok(text) = serde_json::to_string_pretty(pending) {
            let _ = std::fs::write(self.pending_dir().join(PENDING_META), text);
        }
    }

    fn verify_pending_file(&self, pending: &PendingUpdate) -> Result<PathBuf, String> {
        let path = self.pending_dir().join(&pending.file_name);
        let bytes = std::fs::read(&path).map_err(|e| format!("读取安装包失败: {e}"))?;
        verify_installer(
            UPDATER_PUBKEY,
            &bytes,
            &pending.signature,
            &pending.file_name,
            &pending.version,
        )?;
        Ok(path)
    }

    /// 启动时恢复上次会话下载好的更新；已装上或失效的直接清掉。
    fn restore_pending(&self) {
        let meta_path = self.pending_dir().join(PENDING_META);
        let Some(pending) = std::fs::read_to_string(&meta_path)
            .ok()
            .and_then(|text| serde_json::from_str::<PendingUpdate>(&text).ok())
        else {
            self.clear_pending();
            return;
        };

        let newer = Version::parse(&pending.version)
            .map(|version| version > self.current_version)
            .unwrap_or(false);
        if !newer || self.verify_pending_file(&pending).is_err() {
            self.clear_pending();
            return;
        }

        let available = pending.to_available();
        *self.pending.lock() = Some(pending);
        let mut state = self.state.lock();
        state.status = UpdaterStatus::Ready;
        state.available = Some(available);
    }

    // ----- 检查与下载 -----------------------------------------------------

    pub fn spawn_check(self: &Arc<Self>, manual: bool) {
        let service = self.clone();
        tauri::async_runtime::spawn(async move {
            service.check(manual).await;
        });
    }

    pub fn spawn_background_loop(self: &Arc<Self>) {
        let service = self.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(FIRST_CHECK_DELAY).await;
            loop {
                let auto_update = service.config.lock().auto_update;
                let ok = !auto_update || service.check(false).await;
                let wait = if ok { CHECK_INTERVAL } else { RETRY_INTERVAL };
                tokio::time::sleep(wait).await;
            }
        });
    }

    fn http_client(&self) -> Result<reqwest::Client, String> {
        reqwest::Client::builder()
            .user_agent(format!("SecScore-Updater/{}", self.current_version))
            .connect_timeout(CONNECT_TIMEOUT)
            .build()
            .map_err(|e| format!("创建网络客户端失败: {e}"))
    }

    /// 执行一次检查（必要时下载）。返回是否成功完成（用于决定下次重试间隔）。
    pub async fn check(self: &Arc<Self>, manual: bool) -> bool {
        let Ok(_guard) = self.run_lock.try_lock() else {
            return true;
        };
        let result = self.check_inner(manual).await;
        let checked_at = now_string();
        match result {
            Ok(()) => {
                self.set_state(|state| {
                    state.last_checked_at = Some(checked_at);
                    state.error = None;
                });
                true
            }
            Err(error) => {
                eprintln!("[updater] {error}");
                let has_ready = self.pending.lock().is_some();
                self.set_state(|state| {
                    state.last_checked_at = Some(checked_at);
                    state.progress = None;
                    state.error = Some(error);
                    // 已有待安装更新时，本次检查失败不影响它。
                    state.status = if has_ready {
                        UpdaterStatus::Ready
                    } else {
                        UpdaterStatus::Error
                    };
                });
                false
            }
        }
    }

    async fn check_inner(self: &Arc<Self>, manual: bool) -> Result<(), String> {
        self.set_state(|state| {
            if state.status != UpdaterStatus::Ready {
                state.status = UpdaterStatus::Checking;
            }
            state.error = None;
        });

        let client = self.http_client()?;
        let channel = self.effective_channel();
        let target = self.resolve_target(&client, channel).await?;

        let Some(target) = target.filter(|t| t.version > self.current_version) else {
            if self.pending.lock().is_some() {
                // 切回了更低的通道：已下载的更新不再适用。
                self.clear_pending();
            }
            self.set_state(|state| {
                state.status = UpdaterStatus::UpToDate;
                state.available = None;
                state.progress = None;
            });
            return Ok(());
        };

        // 已下载的就是目标版本：保持就绪。
        if let Some(pending) = self.pending.lock().clone() {
            if pending.version == target.version.to_string() {
                self.set_state(|state| {
                    state.status = UpdaterStatus::Ready;
                    state.available = Some(pending.to_available());
                });
                return Ok(());
            }
        }
        self.clear_pending();

        if !cfg!(target_os = "windows") {
            self.set_state(|state| {
                state.status = UpdaterStatus::Available;
                state.available = Some(AvailableUpdate {
                    version: target.version.to_string(),
                    tag: target.tag.clone(),
                    notes: None,
                    pub_date: None,
                    mandatory: false,
                    release_url: release_page_url(&target.tag),
                });
            });
            return Ok(());
        }

        let config = self.config.lock().clone();
        let order = source_order(&config);
        let (manifest, manifest_source) = self.fetch_manifest(&client, &target, &order).await?;

        let entry = manifest
            .platforms
            .get(PLATFORM_KEY)
            .ok_or("该版本没有 Windows 更新包")?;
        let file_name = entry
            .url
            .rsplit('/')
            .next()
            .filter(|name| !name.is_empty())
            .map(|name| {
                urlencoding::decode(name)
                    .map(|n| n.into_owned())
                    .unwrap_or_else(|_| name.to_string())
            })
            .ok_or("更新清单中的下载地址无效")?;
        if file_name.contains('/') || file_name.contains('\\') || file_name.contains("..") {
            return Err("更新清单中的文件名无效".into());
        }
        let mandatory = manifest
            .minimum_version
            .as_deref()
            .and_then(parse_version_tag)
            .is_some_and(|minimum| self.current_version < minimum);

        let mut pending = PendingUpdate {
            version: target.version.to_string(),
            tag: target.tag.clone(),
            file_name,
            signature: entry.signature.clone(),
            notes: manifest.notes.clone(),
            pub_date: manifest.pub_date.clone(),
            mandatory,
            install_attempts: 0,
        };

        if !config.auto_update && !manual {
            self.set_state(|state| {
                state.status = UpdaterStatus::Available;
                state.available = Some(pending.to_available());
            });
            return Ok(());
        }

        // 清单从哪个源拿到，下载就先试哪个源。
        let mut download_order = vec![manifest_source];
        download_order.extend(order.into_iter().filter(|s| *s != manifest_source));
        let source = self.download(&client, &pending, &download_order).await?;

        pending.install_attempts = 0;
        self.write_pending(&pending);
        *self.pending.lock() = Some(pending.clone());
        {
            let mut config = self.config.lock();
            config.last_good_source = Some(source);
        }
        self.save_config();
        self.set_state(|state| {
            state.status = UpdaterStatus::Ready;
            state.available = Some(pending.to_available());
            state.progress = None;
            state.active_source = Some(source);
        });
        Ok(())
    }

    async fn resolve_target(
        &self,
        client: &reqwest::Client,
        channel: UpdateChannel,
    ) -> Result<Option<ReleaseTarget>, String> {
        match self.resolve_from_sectl(client, channel).await {
            Ok(target) => Ok(target),
            Err(sectl_error) => {
                eprintln!("[updater] SECTL 版本接口不可用，回落 GitHub: {sectl_error}");
                self.resolve_from_github(client, channel)
                    .await
                    .map_err(|github_error| {
                        format!("无法获取最新版本（SECTL: {sectl_error}；GitHub: {github_error}）")
                    })
            }
        }
    }

    async fn resolve_from_sectl(
        &self,
        client: &reqwest::Client,
        channel: UpdateChannel,
    ) -> Result<Option<ReleaseTarget>, String> {
        let url = format!("{SECTL_API_BASE}/api/software/latest-tag?projectSlug={PROJECT_SLUG}");
        let body: serde_json::Value = client
            .get(url)
            .timeout(META_TIMEOUT)
            .send()
            .await
            .map_err(|e| e.to_string())?
            .error_for_status()
            .map_err(|e| e.to_string())?
            .json()
            .await
            .map_err(|e| e.to_string())?;

        let channels = body.get("channels").ok_or("响应缺少 channels")?;
        let read = |name: &str| -> Option<ReleaseTarget> {
            let tag = channels.get(name)?.get("tag")?.as_str()?;
            let version = parse_version_tag(tag)?;
            Some(ReleaseTarget {
                tag: tag.to_string(),
                version,
            })
        };

        let mut candidates = Vec::new();
        candidates.extend(read("stable"));
        if channel == UpdateChannel::Beta {
            candidates.extend(read("beta"));
        }
        Ok(pick_highest(
            candidates
                .into_iter()
                .filter(|t| channel_accepts(channel, &t.version)),
        ))
    }

    async fn resolve_from_github(
        &self,
        client: &reqwest::Client,
        channel: UpdateChannel,
    ) -> Result<Option<ReleaseTarget>, String> {
        #[derive(Deserialize)]
        struct GithubRelease {
            tag_name: String,
            draft: bool,
            prerelease: bool,
        }

        let url = format!("https://api.github.com/repos/{GITHUB_REPO}/releases?per_page=30");
        let releases: Vec<GithubRelease> = client
            .get(url)
            .header("Accept", "application/vnd.github+json")
            .timeout(META_TIMEOUT)
            .send()
            .await
            .map_err(|e| e.to_string())?
            .error_for_status()
            .map_err(|e| e.to_string())?
            .json()
            .await
            .map_err(|e| e.to_string())?;

        Ok(pick_highest(releases.into_iter().filter_map(|release| {
            if release.draft {
                return None;
            }
            let version = parse_version_tag(&release.tag_name)?;
            let is_stable = !release.prerelease && version.pre.is_empty();
            if !is_stable && channel != UpdateChannel::Beta {
                return None;
            }
            channel_accepts(channel, &version).then_some(ReleaseTarget {
                tag: release.tag_name,
                version,
            })
        })))
    }

    async fn fetch_manifest(
        &self,
        client: &reqwest::Client,
        target: &ReleaseTarget,
        order: &[UpdateSource],
    ) -> Result<(Manifest, UpdateSource), String> {
        let mut errors = Vec::new();
        for &source in order {
            let url = source.file_url(&target.tag, MANIFEST_FILE);
            let result = async {
                let manifest: Manifest = client
                    .get(&url)
                    .timeout(META_TIMEOUT)
                    .send()
                    .await
                    .map_err(|e| e.to_string())?
                    .error_for_status()
                    .map_err(|e| e.to_string())?
                    .json()
                    .await
                    .map_err(|e| format!("清单解析失败: {e}"))?;
                let version = parse_version_tag(&manifest.version).ok_or("清单版本号无效")?;
                if version != target.version {
                    return Err(format!(
                        "清单版本 {} 与目标版本 {} 不一致",
                        manifest.version, target.version
                    ));
                }
                Ok::<_, String>(manifest)
            }
            .await;
            match result {
                Ok(manifest) => return Ok((manifest, source)),
                Err(error) => errors.push(format!("{}: {error}", source.label())),
            }
        }
        Err(format!("获取更新清单失败（{}）", errors.join("；")))
    }

    async fn download(
        &self,
        client: &reqwest::Client,
        pending: &PendingUpdate,
        order: &[UpdateSource],
    ) -> Result<UpdateSource, String> {
        let final_path = self.pending_dir().join(&pending.file_name);
        let part_path = self
            .pending_dir()
            .join(format!("{}.part", pending.file_name));
        let mut errors = Vec::new();

        for (index, &source) in order.iter().enumerate() {
            let is_last = index + 1 == order.len();
            self.set_state(|state| {
                state.status = UpdaterStatus::Downloading;
                state.available = Some(pending.to_available());
                state.active_source = Some(source);
                state.progress = Some(DownloadProgress {
                    downloaded: 0,
                    total: None,
                });
            });

            let url = source.file_url(&pending.tag, &pending.file_name);
            let result = self
                .download_once(client, &url, &part_path, !is_last)
                .await
                .and_then(|()| {
                    let bytes = std::fs::read(&part_path).map_err(|e| e.to_string())?;
                    verify_installer(
                        UPDATER_PUBKEY,
                        &bytes,
                        &pending.signature,
                        &pending.file_name,
                        &pending.version,
                    )
                });

            match result {
                Ok(()) => {
                    std::fs::rename(&part_path, &final_path)
                        .map_err(|e| format!("保存安装包失败: {e}"))?;
                    return Ok(source);
                }
                Err(error) => {
                    let _ = std::fs::remove_file(&part_path);
                    eprintln!("[updater] 从 {} 下载失败: {error}", source.label());
                    errors.push(format!("{}: {error}", source.label()));
                }
            }
        }
        Err(format!("下载更新失败（{}）", errors.join("；")))
    }

    /// 流式下载到 `dest`。`allow_slow_abort` 为真时，速度持续过低就放弃，换下一个源。
    async fn download_once(
        &self,
        client: &reqwest::Client,
        url: &str,
        dest: &Path,
        allow_slow_abort: bool,
    ) -> Result<(), String> {
        let response = tokio::time::timeout(STALL_TIMEOUT, client.get(url).send())
            .await
            .map_err(|_| "连接超时".to_string())?
            .map_err(|e| e.to_string())?
            .error_for_status()
            .map_err(|e| e.to_string())?;

        let total = response.content_length();
        if total.is_some_and(|size| size > MAX_INSTALLER_BYTES) {
            return Err("安装包大小异常".into());
        }

        let mut file = tokio::fs::File::create(dest)
            .await
            .map_err(|e| format!("创建临时文件失败: {e}"))?;
        let mut stream = response.bytes_stream();
        let mut downloaded: u64 = 0;
        let mut window_start = Instant::now();
        let mut window_bytes: u64 = 0;
        let mut last_emit = Instant::now();

        loop {
            let next = tokio::time::timeout(STALL_TIMEOUT, stream.next())
                .await
                .map_err(|_| "下载停滞".to_string())?;
            let Some(chunk) = next else { break };
            let chunk = chunk.map_err(|e| e.to_string())?;

            downloaded += chunk.len() as u64;
            window_bytes += chunk.len() as u64;
            if downloaded > MAX_INSTALLER_BYTES {
                return Err("安装包大小异常".into());
            }
            file.write_all(&chunk)
                .await
                .map_err(|e| format!("写入安装包失败: {e}"))?;

            let elapsed = window_start.elapsed();
            if elapsed >= SPEED_WINDOW {
                let speed = window_bytes / elapsed.as_secs().max(1);
                if allow_slow_abort && speed < MIN_SPEED_BYTES_PER_SEC {
                    return Err(format!("速度过慢（{} KB/s）", speed / 1024));
                }
                window_start = Instant::now();
                window_bytes = 0;
            }

            if last_emit.elapsed() >= PROGRESS_EMIT_INTERVAL {
                last_emit = Instant::now();
                self.set_state(|state| {
                    state.progress = Some(DownloadProgress { downloaded, total });
                });
            }
        }

        file.flush().await.map_err(|e| e.to_string())?;
        if total.is_some_and(|size| size != downloaded) {
            return Err("下载不完整".into());
        }
        Ok(())
    }

    // ----- 安装 -------------------------------------------------------------

    /// 启动安装器。成功后调用方必须立即退出进程，让安装器覆盖文件。
    fn launch_installer(&self, relaunch: bool) -> Result<(), String> {
        if self.installer_launched.load(Ordering::SeqCst) {
            return Ok(());
        }
        let pending = self.pending.lock().clone().ok_or("没有待安装的更新")?;
        let path = self.verify_pending_file(&pending)?;
        launch_nsis_installer(&path, relaunch)?;
        self.installer_launched.store(true, Ordering::SeqCst);
        Ok(())
    }

    /// 用户点击「立即重启更新」。成功时返回后由调用方退出应用。
    pub fn install_now(&self) -> Result<(), String> {
        self.launch_installer(true)
    }

    pub fn installer_launched(&self) -> bool {
        self.installer_launched.load(Ordering::SeqCst)
    }

    /// 应用退出 / 重启时调用：有就绪更新就装上。返回 true 表示安装器已启动，
    /// 调用方应直接结束进程（重启的情况由安装器负责拉起新版本）。
    pub fn install_on_exit(&self, restarting: bool) -> bool {
        if self.installer_launched() {
            return true;
        }
        if !self.config.lock().auto_update || self.pending.lock().is_none() {
            return false;
        }
        match self.launch_installer(restarting) {
            Ok(()) => true,
            Err(error) => {
                eprintln!("[updater] 退出时安装失败: {error}");
                false
            }
        }
    }

    /// 启动时：上次会话已下载但没装上（例如直接关机）的更新，先装再进入应用。
    /// 失败次数有上限，避免安装器出错时每次启动都卡在安装。
    pub fn install_on_startup(&self) -> bool {
        if !self.config.lock().auto_update {
            return false;
        }
        let Some(mut pending) = self.pending.lock().clone() else {
            return false;
        };
        if pending.install_attempts >= MAX_STARTUP_INSTALL_ATTEMPTS {
            return false;
        }
        pending.install_attempts += 1;
        self.write_pending(&pending);
        *self.pending.lock() = Some(pending);

        match self.launch_installer(true) {
            Ok(()) => true,
            Err(error) => {
                eprintln!("[updater] 启动时安装失败: {error}");
                false
            }
        }
    }
}

#[cfg(target_os = "windows")]
fn launch_nsis_installer(path: &Path, relaunch: bool) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOW;

    fn wide(value: &std::ffi::OsStr) -> Vec<u16> {
        value.encode_wide().chain(std::iter::once(0)).collect()
    }

    // 与 tauri-plugin-updater 一致：/P 被动模式（只显示进度），/UPDATE 更新模式，/R 装完拉起。
    let parameters = if relaunch {
        "/P /UPDATE /R"
    } else {
        "/P /UPDATE"
    };
    let verb = wide(std::ffi::OsStr::new("open"));
    let file = wide(path.as_os_str());
    let parameters = wide(std::ffi::OsStr::new(parameters));

    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            verb.as_ptr(),
            file.as_ptr(),
            parameters.as_ptr(),
            std::ptr::null(),
            SW_SHOW,
        )
    };
    if result as isize <= 32 {
        return Err(format!(
            "启动安装器失败: {}",
            std::io::Error::last_os_error()
        ));
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
fn launch_nsis_installer(_path: &Path, _relaunch: bool) -> Result<(), String> {
    Err("当前平台不支持应用内安装更新".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    // 用测试密钥对签名的 "hello\n"，文件名 SecScore_9.9.9_x64-setup.exe。
    const TEST_PUBKEY: &str = UPDATER_PUBKEY;
    const TEST_SIGNATURE: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVRVXRFMSs0UkxOSUxMMnB6aFcwSGFFZzRQSmNqNTg2Skkrc0VZc2tIQWJDNjdBd1pPd2pGdTYwaFlWRjVpaDF0YVlmZnNhZFpVdk9pak55UXhuVHFsVXJJNlFSUGtEN3dRPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk2MzA3ODE3CWZpbGU6U2VjU2NvcmVfOS45LjlfeDY0LXNldHVwLmV4ZQpsK3BzbllwenFYc0t2b0NhRzR4Nm1KS3FqMTNmdVJ0dlU0aEhvWHRQOXJaV25ZbHhrbG5Ib1F3dmo0OWlWUU9DTzREY0E4dVNuUml4dEZPNFloNmhBZz09Cg==";
    const FILE: &str = "SecScore_9.9.9_x64-setup.exe";

    #[test]
    fn verifies_valid_installer() {
        assert!(verify_installer(TEST_PUBKEY, b"hello\n", TEST_SIGNATURE, FILE, "9.9.9").is_ok());
    }

    #[test]
    fn rejects_tampered_bytes() {
        assert!(verify_installer(TEST_PUBKEY, b"hacked\n", TEST_SIGNATURE, FILE, "9.9.9").is_err());
    }

    #[test]
    fn rejects_mismatched_file_or_version() {
        assert!(verify_installer(
            TEST_PUBKEY,
            b"hello\n",
            TEST_SIGNATURE,
            "SecScore_9.9.10_x64-setup.exe",
            "9.9.10"
        )
        .is_err());
        assert!(verify_installer(TEST_PUBKEY, b"hello\n", TEST_SIGNATURE, FILE, "9.9.10").is_err());
    }

    #[test]
    fn pubkey_matches_tauri_conf() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
        assert_eq!(
            conf["plugins"]["updater"]["pubkey"].as_str(),
            Some(UPDATER_PUBKEY),
            "tauri.conf.json 中的 updater 公钥必须与 UPDATER_PUBKEY 一致"
        );
    }

    #[test]
    fn channel_rules() {
        let stable = parse_version_tag("v1.2.0").unwrap();
        let beta = parse_version_tag("v1.3.0-beta.1").unwrap();
        let alpha = parse_version_tag("v1.3.0-alpha.1").unwrap();
        assert!(channel_accepts(UpdateChannel::Stable, &stable));
        assert!(!channel_accepts(UpdateChannel::Stable, &beta));
        assert!(channel_accepts(UpdateChannel::Beta, &beta));
        assert!(!channel_accepts(UpdateChannel::Beta, &alpha));
        assert_eq!(default_channel_for(&beta), UpdateChannel::Beta);
        assert!(parse_version_tag("v1.0.2.202").is_none());
    }

    #[test]
    fn beta_channel_prefers_newer_stable() {
        let picked = pick_highest([
            ReleaseTarget {
                tag: "v1.3.0-beta.2".into(),
                version: parse_version_tag("v1.3.0-beta.2").unwrap(),
            },
            ReleaseTarget {
                tag: "v1.3.0".into(),
                version: parse_version_tag("v1.3.0").unwrap(),
            },
        ])
        .unwrap();
        assert_eq!(picked.tag, "v1.3.0");
    }

    #[test]
    fn source_order_respects_preference() {
        let mut config = UpdaterConfig::default();
        assert_eq!(
            source_order(&config),
            vec![
                UpdateSource::Mirror,
                UpdateSource::Ghproxy,
                UpdateSource::Github
            ]
        );
        config.last_good_source = Some(UpdateSource::Ghproxy);
        assert_eq!(source_order(&config)[0], UpdateSource::Ghproxy);
        config.source = SourcePreference::Github;
        assert_eq!(
            source_order(&config),
            vec![
                UpdateSource::Github,
                UpdateSource::Mirror,
                UpdateSource::Ghproxy
            ]
        );
    }
}
