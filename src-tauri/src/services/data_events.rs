//! `ss:data-updated` 事件的合并发送。
//!
//! 网页 / 手机 / MCP 客户端批量写分时，每写一条都会触发一次
//! `ss:data-updated`；前端每收到一次就要重查学生列表、最近一条积分和区间统计，
//! 合计约 7 次数据库查询。8 条连写就会在十几毫秒内堆出 56 个并发查询，
//! 把只有 1 个连接的 SQLite 池和 Tauri IPC 通道挤满，主界面便会卡在
//! loading 状态不再恢复。
//!
//! 这里把 `COALESCE_WINDOW` 内到达的多次变更合并成一次事件再发给前端：
//! 批次内类别一致就原样发出，不一致则退化为 `all`——前端对各单据类别
//! 本来都是全量重查，因此合并不会丢更新。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde_json::json;
use tauri::{AppHandle, Emitter};

/// 合并窗口：窗口内到达的写入只会让前端刷新一次。
const COALESCE_WINDOW: Duration = Duration::from_millis(300);

static PENDING: Mutex<Vec<(&'static str, &'static str)>> = Mutex::new(Vec::new());
static SCHEDULED: AtomicBool = AtomicBool::new(false);

/// 发送一次（可合并的）`ss:data-updated`。
///
/// `category` 与 `source` 都取调用方的字面量，便于零拷贝放进静态队列。
pub fn emit_data_updated(app: &AppHandle, category: &'static str, source: &'static str) {
    {
        let mut pending = PENDING
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        pending.push((category, source));
    }
    schedule_flush(app.clone());
}

fn schedule_flush(app: AppHandle) {
    if SCHEDULED.swap(true, Ordering::SeqCst) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(COALESCE_WINDOW).await;
        let batch = {
            let mut pending = PENDING
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let drained = std::mem::take(&mut *pending);
            // 先清标记再释放锁：此后到达的写入会重新排期，不会被吞掉。
            SCHEDULED.store(false, Ordering::SeqCst);
            drained
        };
        if batch.is_empty() {
            return;
        }
        let _ = app.emit(
            "ss:data-updated",
            json!({
                "category": merge_category(&batch),
                "source": merge_source(&batch),
                "coalesced": batch.len(),
            }),
        );
        // 发事件期间可能又有写入落进队列，补一次排期。
        let has_pending = {
            let pending = PENDING
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            !pending.is_empty()
        };
        if has_pending {
            schedule_flush(app);
        }
    });
}

fn merge_category(batch: &[(&'static str, &'static str)]) -> &'static str {
    let first = batch[0].0;
    if batch.iter().all(|(category, _)| *category == first) {
        first
    } else {
        "all"
    }
}

fn merge_source(batch: &[(&'static str, &'static str)]) -> &'static str {
    let first = batch[0].1;
    if batch.iter().all(|(_, source)| *source == first) {
        first
    } else {
        "mixed"
    }
}
