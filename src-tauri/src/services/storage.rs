use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

/// 应用数据目录布局。
///
/// 安装版（release）使用 Tauri 的 `app_data_dir`，目录结构为：
/// `<app_data_dir>/data/data.sql` 与 `<app_data_dir>/data/workspace/`。
///
/// 开发版默认沿用原有的本地隔离布局：`data.sql` 与 `.secscore-workspace/`。
/// 通过环境变量可显式切换到安装版数据目录：
/// - `SECSCORE_DATA_DIR`：直接指向包含 `data.sql` 与 `workspace/` 的数据根目录；
/// - `SECSCORE_USE_INSTALLED_DATA`：任意非空值即让 debug 构建使用标准 `app_data_dir/data`。
pub struct StorageLayout {
    data_root: PathBuf,
    workspace_root: PathBuf,
}

impl StorageLayout {
    /// `data.sql` 所在的数据根目录。
    ///
    /// 开发隔离模式下为空路径，表示当前工作目录。
    pub fn data_root(&self) -> &Path {
        &self.data_root
    }

    pub fn workspace_root(&self) -> &Path {
        &self.workspace_root
    }

    pub fn legacy_db_path(&self) -> PathBuf {
        self.data_root.join("data.sql")
    }

    pub fn ensure_data_dir(&self) -> Result<(), String> {
        if self.data_root.as_os_str().is_empty() {
            return Ok(());
        }
        fs::create_dir_all(&self.data_root)
            .map_err(|e| format!("Failed to create data directory: {}", e))
    }
}

pub fn resolve_storage_layout(app_handle: &AppHandle) -> Result<StorageLayout, String> {
    if let Some(custom_root) = env::var_os("SECSCORE_DATA_DIR") {
        let root = PathBuf::from(custom_root);
        return Ok(StorageLayout {
            data_root: root.clone(),
            workspace_root: root.join("workspace"),
        });
    }

    let installed_data_dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app data directory: {}", e))?
        .join("data");

    let use_installed_data = !cfg!(all(debug_assertions, desktop))
        || env::var_os("SECSCORE_USE_INSTALLED_DATA").is_some();

    if use_installed_data {
        Ok(StorageLayout {
            data_root: installed_data_dir.clone(),
            workspace_root: installed_data_dir.join("workspace"),
        })
    } else {
        Ok(StorageLayout {
            data_root: PathBuf::new(),
            workspace_root: PathBuf::from(".secscore-workspace"),
        })
    }
}

pub fn local_sqlite_path(app_handle: &AppHandle) -> Result<String, String> {
    let layout = resolve_storage_layout(app_handle)?;
    layout.ensure_data_dir()?;
    let db_path = layout.legacy_db_path();
    db_path
        .to_str()
        .map(|s| s.to_string())
        .ok_or_else(|| "Invalid sqlite database path".to_string())
}

const LAST_RUN_VERSION_FILE: &str = ".last_run_version";
const BACKUP_DIR: &str = "backups";
const MAX_VERSION_BACKUPS: usize = 3;

/// 版本变化（自动更新或手动重装）后首次启动、尚未打开数据库与执行迁移前，
/// 把 `data.sql` 与 `workspace/` 整体复制到 `backups/pre-<版本>-<时间>/`，只保留最近几份。
///
/// 开发隔离模式（数据根为空路径）不做备份。失败只记录日志，不阻断启动。
pub fn backup_data_on_version_change(layout: &StorageLayout, current_version: &str) {
    if layout.data_root.as_os_str().is_empty() {
        return;
    }
    let marker = layout.data_root.join(LAST_RUN_VERSION_FILE);
    let last_version = fs::read_to_string(&marker)
        .ok()
        .map(|text| text.trim().to_string());
    if last_version.as_deref() == Some(current_version) {
        return;
    }

    let has_data = layout.legacy_db_path().exists() || layout.workspace_root.exists();
    if has_data {
        let label = last_version.as_deref().unwrap_or("unknown");
        let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
        let target = layout
            .data_root
            .join(BACKUP_DIR)
            .join(format!("pre-{current_version}-from-{label}-{stamp}"));
        match copy_data_files(layout, &target) {
            Ok(()) => prune_version_backups(&layout.data_root.join(BACKUP_DIR)),
            Err(error) => {
                eprintln!("[storage] 升级前备份失败: {error}");
                let _ = fs::remove_dir_all(&target);
                return;
            }
        }
    }

    if let Err(error) = fs::write(&marker, current_version) {
        eprintln!("[storage] 写入版本标记失败: {error}");
    }
}

fn copy_data_files(layout: &StorageLayout, target: &Path) -> Result<(), String> {
    fs::create_dir_all(target).map_err(|e| e.to_string())?;
    let data_root = &layout.data_root;
    if let Ok(entries) = fs::read_dir(data_root) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let is_db_file = name.to_str().is_some_and(|n| n.starts_with("data.sql"));
            if is_db_file && entry.path().is_file() {
                fs::copy(entry.path(), target.join(&name)).map_err(|e| e.to_string())?;
            }
        }
    }
    if layout.workspace_root.is_dir() {
        copy_dir_recursive(&layout.workspace_root, &target.join("workspace"))?;
    }
    Ok(())
}

fn copy_dir_recursive(from: &Path, to: &Path) -> Result<(), String> {
    fs::create_dir_all(to).map_err(|e| e.to_string())?;
    for entry in fs::read_dir(from).map_err(|e| e.to_string())?.flatten() {
        let path = entry.path();
        let dest = to.join(entry.file_name());
        if path.is_dir() {
            copy_dir_recursive(&path, &dest)?;
        } else if path.is_file() {
            fs::copy(&path, &dest).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn prune_version_backups(backup_root: &Path) {
    let Ok(entries) = fs::read_dir(backup_root) else {
        return;
    };
    let mut backups: Vec<PathBuf> = entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| {
            path.is_dir()
                && path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.starts_with("pre-"))
        })
        .collect();
    backups.sort_by_key(|path| fs::metadata(path).and_then(|meta| meta.modified()).ok());
    let excess = backups.len().saturating_sub(MAX_VERSION_BACKUPS);
    for path in backups.into_iter().take(excess) {
        let _ = fs::remove_dir_all(path);
    }
}
