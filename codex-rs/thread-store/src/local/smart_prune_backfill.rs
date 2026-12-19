//! Recover Smart Prune events omitted by older paginated-history projections.
//!
//! The cursor is independent of the normal projection checkpoint: an older engine can keep
//! advancing that checkpoint, and a later read will scan only its newly indexed suffix.

use std::io::BufRead;
use std::io::BufReader;
use std::io::Read;
use std::io::Seek;
use std::io::SeekFrom;
use std::path::Path;

use chrono::DateTime;
use codex_app_server_protocol::project_rollout_line;
use codex_protocol::ThreadId;
use codex_protocol::protocol::EventMsg;

use super::LocalThreadStore;
use super::rollout_lineage::RolloutLineageSegment;
use super::thread_history;
use super::thread_history::ProjectedRolloutLine;
use crate::ThreadStoreError;
use crate::ThreadStoreResult;

const BATCH_BYTES: u64 = 4 * 1024 * 1024;
const MAX_LINE_BYTES: usize = 16 * 1024 * 1024;

pub(super) async fn recover_segment(store: &LocalThreadStore, segment: &RolloutLineageSegment) {
    // A missing source is already handled by the history reader; do not make an otherwise
    // readable indexed conversation unavailable just because it cannot be backfilled.
    let Some(path) = codex_rollout::existing_rollout_path(&segment.rollout_path).await else {
        return;
    };
    // Serialize overlapping recovery reads without blocking the active thread writer.
    let _guard = store
        .smart_prune_recovery_locks
        .lock(segment.rollout_id())
        .await;
    if let Err(error) = recover_rollout(
        store,
        segment.rollout_id(),
        &path,
        segment.end.map(|end| end.end_byte_offset),
    )
    .await
    {
        // Recovery is supplementary: never make an otherwise readable conversation fail
        // to open because its source disappeared or an optional backfill could not run.
        tracing::warn!(thread_id = %segment.rollout_id(), %error, "Smart Prune history backfill did not complete");
    }
}

async fn recover_rollout(
    store: &LocalThreadStore,
    thread_id: ThreadId,
    path: &Path,
    visible_end: Option<u64>,
) -> ThreadStoreResult<()> {
    let Some(state) = thread_history::projection_state(store, thread_id).await? else {
        return Ok(());
    };
    let pool = store.thread_history_db().await?;
    let cursor = sqlx::query_scalar::<_, i64>(
        "SELECT next_byte_offset FROM thread_smart_prune_backfill WHERE thread_id = ?",
    )
    .bind(thread_id.to_string())
    .fetch_optional(pool)
    .await
    .map_err(backfill_error)?
    .unwrap_or(0);
    let mut offset = u64::try_from(cursor).map_err(backfill_error)?;
    if offset > state.next_byte_offset {
        // The ordinary checkpoint can be rewound by recovery without deleting its row.
        sqlx::query("UPDATE thread_smart_prune_backfill SET next_byte_offset = 0 WHERE thread_id = ? AND next_byte_offset = ?")
            .bind(thread_id.to_string())
            .bind(cursor)
            .execute(pool)
            .await
            .map_err(backfill_error)?;
        offset = 0;
    }
    let target = visible_end.map_or(state.next_byte_offset, |end| {
        end.min(state.next_byte_offset)
    });
    if offset >= target {
        return Ok(());
    }
    let inherited_until = match codex_rollout::read_session_meta_line(path).await {
        Ok(meta) => meta.meta.subagent_history_start_ordinal,
        Err(error) => {
            tracing::warn!(%thread_id, %error, "cannot backfill Smart Prune without rollout metadata");
            return Ok(());
        }
    };
    let path = path.to_path_buf();
    let (sender, mut receiver) = tokio::sync::mpsc::channel(2);
    let scan = tokio::task::spawn_blocking(move || {
        scan_batches(&path, offset, target, inherited_until, sender)
    });
    while let Some((next_offset, changes)) = receiver.recv().await {
        thread_history::apply_smart_prune_backfill(store, thread_id, next_offset, changes).await?;
    }
    scan.await.map_err(backfill_error)?
}

fn scan_batches(
    path: &Path,
    start: u64,
    end: u64,
    inherited_until: Option<u64>,
    sender: tokio::sync::mpsc::Sender<(u64, Vec<ProjectedRolloutLine>)>,
) -> ThreadStoreResult<()> {
    let mut file = std::fs::File::open(path).map_err(backfill_error)?;
    let reader: Box<dyn BufRead> = if path.extension().is_some_and(|extension| extension == "zst") {
        // Checkpoints are offsets in the original JSONL, not in compressed bytes. Decode once
        // and skip the already-scanned prefix before processing the new suffix.
        let mut reader =
            BufReader::new(zstd::stream::read::Decoder::new(file).map_err(backfill_error)?);
        let skipped = std::io::copy(&mut reader.by_ref().take(start), &mut std::io::sink())
            .map_err(backfill_error)?;
        if skipped != start {
            return Ok(());
        }
        Box::new(reader)
    } else {
        file.seek(SeekFrom::Start(start)).map_err(backfill_error)?;
        Box::new(BufReader::new(file))
    };
    let mut reader = reader.take(end - start);
    let mut offset = start;
    while offset < end {
        let batch_start = offset;
        let mut changes = Vec::new();
        while offset < end && offset - batch_start < BATCH_BYTES {
            let mut line = Vec::new();
            let mut consumed = 0_u64;
            let mut complete = false;
            loop {
                let available = reader.fill_buf().map_err(backfill_error)?;
                if available.is_empty() {
                    break;
                }
                let length = available
                    .iter()
                    .position(|byte| *byte == b'\n')
                    .map_or(available.len(), |index| index + 1);
                complete = available[length - 1] == b'\n';
                let keep = length.min(MAX_LINE_BYTES.saturating_add(1).saturating_sub(line.len()));
                line.extend_from_slice(&available[..keep]);
                reader.consume(length);
                consumed = consumed
                    .checked_add(u64::try_from(length).map_err(backfill_error)?)
                    .ok_or_else(|| backfill_error("rollout offset overflow"))?;
                if complete {
                    break;
                }
            }
            if !complete {
                // A changed/missing source must not cause an endless loop or advance past its data.
                break;
            }
            offset = offset
                .checked_add(consumed)
                .ok_or_else(|| backfill_error("rollout offset overflow"))?;
            let mentions_prune = line
                .windows(b"smart_prune".len())
                .any(|part| part == b"smart_prune");
            if line.len() > MAX_LINE_BYTES {
                if mentions_prune {
                    tracing::warn!(path = %path.display(), offset, "skipping oversized Smart Prune rollout line");
                }
                continue;
            }
            if !mentions_prune {
                continue;
            }
            let Ok(value) = serde_json::from_slice::<serde_json::Value>(&line) else {
                continue;
            };
            let Ok(line) = codex_rollout::decode_rollout_line(value) else {
                continue;
            };
            let Some(ordinal) = line.ordinal else {
                continue;
            };
            if inherited_until.is_some_and(|start| ordinal < start) {
                continue;
            }
            if matches!(line.item.event_msg(), Some(EventMsg::SmartPrune(_))) {
                let projected = project_rollout_line(&line);
                let fallback_created_at_ms = DateTime::parse_from_rfc3339(&line.timestamp)
                    .ok()
                    .map(|timestamp| timestamp.timestamp_millis());
                if fallback_created_at_ms.is_none()
                    && projected
                        .changed_items
                        .iter()
                        .any(|change| change.item.started_at_ms.is_none())
                {
                    // Match normal projection when both the event and line timestamps are absent.
                    continue;
                }
                changes.push(ProjectedRolloutLine {
                    ordinal,
                    start_byte_offset: offset - consumed,
                    end_byte_offset: offset,
                    verifiable: false,
                    fallback_created_at_ms,
                    changes: projected,
                    realtime_item: None,
                });
            }
        }
        if offset == batch_start || sender.blocking_send((offset, changes)).is_err() {
            break;
        }
    }
    Ok(())
}

fn backfill_error(error: impl std::fmt::Display) -> ThreadStoreError {
    ThreadStoreError::Internal {
        message: format!("Smart Prune history backfill failed: {error}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use codex_protocol::elpis_smart_prune::SmartPruneEvent;
    use codex_rollout::RolloutItem;
    use codex_rollout::RolloutLine;

    #[tokio::test]
    async fn smart_prune_backfill_streams_compressed_suffix() {
        fn line(ordinal: u64, call_id: &str) -> String {
            let event = SmartPruneEvent {
                attempt_id: "attempt".into(),
                call_id: call_id.into(),
                tool: "exec_command".into(),
                occurred_at_ms: 123,
                source_tokens: 3027,
                admitted_tokens: 104,
                kept: None,
                failure_reason: None,
            };
            format!(
                "{}\n",
                serde_json::to_string(&RolloutLine {
                    timestamp: "2026-12-08T00:00:00Z".into(),
                    ordinal: Some(ordinal),
                    item: RolloutItem::EventMsg(EventMsg::SmartPrune(event)),
                })
                .expect("serialize line")
            )
        }
        let home = tempfile::TempDir::new().expect("temp dir");
        let path = home.path().join("rollout.jsonl.zst");
        let prefix = line(1, "old-call");
        let suffix = line(2, "new-call");
        let bytes = format!("{prefix}{suffix}");
        let compressed = zstd::stream::encode_all(bytes.as_bytes(), 0).expect("compress");
        std::fs::write(&path, compressed).expect("write rollout");
        let (sender, mut receiver) = tokio::sync::mpsc::channel(2);
        let start = u64::try_from(prefix.len()).expect("prefix length");
        let end = u64::try_from(bytes.len()).expect("rollout length");
        let scan =
            tokio::task::spawn_blocking(move || scan_batches(&path, start, end, None, sender));
        let (next, changes) = receiver.recv().await.expect("scan batch");
        scan.await.expect("join scan").expect("scan compressed");
        assert_eq!(next, end);
        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].ordinal, 2);
        assert_eq!(changes[0].start_byte_offset, start);
        assert_eq!(changes[0].end_byte_offset, end);
        assert!(changes[0].fallback_created_at_ms.is_some());
        assert!(matches!(
            &changes[0].changes.changed_items[0].item.payload,
            codex_app_server_protocol::ThreadItemPayload::SmartPrune { prune, .. }
                if prune.call_id == "new-call"
        ));
    }
}
