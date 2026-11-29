use chrono::Utc;
use parking_lot::RwLock;
use sea_orm::{
    ActiveModelTrait, ColumnTrait, ConnectionTrait, DbBackend, EntityTrait, QueryFilter, Set,
    Statement, TransactionTrait,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::Arc;
use tauri::State;

use crate::db::entities::{
    reasons, reward_redemptions, reward_settings, score_events, student_tags, students, tags,
};
use crate::state::AppState;

use super::response::IpcResponse;

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ApplyRemoteOperation {
    pub operation_id: String,
    pub operation_type: String,
    pub payload: Value,
    pub client_created_at: Option<String>,
}

fn snapshot_string(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(ToString::to_string)
}

fn snapshot_i32(value: &Value, key: &str) -> Option<i32> {
    value
        .get(key)
        .and_then(Value::as_i64)
        .and_then(|item| i32::try_from(item).ok())
}

fn snapshot_array<'a>(snapshot: &'a Value, key: &str) -> &'a [Value] {
    snapshot
        .get(key)
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[])
}

fn now_string() -> String {
    Utc::now().to_rfc3339()
}

#[tauri::command]
pub async fn sync_apply_snapshot(
    state: State<'_, Arc<RwLock<AppState>>>,
    snapshot: Value,
) -> Result<IpcResponse<()>, String> {
    let local_write_lock = { state.read().local_write_lock.clone() };
    let _write_guard = local_write_lock.lock().await;
    let state_guard = state.read();
    let connection = state_guard
        .local_sqlite
        .read()
        .clone()
        .or_else(|| state_guard.db.read().clone());
    let Some(connection) = connection else {
        return Ok(IpcResponse::error("本地数据库未连接"));
    };
    let transaction = connection.begin().await.map_err(|e| e.to_string())?;

    for value in snapshot_array(&snapshot, "students") {
        let Some(name) = snapshot_string(value, "name") else {
            continue;
        };
        let existing = students::Entity::find()
            .filter(students::Column::Name.eq(&name))
            .one(&transaction)
            .await
            .map_err(|e| e.to_string())?;
        let tags_value = value
            .get("tags")
            .cloned()
            .unwrap_or_else(|| Value::Array(Vec::new()));
        let tags_text = serde_json::to_string(&tags_value).unwrap_or_else(|_| "[]".into());
        let group_name = value
            .get("group_name")
            .and_then(Value::as_str)
            .map(String::from);
        let student_no = value
            .get("student_no")
            .and_then(Value::as_str)
            .map(String::from);
        let alias = value
            .get("alias")
            .and_then(Value::as_str)
            .map(String::from);
        let extra_json = value
            .get("extra_json")
            .and_then(Value::as_str)
            .map(String::from);
        let score = snapshot_i32(value, "score").unwrap_or(0);
        let reward_points = snapshot_i32(value, "reward_points").unwrap_or(0);
        let updated_at = snapshot_string(value, "updated_at").unwrap_or_else(now_string);
        match existing {
            Some(student) => {
                let mut active: students::ActiveModel = student.into();
                active.student_no = Set(student_no);
                active.alias = Set(alias);
                active.group_name = Set(group_name);
                active.tags = Set(tags_text);
                active.extra_json = Set(extra_json);
                // 快照由服务端按事件 UUID 合并后返回，余额是服务端计算出的权威结果。
                // 不能保留本地非零值，否则历史分叉合并后界面仍会显示各自的余额。
                if value.get("score").is_some() {
                    active.score = Set(score);
                }
                if value.get("reward_points").is_some() {
                    active.reward_points = Set(reward_points);
                }
                active.updated_at = Set(updated_at);
                active
                    .update(&transaction)
                    .await
                    .map_err(|e| e.to_string())?;
            }
            None => {
                students::ActiveModel {
                    id: sea_orm::ActiveValue::NotSet,
                    name: Set(name),
                    student_no: Set(student_no),
                    alias: Set(alias),
                    group_name: Set(group_name),
                    score: Set(score),
                    reward_points: Set(reward_points),
                    tags: Set(tags_text),
                    extra_json: Set(extra_json),
                    created_at: Set(snapshot_string(value, "created_at").unwrap_or_else(now_string)),
                    updated_at: Set(updated_at),
                }
                .insert(&transaction)
                .await
                .map_err(|e| e.to_string())?;
            }
        }
    }

    for value in snapshot_array(&snapshot, "reasons") {
        let Some(content) = snapshot_string(value, "content") else {
            continue;
        };
        let existing = reasons::Entity::find()
            .filter(reasons::Column::Content.eq(&content))
            .one(&transaction)
            .await
            .map_err(|e| e.to_string())?;
        let model = reasons::ActiveModel {
            id: existing
                .as_ref()
                .map(|row| Set(row.id))
                .unwrap_or(sea_orm::ActiveValue::NotSet),
            content: Set(content),
            category: Set(snapshot_string(value, "category").unwrap_or_else(|| "其他".into())),
            delta: Set(snapshot_i32(value, "delta").unwrap_or(0)),
            is_system: Set(snapshot_i32(value, "is_system").unwrap_or(0)),
            updated_at: Set(snapshot_string(value, "updated_at").unwrap_or_else(now_string)),
        };
        if existing.is_some() {
            model
                .update(&transaction)
                .await
                .map_err(|e| e.to_string())?;
        } else {
            model
                .insert(&transaction)
                .await
                .map_err(|e| e.to_string())?;
        }
    }

    for value in snapshot_array(&snapshot, "reward_settings") {
        let Some(name) = snapshot_string(value, "name") else {
            continue;
        };
        let existing = reward_settings::Entity::find()
            .filter(reward_settings::Column::Name.eq(&name))
            .one(&transaction)
            .await
            .map_err(|e| e.to_string())?;
        let model = reward_settings::ActiveModel {
            id: existing
                .as_ref()
                .map(|row| Set(row.id))
                .unwrap_or(sea_orm::ActiveValue::NotSet),
            name: Set(name),
            cost_points: Set(snapshot_i32(value, "cost_points").unwrap_or(0)),
            created_at: Set(snapshot_string(value, "created_at").unwrap_or_else(now_string)),
            updated_at: Set(snapshot_string(value, "updated_at").unwrap_or_else(now_string)),
        };
        if existing.is_some() {
            model
                .update(&transaction)
                .await
                .map_err(|e| e.to_string())?;
        } else {
            model
                .insert(&transaction)
                .await
                .map_err(|e| e.to_string())?;
        }
    }

    for value in snapshot_array(&snapshot, "tags") {
        let Some(name) = snapshot_string(value, "name") else {
            continue;
        };
        let existing = tags::Entity::find()
            .filter(tags::Column::Name.eq(&name))
            .one(&transaction)
            .await
            .map_err(|e| e.to_string())?;
        let model = tags::ActiveModel {
            id: existing
                .as_ref()
                .map(|row| Set(row.id))
                .unwrap_or(sea_orm::ActiveValue::NotSet),
            name: Set(name),
            created_at: Set(snapshot_string(value, "created_at").unwrap_or_else(now_string)),
            updated_at: Set(snapshot_string(value, "updated_at").unwrap_or_else(now_string)),
        };
        if existing.is_some() {
            model
                .update(&transaction)
                .await
                .map_err(|e| e.to_string())?;
        } else {
            model
                .insert(&transaction)
                .await
                .map_err(|e| e.to_string())?;
        }
    }

    for value in snapshot_array(&snapshot, "score_events") {
        let Some(uuid) = snapshot_string(value, "uuid") else {
            continue;
        };
        let exists = score_events::Entity::find()
            .filter(score_events::Column::Uuid.eq(&uuid))
            .one(&transaction)
            .await
            .map_err(|e| e.to_string())?;
        if exists.is_none() {
            score_events::ActiveModel {
                id: sea_orm::ActiveValue::NotSet,
                uuid: Set(uuid),
                student_name: Set(snapshot_string(value, "student_name").unwrap_or_default()),
                reason_content: Set(snapshot_string(value, "reason_content").unwrap_or_default()),
                delta: Set(snapshot_i32(value, "delta").unwrap_or(0)),
                val_prev: Set(snapshot_i32(value, "val_prev").unwrap_or(0)),
                val_curr: Set(snapshot_i32(value, "val_curr").unwrap_or(0)),
                event_time: Set(snapshot_string(value, "event_time").unwrap_or_else(now_string)),
                settlement_id: Set(snapshot_i32(value, "settlement_id")),
            }
            .insert(&transaction)
            .await
            .map_err(|e| e.to_string())?;
        }
    }

    // 小组积分事件：按 uuid 补写本地缺失的，并把新事件的 delta 累加到 group_scores。
    let backend = transaction.get_database_backend();
    let ph = |n: usize| {
        if backend == DbBackend::Sqlite {
            "?".to_string()
        } else {
            format!("${}", n)
        }
    };
    for value in snapshot_array(&snapshot, "group_score_events") {
        let Some(uuid) = snapshot_string(value, "uuid") else {
            continue;
        };
        let Some(group_name) = snapshot_string(value, "group_name") else {
            continue;
        };
        let exists = transaction
            .query_one(Statement::from_sql_and_values(
                backend,
                format!("SELECT 1 AS x FROM group_score_events WHERE uuid = {}", ph(1)),
                vec![uuid.clone().into()],
            ))
            .await
            .map_err(|e| e.to_string())?;
        if exists.is_some() {
            continue;
        }
        let delta = snapshot_i32(value, "delta").unwrap_or(0);
        let event_time = snapshot_string(value, "event_time").unwrap_or_else(now_string);
        transaction
            .execute(Statement::from_sql_and_values(
                backend,
                format!(
                    "INSERT INTO group_score_events (uuid, group_name, reason_content, delta, val_prev, val_curr, event_time, settlement_id) VALUES ({}, {}, {}, {}, {}, {}, {}, {})",
                    ph(1), ph(2), ph(3), ph(4), ph(5), ph(6), ph(7), ph(8)
                ),
                vec![
                    uuid.into(),
                    group_name.clone().into(),
                    snapshot_string(value, "reason_content").unwrap_or_default().into(),
                    delta.into(),
                    snapshot_i32(value, "val_prev").unwrap_or(0).into(),
                    snapshot_i32(value, "val_curr").unwrap_or(0).into(),
                    event_time.clone().into(),
                    snapshot_i32(value, "settlement_id").into(),
                ],
            ))
            .await
            .map_err(|e| e.to_string())?;
        // 已结算事件不计入当前小组分。
        if snapshot_i32(value, "settlement_id").is_some() {
            continue;
        }
        let updated = transaction
            .execute(Statement::from_sql_and_values(
                backend,
                format!(
                    "UPDATE group_scores SET score = score + {}, updated_at = {} WHERE group_name = {}",
                    ph(1), ph(2), ph(3)
                ),
                vec![delta.into(), event_time.clone().into(), group_name.clone().into()],
            ))
            .await
            .map_err(|e| e.to_string())?;
        if updated.rows_affected() == 0 {
            transaction
                .execute(Statement::from_sql_and_values(
                    backend,
                    format!(
                        "INSERT INTO group_scores (group_name, score, updated_at) VALUES ({}, {}, {})",
                        ph(1), ph(2), ph(3)
                    ),
                    vec![group_name.into(), delta.into(), event_time.into()],
                ))
                .await
                .map_err(|e| e.to_string())?;
        }
    }

    for value in snapshot_array(&snapshot, "reward_redemptions") {
        let Some(uuid) = snapshot_string(value, "uuid") else {
            continue;
        };
        let reward_name = snapshot_string(value, "reward_name").unwrap_or_default();
        let local_reward_id = reward_settings::Entity::find()
            .filter(reward_settings::Column::Name.eq(&reward_name))
            .one(&transaction)
            .await
            .map_err(|e| e.to_string())?
            .map(|reward| reward.id)
            .unwrap_or_else(|| snapshot_i32(value, "reward_id").unwrap_or(0));
        let exists = reward_redemptions::Entity::find()
            .filter(reward_redemptions::Column::Uuid.eq(&uuid))
            .one(&transaction)
            .await
            .map_err(|e| e.to_string())?;
        if exists.is_none() {
            reward_redemptions::ActiveModel {
                id: sea_orm::ActiveValue::NotSet,
                uuid: Set(uuid),
                student_name: Set(snapshot_string(value, "student_name").unwrap_or_default()),
                reward_id: Set(local_reward_id),
                reward_name: Set(reward_name),
                cost_points: Set(snapshot_i32(value, "cost_points").unwrap_or(0)),
                redeemed_at: Set(snapshot_string(value, "redeemed_at").unwrap_or_else(now_string)),
            }
            .insert(&transaction)
            .await
            .map_err(|e| e.to_string())?;
        }
    }

    for value in snapshot_array(&snapshot, "student_tags") {
        let Some(student_name) = snapshot_string(value, "student_name") else {
            continue;
        };
        let Some(tag_name) = snapshot_string(value, "tag_name") else {
            continue;
        };
        let Some(student) = students::Entity::find()
            .filter(students::Column::Name.eq(&student_name))
            .one(&transaction)
            .await
            .map_err(|e| e.to_string())?
        else {
            continue;
        };
        let Some(tag) = tags::Entity::find()
            .filter(tags::Column::Name.eq(&tag_name))
            .one(&transaction)
            .await
            .map_err(|e| e.to_string())?
        else {
            continue;
        };
        let exists = student_tags::Entity::find()
            .filter(student_tags::Column::StudentId.eq(student.id))
            .filter(student_tags::Column::TagId.eq(tag.id))
            .one(&transaction)
            .await
            .map_err(|e| e.to_string())?;
        if exists.is_none() {
            student_tags::ActiveModel {
                id: sea_orm::ActiveValue::NotSet,
                student_id: Set(student.id),
                tag_id: Set(tag.id),
                created_at: Set(snapshot_string(value, "created_at").unwrap_or_else(now_string)),
            }
            .insert(&transaction)
            .await
            .map_err(|e| e.to_string())?;
        }
    }

    for value in snapshot_array(&snapshot, "settlements") {
        let Some(start_time) = snapshot_string(value, "start_time") else {
            continue;
        };
        let Some(end_time) = snapshot_string(value, "end_time") else {
            continue;
        };
        let created_at = snapshot_string(value, "created_at").unwrap_or_else(now_string);
        let statement = Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO settlements (start_time, end_time, created_at) SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM settlements WHERE start_time = ? AND end_time = ? AND created_at = ?)",
            vec![
                start_time.clone().into(),
                end_time.clone().into(),
                created_at.clone().into(),
                start_time.into(),
                end_time.into(),
                created_at.into(),
            ],
        );
        transaction
            .execute(statement)
            .await
            .map_err(|e| e.to_string())?;
    }

    for value in snapshot_array(&snapshot, "board_configs") {
        let Some(id) = snapshot_i32(value, "id") else {
            continue;
        };
        let config_json = snapshot_string(value, "config_json").unwrap_or_else(|| "[]".into());
        let updated_at = snapshot_string(value, "updated_at").unwrap_or_else(now_string);
        let statement = Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO board_configs (id, config_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET config_json = excluded.config_json, updated_at = excluded.updated_at",
            vec![id.into(), config_json.into(), updated_at.into()],
        );
        transaction
            .execute(statement)
            .await
            .map_err(|e| e.to_string())?;
    }

    for (key, value) in snapshot
        .get("settings")
        .and_then(Value::as_object)
        .into_iter()
        .flat_map(|settings| settings.iter())
    {
        if matches!(
            key.as_str(),
            "pg_connection_string" | "pg_connection_status" | "sync_method"
        ) {
            // 数据库连接方式和同步方式是本机策略，不能被另一端的快照覆盖。
            continue;
        }
        let raw = serde_json::to_string(value).map_err(|e| e.to_string())?;
        let statement = Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            vec![key.clone().into(), raw.into()],
        );
        transaction
            .execute(statement)
            .await
            .map_err(|e| e.to_string())?;
    }

    transaction.commit().await.map_err(|e| e.to_string())?;
    Ok(IpcResponse::success_empty())
}

fn text(payload: &Value, key: &str) -> Result<String, String> {
    payload
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToString::to_string)
        .ok_or_else(|| format!("同步操作缺少字段: {}", key))
}

fn number(payload: &Value, key: &str) -> Result<i32, String> {
    payload
        .get(key)
        .and_then(Value::as_i64)
        .ok_or_else(|| format!("同步操作缺少数字字段: {}", key))
        .and_then(|value| i32::try_from(value).map_err(|_| format!("同步字段超出范围: {}", key)))
}

fn operation_time(operation: &ApplyRemoteOperation) -> String {
    operation
        .client_created_at
        .clone()
        .unwrap_or_else(|| Utc::now().to_rfc3339())
}

#[tauri::command]
pub async fn sync_apply_remote_operation(
    state: State<'_, Arc<RwLock<AppState>>>,
    operation: ApplyRemoteOperation,
) -> Result<IpcResponse<()>, String> {
    if operation.operation_id.trim().is_empty() {
        return Ok(IpcResponse::error("同步操作缺少 operation_id"));
    }

    let local_write_lock = { state.read().local_write_lock.clone() };
    let _write_guard = local_write_lock.lock().await;
    let state_guard = state.read();
    let connection = state_guard
        .local_sqlite
        .read()
        .clone()
        .or_else(|| state_guard.db.read().clone());
    let Some(connection) = connection else {
        return Ok(IpcResponse::error("本地数据库未连接"));
    };

    let transaction = connection.begin().await.map_err(|e| e.to_string())?;
    let operation_id = operation.operation_id.trim();
    let timestamp = operation_time(&operation);

    match operation.operation_type.as_str() {
        "score.adjust" => {
            let student_name = text(&operation.payload, "student_name")?;
            let reason_content = text(&operation.payload, "reason_content")
                .unwrap_or_else(|_| "同步积分操作".to_string());
            let delta = number(&operation.payload, "score_delta")?;

            if score_events::Entity::find()
                .filter(score_events::Column::Uuid.eq(operation_id))
                .one(&transaction)
                .await
                .map_err(|e| e.to_string())?
                .is_some()
            {
                transaction.commit().await.map_err(|e| e.to_string())?;
                return Ok(IpcResponse::success_empty());
            }

            let Some(student) = students::Entity::find()
                .filter(students::Column::Name.eq(&student_name))
                .one(&transaction)
                .await
                .map_err(|e| e.to_string())?
            else {
                return Ok(IpcResponse::error("本地找不到同步操作对应的学生"));
            };

            let val_curr = student.score + delta;
            let reward_delta = operation
                .payload
                .get("reward_delta")
                .and_then(Value::as_i64)
                .and_then(|value| i32::try_from(value).ok())
                .unwrap_or(delta);

            score_events::ActiveModel {
                id: sea_orm::ActiveValue::NotSet,
                uuid: Set(operation_id.to_string()),
                student_name: Set(student_name),
                reason_content: Set(reason_content),
                delta: Set(delta),
                val_prev: Set(student.score),
                val_curr: Set(val_curr),
                event_time: Set(timestamp.clone()),
                settlement_id: Set(None),
            }
            .insert(&transaction)
            .await
            .map_err(|e| e.to_string())?;

            let mut active: students::ActiveModel = student.into();
            active.score = Set(val_curr);
            active.reward_points = Set(active_reward_points(&active, reward_delta));
            active.updated_at = Set(timestamp);
            active
                .update(&transaction)
                .await
                .map_err(|e| e.to_string())?;
        }
        "reward.redeem" => {
            let student_name = text(&operation.payload, "student_name")?;
            let reward_id = number(&operation.payload, "reward_id")?;
            let reward_name =
                text(&operation.payload, "reward_name").unwrap_or_else(|_| "同步奖励".to_string());
            let cost_points = number(&operation.payload, "cost_points")?;

            if reward_redemptions::Entity::find()
                .filter(reward_redemptions::Column::Uuid.eq(operation_id))
                .one(&transaction)
                .await
                .map_err(|e| e.to_string())?
                .is_some()
            {
                transaction.commit().await.map_err(|e| e.to_string())?;
                return Ok(IpcResponse::success_empty());
            }

            let Some(student) = students::Entity::find()
                .filter(students::Column::Name.eq(&student_name))
                .one(&transaction)
                .await
                .map_err(|e| e.to_string())?
            else {
                return Ok(IpcResponse::error("本地找不到同步操作对应的学生"));
            };

            reward_redemptions::ActiveModel {
                id: sea_orm::ActiveValue::NotSet,
                uuid: Set(operation_id.to_string()),
                student_name: Set(student_name),
                reward_id: Set(reward_id),
                reward_name: Set(reward_name),
                cost_points: Set(cost_points),
                redeemed_at: Set(timestamp.clone()),
            }
            .insert(&transaction)
            .await
            .map_err(|e| e.to_string())?;

            let mut active: students::ActiveModel = student.into();
            active.reward_points = Set(active_reward_points(&active, -cost_points));
            active.updated_at = Set(timestamp);
            active
                .update(&transaction)
                .await
                .map_err(|e| e.to_string())?;
        }
        "group.rename" => {
            // 其他设备发起的小组改名：本地按同样规则迁移积分行与积分事件，目标已存在时合并。
            let old_name = operation
                .payload
                .get("old_name")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or_default();
            let new_name = operation
                .payload
                .get("new_name")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or_default();
            if !old_name.is_empty() && !new_name.is_empty() && old_name != new_name {
                crate::commands::group::rename_group_scores_in_txn(
                    &transaction,
                    old_name,
                    new_name,
                )
                .await?;
            }
        }
        "student.upsert" | "student.delete" | "reason.upsert" | "reason.delete"
        | "score.revoke" => {
            apply_edit_operation(
                &transaction,
                &operation.operation_type,
                &operation.payload,
                &timestamp,
            )
            .await?;
        }
        _ => return Ok(IpcResponse::error("不支持的远程同步操作")),
    }

    transaction.commit().await.map_err(|e| e.to_string())?;
    Ok(IpcResponse::success_empty())
}

fn optional_text(payload: &Value, key: &str) -> Option<Option<String>> {
    // 字段缺省表示不修改；空字符串表示清空。
    payload.get(key).map(|value| {
        value
            .as_str()
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .map(ToString::to_string)
    })
}

/// Web 端发起的数据编辑。目标不存在、重名等情况按空操作处理并返回成功，
/// 否则同步游标会卡在这条操作上。
async fn apply_edit_operation(
    txn: &sea_orm::DatabaseTransaction,
    operation_type: &str,
    payload: &Value,
    timestamp: &str,
) -> Result<(), String> {
    match operation_type {
        "student.upsert" => {
            let Ok(name) = text(payload, "name") else {
                return Ok(());
            };
            let old_name = text(payload, "old_name").unwrap_or_else(|_| name.clone());
            let find = |target: String| {
                students::Entity::find()
                    .filter(students::Column::Name.eq(target))
                    .one(txn)
            };
            let existing = find(old_name.clone()).await.map_err(|e| e.to_string())?;
            let renaming = old_name != name;
            if renaming && find(name.clone()).await.map_err(|e| e.to_string())?.is_some() {
                return Ok(());
            }
            let group_name = optional_text(payload, "group_name");
            let student_no = optional_text(payload, "student_no");
            let alias = optional_text(payload, "alias");
            match existing {
                Some(student) => {
                    let mut active: students::ActiveModel = student.into();
                    active.name = Set(name.clone());
                    if let Some(value) = group_name {
                        active.group_name = Set(value);
                    }
                    if let Some(value) = student_no {
                        active.student_no = Set(value);
                    }
                    if let Some(value) = alias {
                        active.alias = Set(value);
                    }
                    active.updated_at = Set(timestamp.to_string());
                    active.update(txn).await.map_err(|e| e.to_string())?;
                    if renaming {
                        score_events::Entity::update_many()
                            .col_expr(
                                score_events::Column::StudentName,
                                sea_orm::sea_query::Expr::value(name.clone()),
                            )
                            .filter(score_events::Column::StudentName.eq(&old_name))
                            .exec(txn)
                            .await
                            .map_err(|e| e.to_string())?;
                        reward_redemptions::Entity::update_many()
                            .col_expr(
                                reward_redemptions::Column::StudentName,
                                sea_orm::sea_query::Expr::value(name),
                            )
                            .filter(reward_redemptions::Column::StudentName.eq(&old_name))
                            .exec(txn)
                            .await
                            .map_err(|e| e.to_string())?;
                    }
                }
                None => {
                    if find(name.clone()).await.map_err(|e| e.to_string())?.is_some() {
                        return Ok(());
                    }
                    students::ActiveModel {
                        id: sea_orm::ActiveValue::NotSet,
                        name: Set(name),
                        student_no: Set(student_no.flatten()),
                        alias: Set(alias.flatten()),
                        group_name: Set(group_name.flatten()),
                        score: Set(0),
                        reward_points: Set(0),
                        tags: Set("[]".into()),
                        extra_json: Set(None),
                        created_at: Set(timestamp.to_string()),
                        updated_at: Set(timestamp.to_string()),
                    }
                    .insert(txn)
                    .await
                    .map_err(|e| e.to_string())?;
                }
            }
        }
        "student.delete" => {
            let Ok(name) = text(payload, "name") else {
                return Ok(());
            };
            if let Some(student) = students::Entity::find()
                .filter(students::Column::Name.eq(&name))
                .one(txn)
                .await
                .map_err(|e| e.to_string())?
            {
                student_tags::Entity::delete_many()
                    .filter(student_tags::Column::StudentId.eq(student.id))
                    .exec(txn)
                    .await
                    .map_err(|e| e.to_string())?;
                students::Entity::delete_by_id(student.id)
                    .exec(txn)
                    .await
                    .map_err(|e| e.to_string())?;
            }
        }
        "reason.upsert" => {
            let Ok(content) = text(payload, "content") else {
                return Ok(());
            };
            let old_content = text(payload, "old_content").unwrap_or_else(|_| content.clone());
            let find = |target: String| {
                reasons::Entity::find()
                    .filter(reasons::Column::Content.eq(target))
                    .one(txn)
            };
            if old_content != content
                && find(content.clone()).await.map_err(|e| e.to_string())?.is_some()
            {
                return Ok(());
            }
            let category = text(payload, "category").ok();
            let delta = number(payload, "delta").ok();
            match find(old_content).await.map_err(|e| e.to_string())? {
                Some(reason) => {
                    let mut active: reasons::ActiveModel = reason.into();
                    active.content = Set(content);
                    if let Some(category) = category {
                        active.category = Set(category);
                    }
                    if let Some(delta) = delta {
                        active.delta = Set(delta);
                    }
                    active.updated_at = Set(timestamp.to_string());
                    active.update(txn).await.map_err(|e| e.to_string())?;
                }
                None => {
                    if find(content.clone()).await.map_err(|e| e.to_string())?.is_some() {
                        return Ok(());
                    }
                    reasons::ActiveModel {
                        id: sea_orm::ActiveValue::NotSet,
                        content: Set(content),
                        category: Set(category.unwrap_or_else(|| "其他".into())),
                        delta: Set(delta.unwrap_or(0)),
                        is_system: Set(0),
                        updated_at: Set(timestamp.to_string()),
                    }
                    .insert(txn)
                    .await
                    .map_err(|e| e.to_string())?;
                }
            }
        }
        "reason.delete" => {
            let Ok(content) = text(payload, "content") else {
                return Ok(());
            };
            reasons::Entity::delete_many()
                .filter(reasons::Column::Content.eq(content))
                .exec(txn)
                .await
                .map_err(|e| e.to_string())?;
        }
        "score.revoke" => {
            let Ok(uuid) = text(payload, "event_uuid") else {
                return Ok(());
            };
            let Some(event) = score_events::Entity::find()
                .filter(score_events::Column::Uuid.eq(uuid))
                .one(txn)
                .await
                .map_err(|e| e.to_string())?
            else {
                return Ok(());
            };
            if event.settlement_id.is_some() {
                return Ok(());
            }
            // 与本地撤销（event_delete）一致：分数和可兑换积分都扣回。
            if let Some(student) = students::Entity::find()
                .filter(students::Column::Name.eq(&event.student_name))
                .one(txn)
                .await
                .map_err(|e| e.to_string())?
            {
                let mut active: students::ActiveModel = student.clone().into();
                active.score = Set(student.score - event.delta);
                active.reward_points = Set(student.reward_points - event.delta);
                active.updated_at = Set(timestamp.to_string());
                active.update(txn).await.map_err(|e| e.to_string())?;
            }
            score_events::Entity::delete_by_id(event.id)
                .exec(txn)
                .await
                .map_err(|e| e.to_string())?;
        }
        _ => {}
    }
    Ok(())
}

fn active_reward_points(active: &students::ActiveModel, delta: i32) -> i32 {
    match &active.reward_points {
        sea_orm::ActiveValue::Set(value) => *value + delta,
        sea_orm::ActiveValue::Unchanged(value) => *value + delta,
        sea_orm::ActiveValue::NotSet => delta,
    }
}
