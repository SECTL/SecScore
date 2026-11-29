use parking_lot::RwLock;
use sea_orm::{ConnectionTrait, DatabaseBackend, Statement, TransactionTrait};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::State;
use uuid::Uuid;

use crate::services::PermissionLevel;
use crate::state::AppState;
use super::response::IpcResponse;

#[derive(Debug, Serialize)]
pub struct GroupScoreRow {
    pub group_name: String,
    pub score: i32,
}

#[derive(Debug, Deserialize)]
pub struct GroupScoreCreateData {
    pub group_name: String,
    pub delta: i32,
    pub reason_content: String,
}

#[derive(Debug, Deserialize)]
pub struct GroupScoreRenameData {
    #[serde(alias = "oldName")]
    pub old_name: String,
    #[serde(alias = "newName")]
    pub new_name: String,
}

fn require_permission(state: &Arc<RwLock<AppState>>, level: PermissionLevel) -> bool {
    let state_guard = state.read();
    let mut permissions = state_guard.permissions.write();
    permissions.require_permission(0, level)
}

fn statement(backend: DatabaseBackend, sql: &str, values: Vec<sea_orm::Value>) -> Statement {
    Statement::from_sql_and_values(backend, sql, values)
}

#[tauri::command]
pub async fn group_score_query(
    state: State<'_, Arc<RwLock<AppState>>>,
) -> Result<IpcResponse<Vec<GroupScoreRow>>, String> {
    if !require_permission(&state, PermissionLevel::View) {
        return Ok(IpcResponse::error("Permission denied: view required"));
    }
    let state_guard = state.read();
    let db_guard = state_guard.db.read();
    let Some(conn) = db_guard.as_ref() else { return Ok(IpcResponse::error("Database not connected")); };
    let rows = conn.query_all(Statement::from_string(conn.get_database_backend(), "SELECT group_name, score FROM group_scores ORDER BY group_name")).await
        .map_err(|e| e.to_string())?
        .into_iter()
        .map(|row| Ok(GroupScoreRow { group_name: row.try_get("", "group_name")?, score: row.try_get("", "score")? }))
        .collect::<Result<Vec<_>, sea_orm::DbErr>>()
        .map_err(|e| e.to_string())?;
    Ok(IpcResponse::success(rows))
}

#[tauri::command]
pub async fn group_score_create(
    state: State<'_, Arc<RwLock<AppState>>>,
    data: GroupScoreCreateData,
) -> Result<IpcResponse<i32>, String> {
    if !require_permission(&state, PermissionLevel::Points) {
        return Ok(IpcResponse::error("Permission denied: points required"));
    }
    let group_name = data.group_name.trim();
    let reason = data.reason_content.trim();
    if group_name.is_empty() || reason.is_empty() || data.delta == 0 { return Ok(IpcResponse::error("Invalid group score data")); }
    let local_write_lock = { state.read().local_write_lock.clone() };
    let _guard = local_write_lock.lock().await;
    let state_guard = state.read();
    let db_guard = state_guard.db.read();
    let Some(conn) = db_guard.as_ref() else { return Ok(IpcResponse::error("Database not connected")); };
    let backend = conn.get_database_backend();
    let txn = conn.begin().await.map_err(|e| e.to_string())?;
    let select_sql = if backend == DatabaseBackend::Sqlite { "SELECT score FROM group_scores WHERE group_name = ?" } else { "SELECT score FROM group_scores WHERE group_name = $1" };
    let previous = txn.query_one(statement(backend, select_sql, vec![group_name.to_string().into()])).await.map_err(|e| e.to_string())?
        .map(|row| row.try_get::<i32>("", "score")).transpose().map_err(|e| e.to_string())?.unwrap_or(0);
    let current = previous + data.delta;
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string();
    let uuid = Uuid::new_v4().to_string();
    let event_sql = if backend == DatabaseBackend::Sqlite { "INSERT INTO group_score_events (uuid, group_name, reason_content, delta, val_prev, val_curr, event_time, settlement_id) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)" } else { "INSERT INTO group_score_events (uuid, group_name, reason_content, delta, val_prev, val_curr, event_time, settlement_id) VALUES ($1, $2, $3, $4, $5, $6, $7, NULL)" };
    txn.execute(statement(backend, event_sql, vec![uuid.into(), group_name.to_string().into(), reason.to_string().into(), data.delta.into(), previous.into(), current.into(), now.clone().into()])).await.map_err(|e| e.to_string())?;
    let score_sql = if backend == DatabaseBackend::Sqlite { "UPDATE group_scores SET score = ?, updated_at = ? WHERE group_name = ?" } else { "UPDATE group_scores SET score = $1, updated_at = $2 WHERE group_name = $3" };
    let updated = txn.execute(statement(backend, score_sql, vec![current.into(), now.clone().into(), group_name.to_string().into()])).await.map_err(|e| e.to_string())?;
    if updated.rows_affected() == 0 {
        let insert_sql = if backend == DatabaseBackend::Sqlite { "INSERT INTO group_scores (group_name, score, updated_at) VALUES (?, ?, ?)" } else { "INSERT INTO group_scores (group_name, score, updated_at) VALUES ($1, $2, $3)" };
        txn.execute(statement(backend, insert_sql, vec![group_name.to_string().into(), current.into(), now.into()])).await.map_err(|e| e.to_string())?;
    }
    txn.commit().await.map_err(|e| e.to_string())?;
    Ok(IpcResponse::success(current))
}

#[tauri::command]
pub async fn group_score_rename(
    state: State<'_, Arc<RwLock<AppState>>>,
    data: GroupScoreRenameData,
) -> Result<IpcResponse<()>, String> {
    if !require_permission(&state, PermissionLevel::Admin) { return Ok(IpcResponse::error("Permission denied: admin required")); }
    let old_name = data.old_name.trim();
    let new_name = data.new_name.trim();
    if old_name.is_empty() || new_name.is_empty() || old_name == new_name { return Ok(IpcResponse::success(())); }
    let local_write_lock = { state.read().local_write_lock.clone() };
    let _guard = local_write_lock.lock().await;
    let state_guard = state.read();
    let db_guard = state_guard.db.read();
    let Some(conn) = db_guard.as_ref() else { return Ok(IpcResponse::error("Database not connected")); };
    rename_group_scores(conn, old_name, new_name).await?;
    Ok(IpcResponse::success(()))
}

/// 把小组积分表与事件表中的分组名从 `old_name` 改为 `new_name`。
///
/// `group_scores.group_name` 是主键，历史数据里可能残留同名但已无学生的小组行，
/// 直接 UPDATE 会触发主键冲突（UNIQUE constraint failed: group_scores.group_name），
/// 因此目标已存在时改为合并积分并删除源行。
pub(crate) async fn rename_group_scores(
    conn: &sea_orm::DatabaseConnection,
    old_name: &str,
    new_name: &str,
) -> Result<(), String> {
    let txn = conn.begin().await.map_err(|e| e.to_string())?;
    rename_group_scores_in_txn(&txn, old_name, new_name).await?;
    txn.commit().await.map_err(|e| e.to_string())
}

/// `rename_group_scores` 的事务内版本，供已有的同步事务直接复用。
pub(crate) async fn rename_group_scores_in_txn(
    txn: &sea_orm::DatabaseTransaction,
    old_name: &str,
    new_name: &str,
) -> Result<(), String> {
    let backend = txn.get_database_backend();
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string();

    let select_sql = if backend == DatabaseBackend::Sqlite { "SELECT score FROM group_scores WHERE group_name = ?" } else { "SELECT score FROM group_scores WHERE group_name = $1" };
    let source_score = txn.query_one(statement(backend, select_sql, vec![old_name.to_string().into()])).await.map_err(|e| e.to_string())?
        .map(|row| row.try_get::<i32>("", "score")).transpose().map_err(|e| e.to_string())?;

    if let Some(source_score) = source_score {
        let exists_sql = if backend == DatabaseBackend::Sqlite { "SELECT 1 AS x FROM group_scores WHERE group_name = ?" } else { "SELECT 1 AS x FROM group_scores WHERE group_name = $1" };
        let target_exists = txn.query_one(statement(backend, exists_sql, vec![new_name.to_string().into()])).await.map_err(|e| e.to_string())?.is_some();
        if target_exists {
            let merge_sql = if backend == DatabaseBackend::Sqlite { "UPDATE group_scores SET score = score + ?, updated_at = ? WHERE group_name = ?" } else { "UPDATE group_scores SET score = score + $1, updated_at = $2 WHERE group_name = $3" };
            txn.execute(statement(backend, merge_sql, vec![source_score.into(), now.clone().into(), new_name.to_string().into()])).await.map_err(|e| e.to_string())?;
            let delete_sql = if backend == DatabaseBackend::Sqlite { "DELETE FROM group_scores WHERE group_name = ?" } else { "DELETE FROM group_scores WHERE group_name = $1" };
            txn.execute(statement(backend, delete_sql, vec![old_name.to_string().into()])).await.map_err(|e| e.to_string())?;
        } else {
            let rename_sql = if backend == DatabaseBackend::Sqlite { "UPDATE group_scores SET group_name = ?, updated_at = ? WHERE group_name = ?" } else { "UPDATE group_scores SET group_name = $1, updated_at = $2 WHERE group_name = $3" };
            txn.execute(statement(backend, rename_sql, vec![new_name.to_string().into(), now.clone().into(), old_name.to_string().into()])).await.map_err(|e| e.to_string())?;
        }
    }

    let sql = if backend == DatabaseBackend::Sqlite { "UPDATE group_score_events SET group_name = ? WHERE group_name = ?" } else { "UPDATE group_score_events SET group_name = $1 WHERE group_name = $2" };
    txn.execute(statement(backend, sql, vec![new_name.to_string().into(), old_name.to_string().into()])).await.map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::rename_group_scores;
    use sea_orm::{ConnectionTrait, Database, DatabaseConnection, Statement};

    async fn setup() -> DatabaseConnection {
        let conn = Database::connect("sqlite::memory:").await.expect("connect sqlite memory");
        for sql in [
            "CREATE TABLE group_scores (group_name TEXT PRIMARY KEY, score INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL)",
            "CREATE TABLE group_score_events (id INTEGER PRIMARY KEY AUTOINCREMENT, uuid TEXT NOT NULL UNIQUE, group_name TEXT NOT NULL, reason_content TEXT NOT NULL, delta INTEGER NOT NULL, val_prev INTEGER NOT NULL, val_curr INTEGER NOT NULL, event_time TEXT NOT NULL, settlement_id INTEGER)",
            "INSERT INTO group_scores (group_name, score, updated_at) VALUES ('一组', 10, '2026-01-01')",
            "INSERT INTO group_scores (group_name, score, updated_at) VALUES ('二组', 5, '2026-01-01')",
            "INSERT INTO group_score_events (uuid, group_name, reason_content, delta, val_prev, val_curr, event_time) VALUES ('u1', '一组', 'r', 10, 0, 10, '2026-01-01')",
        ] {
            conn.execute(Statement::from_string(conn.get_database_backend(), sql))
                .await
                .expect("seed sql");
        }
        conn
    }

    async fn group_row(conn: &DatabaseConnection, name: &str) -> Option<i32> {
        conn.query_one(Statement::from_sql_and_values(
            conn.get_database_backend(),
            "SELECT score FROM group_scores WHERE group_name = ?",
            vec![name.into()],
        ))
        .await
        .expect("query group row")
        .map(|row| row.try_get::<i32>("", "score").expect("score int"))
    }

    #[tokio::test]
    async fn rename_to_new_name_updates_group_and_events() {
        let conn = setup().await;
        rename_group_scores(&conn, "一组", "三组").await.expect("rename");
        assert_eq!(group_row(&conn, "一组").await, None);
        assert_eq!(group_row(&conn, "三组").await, Some(10));
        assert_eq!(group_row(&conn, "二组").await, Some(5));
    }

    #[tokio::test]
    async fn rename_to_existing_name_merges_instead_of_conflicting() {
        let conn = setup().await;
        rename_group_scores(&conn, "一组", "二组").await.expect("rename merges");
        assert_eq!(group_row(&conn, "一组").await, None);
        assert_eq!(group_row(&conn, "二组").await, Some(15));
    }

    #[tokio::test]
    async fn rename_works_when_source_group_has_no_score_row() {
        let conn = setup().await;
        rename_group_scores(&conn, "无积分组", "三组").await.expect("rename without source row");
        assert_eq!(group_row(&conn, "三组").await, None);
    }
}
