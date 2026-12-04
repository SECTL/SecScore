# 发版与自动更新

## 版本号规范

- 只用严格 SemVer，tag 一律加 `v` 前缀。
- 正式版：`v1.2.0`，进入 **stable（正式版）** 渠道。
- 测试版：`v1.2.0-beta.1`、`v1.2.0-rc.1`，进入 **beta（测试版）** 渠道。
- 不再使用 `v1.0.2.202`、`1.0.2`、`v1.0.1-stable` 这类写法；脚本和 CI 会直接拒绝。
- 版本号只由 `pnpm release` 修改，四处保持一致：`package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`。

## 发版步骤

1. 在 main 上、工作区干净、已与远端同步：

   ```bash
   pnpm release 1.2.0-beta.1 --dry-run   # 先预览更新日志
   pnpm release 1.2.0-beta.1             # 确认后提交、打 tag、推送
   ```

   脚本会提交 `chore(release): 发布 v1.2.0-beta.1` 并推送 tag。

2. 推送 tag 触发 GitHub Actions `release`：构建 Windows NSIS 安装包、用更新密钥签名、生成 `latest.json` 更新清单，并创建 **Release 草稿**（测试版自动勾选 prerelease）。

3. 在 GitHub 上检查草稿：安装包、`.sig`、`latest.json` 齐全，更新日志无误后点 **Publish**。
   草稿对客户端不可见，Publish 是唯一的发版闸门。

4. 发布后客户端在下一次检查（启动 1 分钟后，之后每 6 小时）时发现更新。

其它：

- **重新构建已有 tag**：在 Actions 中手动运行 `release`，填写 tag；可在 `platforms` 里追加 `mac,linux,android`。
- **强制更新**：手动运行时填写 `minimum_version`，或设置仓库变量 `UPDATER_MINIMUM_VERSION`。低于该版本的客户端会看到「当前版本已停止支持」的强提示（仍可推迟到退出时安装）。
- **撤回有问题的版本**：把 Release 改回草稿或删除。客户端不会降级，修复方式是尽快发一个更高的版本。

## 客户端更新逻辑

- **渠道**：stable 只收正式版；beta 取「最新正式版」和「最新 beta」中更高的那个。从 beta 切回 stable 不会降级，等正式版追上来再更新。正式版装机默认 stable，测试版装机默认 beta。
- **版本来源**：优先查 SECTL `/api/software/latest-tag`，不可用时回落 GitHub Releases API。
- **下载源**（设置 → 关于 → 软件更新 → 下载源）：
  - 自动：SECTL 镜像（`/api/software/update-file`，未镜像时由服务端 302 到 GitHub）→ `ghproxy.sectl.cn` → GitHub 直连。上次成功的源下次优先用。
  - 下载失败、连续 30 秒无数据、15 秒内平均低于 50 KB/s、或验签失败时，自动换下一个源。
  - 每个安装包都用内置公钥做 minisign 验签，并核对签名里的文件名和版本号，所以镜像和代理无法篡改安装包。
- **安装时机**（仅 Windows）：后台下载、验签后标记为「已就绪」，侧边栏出现提示，不会弹窗打断：
  - 用户从托盘或设置里「退出」应用时静默安装，安装后不自动打开；
  - 用户点「立即重启更新」或「重启应用」时安装，装完自动打开新版本；
  - 没装上就关机的，下次启动时先安装再进入（最多尝试 2 次）。
- **数据备份**：新版本第一次启动、打开数据库之前，把 `data.sql*` 和 `workspace/` 备份到数据目录下的 `backups/pre-<版本>-from-<旧版本>-<时间>/`，保留最近 3 份。
- macOS / Linux / Android 只检查新版本并提示前往下载页，不做应用内安装。

## 更新签名密钥（重要）

- 公钥写在 `src-tauri/tauri.conf.json` 的 `plugins.updater.pubkey` 和 `src-tauri/src/services/updater.rs` 的 `UPDATER_PUBKEY` 中，两处必须一致（有单元测试检查）。
- 私钥与密码保存在 GitHub Secrets：`TAURI_SIGNING_PRIVATE_KEY`、`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。
- **私钥一旦丢失或泄露，已安装的客户端将无法再自动更新**（只能让用户手动重装带新公钥的版本）。请离线备份私钥和密码，不要提交到仓库。
- 本地签名测试：`pnpm tauri signer sign -f <私钥文件> <文件>`。

## SECTL 镜像

- `scripts/sync-software-distribution.mjs`（SECTL-One-Stop）会把最新正式版和领先的预发布版的全部 Release 资产（含 `latest.json`、`.sig`）同步到 stk.sectl.cn，客户端无需额外配置。
- 需要服务器上的 api-proxy 放行 `GET /api/software/update-file`（SECTL-One-Stop `server/api-proxy-update-file-route.patch.mjs`）。未放行时客户端会自动改走 ghproxy / GitHub。
