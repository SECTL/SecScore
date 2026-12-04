pub mod commands;
pub mod db;
pub mod models;
pub mod services;
pub mod state;
pub mod utils;

use crate::db::connection::DatabaseType;
use crate::db::migration::run_migration;
use crate::services::settings::{SettingsKey, SettingsValue};
use crate::services::updater::{SafeUpdater, UpdaterService};
use crate::services::WorkspaceService;
use crate::{commands::*, state::AppState};
use parking_lot::RwLock;
use std::sync::Arc;
use tauri::Emitter;
#[cfg(desktop)]
use tauri::{
    image::Image,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    WindowEvent,
};
use tauri::{App, Manager};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();

    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
    }));

    builder
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_deep_link::init())
        .setup(|app| {
            let state = AppState::new(app.handle().clone());
            app.manage(Arc::new(RwLock::new(state)));
            setup_app(app)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            deep_link_take_pending_invites,
            student_query,
            student_create,
            student_update,
            student_delete,
            student_import_from_xlsx,
            student_fetch_banyou_cookie_with_browser,
            student_fetch_banyou_classrooms,
            student_fetch_banyou_classroom_detail,
            tags_get_all,
            tags_get_by_student,
            tags_create,
            tags_delete,
            tags_update_student_tags,
            reason_query,
            reason_create,
            reason_update,
            reason_delete,
            reward_setting_query,
            reward_setting_create,
            reward_setting_update,
            reward_setting_delete,
            reward_redeem,
            reward_redemption_query,
            event_query,
            event_create,
            event_delete,
            event_query_by_student,
            leaderboard_query,
            group_score_query,
            group_score_create,
            group_score_rename,
            db_settlement_query,
            db_settlement_create,
            db_settlement_leaderboard,
            settings_get_all,
            settings_get,
            settings_set,
            settings_get_system_fonts,
            auth_get_status,
            auth_login,
            auth_logout,
            auth_set_passwords,
            auth_generate_recovery,
            auth_reset_by_recovery,
            auth_clear_all,
            oauth_get_authorization_url,
            oauth_exchange_code,
            oauth_get_user_info,
            oauth_refresh_token,
            oauth_revoke_token,
            oauth_introspect_token,
            oauth_start_callback_server,
            oauth_open_browser,
            oauth_log_error,
            oauth_stop_callback_server,
            oauth_report_online,
            oauth_get_device_uuid,
            oauth_get_storage_usage,
            oauth_save_login_state,
            oauth_load_login_state,
            oauth_clear_login_state,
            theme_list,
            theme_current,
            theme_set,
            theme_save,
            theme_delete,
            auto_score_get_rules,
            auto_score_add_rule,
            auto_score_update_rule,
            auto_score_delete_rule,
            auto_score_toggle_rule,
            auto_score_get_status,
            auto_score_sort_rules,
            auto_score_query_batches,
            auto_score_rollback_batch,
            auto_score_apply_backfill,
            board_get_configs,
            board_save_configs,
            board_query_sql,
            log_query,
            log_clear,
            log_set_level,
            log_write,
            plugin_get_all,
            plugin_get,
            plugin_get_stats,
            plugin_toggle,
            plugin_install,
            plugin_uninstall,
            plugin_load_manifest,
            plugin_get_dir,
            plugin_get_list,
            plugin_get_runtime_modules,
            data_export_json,
            data_import_json,
            window_minimize,
            window_maximize,
            window_close,
            window_is_maximized,
            window_open_management,
            window_open_report,
            toggle_devtools,
            window_resize,
            window_set_resizable,
            db_test_connection,
            db_switch_connection,
            db_use_local_sqlite,
            db_get_status,
            workspace_get_state,
            workspace_create_local_class,
            workspace_switch_class,
            workspace_switch_account,
            workspace_upsert_sectl_account,
            workspace_remove_account,
            workspace_add_online_class,
            workspace_upsert_online_class,
            workspace_upsert_online_classes,
            workspace_mark_class_online,
            workspace_rename_class,
            workspace_update_class_code,
            workspace_mark_class_deleted,
            workspace_leave_class,
            db_sync,
            db_sync_preview,
            db_sync_apply,
            sync_apply_remote_operation,
            sync_apply_snapshot,
            fs_get_config_structure,
            fs_read_json,
            fs_write_json,
            fs_read_text,
            fs_write_text,
            fs_delete_file,
            fs_list_files,
            fs_file_exists,
            fs_open_path,
            http_server_start,
            http_server_refresh_token,
            http_server_stop,
            http_server_status,
            mcp_server_start,
            mcp_server_stop,
            mcp_server_status,
            rest_api_start,
            rest_api_stop,
            rest_api_status,
            rest_api_generate_token,
            quick_student_remove,
            register_url_protocol,
            check_url_protocol_status,
            unregister_url_protocol,
            check_elevation,
            request_elevation,
            app_quit,
            app_restart,
            updater_get_state,
            updater_check,
            updater_set_config,
            updater_install_now,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { code, .. } = &event {
                // 退出 / 重启时安装已就绪的更新：重启的情况由安装器装完后拉起新版本，
                // 这里直接结束进程，避免与 Tauri 自己的重启抢着启动。
                let restarting = *code == Some(tauri::RESTART_EXIT_CODE);
                if let Some(updater) = app.try_state::<SafeUpdater>() {
                    if updater.install_on_exit(restarting) {
                        std::process::exit(0);
                    }
                }
            }
        });
}

pub fn setup_app(app: &mut App) -> Result<(), Box<dyn std::error::Error>> {
    // 主窗口由静态配置创建。Windows/Linux 在窗口显示前移除系统装饰，
    // 让前端的 ss-app-header 成为唯一标题栏；macOS 保留 Overlay 红绿灯。
    #[cfg(not(target_os = "macos"))]
    if let Some(window) = app.get_webview_window("main") {
        window.set_decorations(false)?;
    }

    setup_updater(app)?;

    setup_database(app)?;

    setup_tray(app)?;

    setup_window_events(app)?;

    setup_deep_link(app)?;

    setup_lan_http_server(app)?;

    setup_rest_api_server(app)?;

    Ok(())
}

/// 初始化自动更新。上次会话下载好、还没装上的更新（例如直接关机）在这里交给安装器，
/// 随即退出进程，安装完成后由安装器重新拉起应用；此时尚未打开数据库。
fn setup_updater(app: &mut App) -> Result<(), Box<dyn std::error::Error>> {
    let updater = UpdaterService::new(app.handle())?;
    app.manage(updater.clone());

    #[cfg(desktop)]
    {
        if updater.install_on_startup() {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.hide();
            }
            std::process::exit(0);
        }
        // 开发构建不做后台自动检查，避免干扰调试；手动检查仍可用。
        if !cfg!(debug_assertions) {
            updater.spawn_background_loop();
        }
    }

    Ok(())
}

fn setup_rest_api_server(app: &mut App) -> Result<(), Box<dyn std::error::Error>> {
    let handle = app.handle().clone();
    let state = handle.state::<crate::state::SafeAppState>().inner().clone();

    tauri::async_runtime::spawn(async move {
        if let Err(error) = crate::commands::rest_api_start_from_settings(state).await {
            eprintln!("Failed to start REST API server: {}", error);
        }
    });

    Ok(())
}

fn setup_lan_http_server(app: &mut App) -> Result<(), Box<dyn std::error::Error>> {
    let handle = app.handle().clone();
    let state = handle.state::<crate::state::SafeAppState>().inner().clone();

    tauri::async_runtime::spawn(async move {
        let enabled = {
            let state_guard = state.read();
            let db_conn = state_guard.db.read().clone();
            let mut settings = state_guard.settings.write();
            settings.attach_db(db_conn);
            if settings.initialize().await.is_err() {
                false
            } else {
                matches!(
                    settings.get_value(SettingsKey::LanAccessEnabled),
                    SettingsValue::Boolean(true)
                )
            }
        };

        if enabled {
            if let Err(error) =
                crate::commands::http_server_start_from_settings(handle.clone(), state.clone())
                    .await
            {
                eprintln!("Failed to start LAN server from settings: {}", error);
            }
        }
    });

    Ok(())
}

/// 尚未被前端处理的班级邀请深链接（`secscore://invite/<token>`）。
///
/// 冷启动时操作系统可能在前端注册监听之前就投递链接，事件会丢失；
/// 因此邀请链接先缓存在这里，由前端就绪后通过命令取走。
#[derive(Default)]
pub struct PendingInviteLinks(pub parking_lot::Mutex<Vec<String>>);

const MAX_PENDING_INVITE_LINKS: usize = 8;

fn is_invite_deep_link(url: &str) -> bool {
    url.starts_with("secscore://invite/")
}

fn remember_invite_link(handle: &tauri::AppHandle, url: &str) {
    if !is_invite_deep_link(url) {
        return;
    }
    if let Some(pending) = handle.try_state::<PendingInviteLinks>() {
        let mut links = pending.0.lock();
        if !links.iter().any(|existing| existing == url) {
            links.push(url.to_string());
        }
        let overflow = links.len().saturating_sub(MAX_PENDING_INVITE_LINKS);
        links.drain(..overflow);
    }
}

/// 取走并清空缓存的邀请深链接。
#[tauri::command]
fn deep_link_take_pending_invites(pending: tauri::State<'_, PendingInviteLinks>) -> Vec<String> {
    std::mem::take(&mut *pending.0.lock())
}

fn setup_deep_link(app: &mut App) -> Result<(), Box<dyn std::error::Error>> {
    let handle = app.handle().clone();
    app.manage(PendingInviteLinks::default());

    #[cfg(desktop)]
    {
        use tauri_plugin_deep_link::DeepLinkExt;

        // 静态配置在开发模式下不一定会被操作系统注册，显式注册可保证
        // `tauri:dev` 运行时也能接收 secscore:// 回调。
        app.deep_link().register_all()?;

        // 以链接冷启动时（Windows / Linux 通过启动参数）先缓存邀请链接。
        if let Ok(Some(urls)) = app.deep_link().get_current() {
            for url in urls {
                remember_invite_link(&handle, url.as_str());
            }
        }

        app.deep_link().on_open_url(move |event| {
            let url = event
                .urls()
                .first()
                .map(|u| u.to_string())
                .unwrap_or_default();
            if !url.is_empty() {
                remember_invite_link(&handle, &url);
                let _ = handle.emit("deep-link://new-url", url);
            }
        });
    }

    Ok(())
}

fn setup_database(app: &mut App) -> Result<(), Box<dyn std::error::Error>> {
    let handle = app.handle().clone();
    let layout = crate::services::storage::resolve_storage_layout(&handle)
        .map_err(|e| format!("Failed to resolve storage layout: {}", e))?;
    layout.ensure_data_dir()?;
    crate::services::storage::backup_data_on_version_change(
        &layout,
        &app.package_info().version.to_string(),
    );
    let legacy_path = layout.legacy_db_path();
    let workspace_root = layout.workspace_root().to_path_buf();
    let legacy_path_for_log = legacy_path.clone();
    let workspace_root_for_log = workspace_root.clone();

    let db_result = tauri::async_runtime::block_on(async {
        let state = handle.state::<crate::state::SafeAppState>();
        let state_guard = state.write();
        let (workspace, active_conn) =
            WorkspaceService::initialize(workspace_root, &legacy_path).await?;
        run_migration(&active_conn, DatabaseType::SQLite).await?;
        *state_guard.workspace.write() = Some(workspace);
        *state_guard.local_sqlite.write() = Some(active_conn.clone());
        *state_guard.db.write() = Some(active_conn.clone());
        {
            let mut settings = state_guard.settings.write();
            settings.attach_db(Some(active_conn));
            settings
                .initialize()
                .await
                .map_err(|e| format!("Failed to initialize settings from sqlite: {}", e))?;
            settings
                .set_value(
                    SettingsKey::PgConnectionStatus,
                    SettingsValue::Json(serde_json::json!({
                        "connected": true,
                        "type": "sqlite"
                    })),
                )
                .await
                .map_err(|err| format!("Failed to save sqlite status: {}", err))?;
            settings
                .set_value(
                    SettingsKey::SyncMethod,
                    SettingsValue::String("sectl_cloud_v2".to_string()),
                )
                .await
                .map_err(|err| format!("Failed to enable SECTL cloud sync: {}", err))?;
        }

        state_guard
            .initialize()
            .await
            .map_err(|e| format!("Failed to initialize app state: {}", e))?;

        Ok::<_, Box<dyn std::error::Error>>(())
    });

    if let Err(e) = db_result {
        eprintln!("Failed to connect to database: {}", e);
    } else {
        eprintln!("Database bootstrap completed with isolated workspace SQLite files");
        let state = handle.state::<crate::state::SafeAppState>();
        state.read().logger.read().info_with_meta(
            "[workspace] database_bootstrap_complete",
            serde_json::json!({
                "legacy_path": legacy_path_for_log.display().to_string(),
                "workspace_root": workspace_root_for_log.display().to_string(),
                "storage_mode": "isolated_sqlite",
            }),
        );
    }

    Ok(())
}

#[cfg(desktop)]
fn setup_tray(app: &mut App) -> Result<(), Box<dyn std::error::Error>> {
    let show_item = MenuItem::with_id(app, "show", "显示窗口", true, None::<&str>)?;
    let management_item = MenuItem::with_id(app, "management", "打开管理页", true, None::<&str>)?;
    let hide_item = MenuItem::with_id(app, "hide", "隐藏窗口", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;

    let menu = Menu::with_items(app, &[&show_item, &management_item, &hide_item, &quit_item])?;

    let _tray = TrayIconBuilder::new()
        .icon(Image::from_bytes(include_bytes!("../icons/icon.png"))?)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
            "hide" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.hide();
                }
            }
            "management" => {
                let _ = show_management_window(app);
            }
            "quit" => {
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
        })
        .build(app)?;

    Ok(())
}

#[cfg(not(desktop))]
fn setup_tray(_app: &mut App) -> Result<(), Box<dyn std::error::Error>> {
    Ok(())
}

#[cfg(desktop)]
fn setup_window_events(app: &mut App) -> Result<(), Box<dyn std::error::Error>> {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_size(tauri::Size::Logical(tauri::LogicalSize {
            width: 1180.0,
            height: 680.0,
        }));
        let _ = window.center();

        #[cfg(target_os = "macos")]
        {
            let _ = window.set_shadow(true);
        }

        let window_clone = window.clone();
        window.on_window_event(move |event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window_clone.hide();
            }
        });
    }

    Ok(())
}

#[cfg(not(desktop))]
fn setup_window_events(_app: &mut App) -> Result<(), Box<dyn std::error::Error>> {
    Ok(())
}
