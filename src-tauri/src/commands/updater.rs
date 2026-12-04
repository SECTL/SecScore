use tauri::{AppHandle, State};

use crate::services::updater::{SafeUpdater, UpdaterConfigPatch, UpdaterState};

use super::response::IpcResponse;

#[tauri::command]
pub async fn updater_get_state(
    updater: State<'_, SafeUpdater>,
) -> Result<IpcResponse<UpdaterState>, String> {
    Ok(IpcResponse::success(updater.snapshot()))
}

/// 手动检查：后台执行，进度通过 `updater://state` 事件推送。
#[tauri::command]
pub async fn updater_check(
    updater: State<'_, SafeUpdater>,
) -> Result<IpcResponse<UpdaterState>, String> {
    updater.spawn_check(true);
    Ok(IpcResponse::success(updater.snapshot()))
}

#[tauri::command]
pub async fn updater_set_config(
    updater: State<'_, SafeUpdater>,
    patch: UpdaterConfigPatch,
) -> Result<IpcResponse<UpdaterState>, String> {
    Ok(IpcResponse::success(updater.update_config(patch)))
}

/// 立即安装已下载的更新：启动安装器后退出，安装完成后由安装器拉起新版本。
#[tauri::command]
pub async fn updater_install_now(
    app: AppHandle,
    updater: State<'_, SafeUpdater>,
) -> Result<IpcResponse<()>, String> {
    match updater.install_now() {
        Ok(()) => {
            app.exit(0);
            Ok(IpcResponse::success_empty())
        }
        Err(error) => Ok(IpcResponse::error(&error)),
    }
}
