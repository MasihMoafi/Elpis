use codex_protocol::ThreadId;
use codex_protocol::items::TurnItem;
use codex_protocol::models::ResponseItem;
use codex_protocol::protocol::EventMsg;
use codex_protocol::protocol::HistoryPosition;
use codex_rollout::RolloutItem;
use std::io::BufRead;
use std::io::BufReader;
use std::io::Read;
use std::io::Seek;
use std::io::SeekFrom;
use std::sync::Arc;

use super::LocalThreadStore;
use super::live_writer;
use super::model_context;
use super::rollout_lineage::RolloutLineage;
use super::thread_history::find_source_turn;
use super::thread_history::find_visible_turn;
use crate::ForkBoundary;
use crate::PrepareForkParams;
use crate::PreparedFork;
use crate::ThreadStoreError;
use crate::ThreadStoreResult;

pub(super) async fn prepare(
    store: &LocalThreadStore,
    params: PrepareForkParams,
) -> ThreadStoreResult<PreparedFork> {
    let PrepareForkParams {
        thread_id,
        ref boundary,
    } = params;
    let source_reservation = store.live_writer_locks.reserve_lifecycle(thread_id).await;
    // Keep the source reserved until persistence and lineage materialization finish, even if the
    // caller cancels fork preparation.
    let lineage_store = store.clone();
    let (lineage, source_reservation) = tokio::spawn(async move {
        match live_writer::persist_thread(&lineage_store, thread_id).await {
            Ok(()) | Err(ThreadStoreError::ThreadNotFound { .. }) => {}
            Err(err) => return Err(err),
        }
        let lineage = lineage_store
            .resolve_rollout_lineage_for_reference(thread_id)
            .await?;
        Ok::<_, ThreadStoreError>((lineage, source_reservation))
    })
    .await
    .map_err(|err| ThreadStoreError::Internal {
        message: format!("failed to resolve fork lineage: {err}"),
    })??;
    if store.state_db.is_none() {
        return Err(ThreadStoreError::Unsupported {
            operation: "prepare_fork",
        });
    }
    let (history_base, model_context, preview_before_compaction) = lineage
        .read_with_fallback(store, |lineage| {
            read_fork_history(store, thread_id, boundary, lineage)
        })
        .await?;
    let mut fork = PreparedFork::with_source_reservation(
        thread_id,
        history_base,
        Arc::new(model_context),
        source_reservation,
    );
    fork.preview_before_compaction = preview_before_compaction;
    Ok(fork)
}

async fn read_fork_history(
    store: &LocalThreadStore,
    thread_id: ThreadId,
    boundary: &ForkBoundary,
    lineage: RolloutLineage,
) -> ThreadStoreResult<(Option<HistoryPosition>, Vec<RolloutItem>, Option<String>)> {
    let source_segment = lineage
        .segments()
        .last()
        .ok_or_else(|| ThreadStoreError::Internal {
            message: "fork lineage has no source segment".to_string(),
        })?;
    if !matches!(boundary, ForkBoundary::Latest) {
        for segment in lineage
            .segments()
            .iter()
            .take(lineage.segments().len().saturating_sub(1))
        {
            let _ancestor_writer_guard = store.live_writer_locks.lock(segment.rollout_id()).await;
            super::thread_history_materialization::materialize_to_sqlite_with_reads(
                store,
                segment.rollout_id(),
                segment.rollout_path.as_path(),
                &lineage.reads,
            )
            .await?;
        }
    }
    let source_writer_guard = store.live_writer_locks.lock(thread_id).await;
    super::thread_history_materialization::materialize_to_sqlite(
        store,
        source_segment.rollout_id(),
        source_segment.rollout_path.as_path(),
    )
    .await?;

    let history_base = history_base_at_boundary(store, thread_id, boundary, &lineage).await?;
    drop(source_writer_guard);
    let model_context = model_context::load_for_fork(lineage.clone(), history_base).await?;
    // A bounded replay starts with session metadata followed by the compaction. Its opening
    // user message can only be recovered from the transcript within the same fork boundary.
    let preview = if let [RolloutItem::SessionMeta(_), RolloutItem::Compacted(_), ..] =
        model_context.as_slice()
        && let Some(end) = history_base
    {
        let prefix = lineage.truncate_at(end).await?;
        super::thread_history::first_user_preview(store, &prefix).await?
    } else {
        None
    };
    Ok((history_base, model_context, preview))
}

pub(super) async fn history_base_at_boundary(
    store: &LocalThreadStore,
    thread_id: ThreadId,
    boundary: &ForkBoundary,
    lineage: &RolloutLineage,
) -> ThreadStoreResult<Option<HistoryPosition>> {
    let source_segment = lineage
        .segments()
        .last()
        .ok_or_else(|| ThreadStoreError::Internal {
            message: "fork lineage has no source segment".to_string(),
        })?;
    let latest_projection_state =
        super::thread_history::projection_state(store, source_segment.rollout_id())
            .await?
            .ok_or_else(|| ThreadStoreError::Internal {
                message: format!("missing projection state for paginated thread {thread_id}"),
            })?;
    let latest_position = HistoryPosition {
        thread_id: source_segment.rollout_id(),
        end_ordinal_exclusive: latest_projection_state.next_ordinal,
        end_byte_offset: latest_projection_state.next_byte_offset,
    };
    let pool = store.thread_history_db().await?;
    let position = match boundary {
        ForkBoundary::Latest => latest_position,
        ForkBoundary::ThroughTurn(turn_id) => {
            let visible = lineage.for_history_page().await?;
            let row = find_visible_turn(pool, &visible, turn_id.as_str()).await?;
            if row.status == "inProgress" {
                return Err(ThreadStoreError::InvalidRequest {
                    message: format!("lastTurnId '{turn_id}' identifies an in-progress turn"),
                });
            }
            let rollout_end_ordinal = row
                .rollout_end_ordinal
                .ok_or_else(|| missing_turn_position(turn_id.as_str()))?;
            let rollout_end_byte_offset = row
                .rollout_end_byte_offset
                .ok_or_else(|| missing_turn_position(turn_id.as_str()))?;
            HistoryPosition {
                thread_id: row.rollout_id,
                end_ordinal_exclusive: u64::try_from(rollout_end_ordinal)
                    .map_err(|_| invalid_turn_position(turn_id.as_str()))?
                    .checked_add(1)
                    .ok_or_else(|| invalid_turn_position(turn_id.as_str()))?,
                end_byte_offset: u64::try_from(rollout_end_byte_offset)
                    .map_err(|_| invalid_turn_position(turn_id.as_str()))?,
            }
        }
        ForkBoundary::BeforeUserMessage {
            turn_id,
            message_id,
        } => {
            // A child may have a synthetic interruption row for this turn. Its delivered
            // messages live in the original visible segment, bounded by the child's cutoff.
            let visible = lineage.for_history_page().await?;
            let row = find_source_turn(pool, &visible, turn_id).await?;
            let segment = visible
                .segments()
                .iter()
                .find(|segment| segment.rollout_id() == row.rollout_id)
                .ok_or_else(|| invalid_turn_position(turn_id))?;
            let mut end = segment.end.unwrap_or(latest_position);
            if let Some(offset) = row.rollout_end_byte_offset {
                end.end_byte_offset = end
                    .end_byte_offset
                    .min(u64::try_from(offset).map_err(|_| invalid_turn_position(turn_id))?);
            }
            if let Some(ordinal) = row.rollout_end_ordinal {
                end.end_ordinal_exclusive = end
                    .end_ordinal_exclusive
                    .min(u64::try_from(ordinal).map_err(|_| invalid_turn_position(turn_id))? + 1);
            }
            let start = HistoryPosition {
                thread_id: row.rollout_id,
                end_ordinal_exclusive: u64::try_from(row.rollout_ordinal)
                    .map_err(|_| invalid_turn_position(turn_id))?,
                end_byte_offset: u64::try_from(
                    row.rollout_byte_offset
                        .ok_or_else(|| missing_turn_position(turn_id))?,
                )
                .map_err(|_| invalid_turn_position(turn_id))?,
            };
            let turn_id = turn_id.clone();
            let message_id = message_id.clone();
            let path = segment.rollout_path.clone();
            let reads = visible.reads.clone();
            let (stop, _keep_running) = tokio::sync::oneshot::channel::<()>();
            tokio::task::spawn_blocking(move || {
                let file = reads.open(&path, || stop.is_closed()).map_err(|err| {
                    ThreadStoreError::Internal {
                        message: format!("failed to open follow-up history: {err}"),
                    }
                })?;
                before_follow_up(file, start, end, &turn_id, &message_id, || stop.is_closed())
            })
            .await
            .map_err(|err| ThreadStoreError::Internal {
                message: format!("failed to join follow-up scan: {err}"),
            })??
        }
        ForkBoundary::BeforeTurn(turn_id) => {
            let visible = lineage.for_history_page().await?;
            let row = find_source_turn(pool, &visible, turn_id.as_str()).await?;
            if row.rollout_end_ordinal == Some(row.rollout_ordinal) {
                return Err(ThreadStoreError::InvalidRequest {
                    message: format!("turn {turn_id} does not have a persisted start boundary"),
                });
            }
            let rollout_byte_offset = row
                .rollout_byte_offset
                .ok_or_else(|| missing_turn_position(turn_id.as_str()))?;
            HistoryPosition {
                thread_id: row.rollout_id,
                end_ordinal_exclusive: u64::try_from(row.rollout_ordinal)
                    .map_err(|_| invalid_turn_position(turn_id.as_str()))?,
                end_byte_offset: u64::try_from(rollout_byte_offset)
                    .map_err(|_| invalid_turn_position(turn_id.as_str()))?,
            }
        }
    };
    let segment_index = lineage
        .segments()
        .iter()
        .position(|segment| segment.rollout_id() == position.thread_id)
        .ok_or_else(|| ThreadStoreError::Internal {
            message: "fork position is outside the source lineage".to_string(),
        })?;
    if lineage.segments()[segment_index].end.is_some_and(|end| {
        position.end_ordinal_exclusive > end.end_ordinal_exclusive
            || position.end_byte_offset > end.end_byte_offset
    }) {
        return Err(ThreadStoreError::InvalidRequest {
            message: "fork boundary exceeds inherited source history".to_string(),
        });
    }
    let history_base =
        if position.end_ordinal_exclusive == lineage.segments()[segment_index].start_ordinal() {
            segment_index
                .checked_sub(1)
                .and_then(|index| lineage.segments()[index].end)
        } else {
            Some(position)
        };
    Ok(history_base)
}

fn before_follow_up(
    mut file: impl Read + Seek,
    mut cursor: HistoryPosition,
    end: HistoryPosition,
    turn_id: &str,
    message_id: &str,
    is_cancelled: impl Fn() -> bool,
) -> ThreadStoreResult<HistoryPosition> {
    let invalid = || ThreadStoreError::InvalidRequest {
        message: format!("no unambiguous delivered follow-up '{message_id}' in turn '{turn_id}'"),
    };
    let read_error = |err: std::io::Error| ThreadStoreError::Internal {
        message: format!("failed to read follow-up history: {err}"),
    };
    file.seek(SeekFrom::Start(cursor.end_byte_offset))
        .map_err(read_error)?;
    let len = end
        .end_byte_offset
        .checked_sub(cursor.end_byte_offset)
        .ok_or_else(invalid)?;
    let mut reader = BufReader::new(file.take(len));
    let mut bytes = Vec::new();
    let mut started = false;
    let mut saw_user = false;
    let mut previous_input = None;
    let mut found = None;
    while cursor.end_ordinal_exclusive < end.end_ordinal_exclusive {
        if is_cancelled() {
            return Err(read_error(std::io::Error::other(
                "follow-up scan cancelled",
            )));
        }
        bytes.clear();
        let size = reader.read_until(b'\n', &mut bytes).map_err(read_error)?;
        if !bytes.ends_with(b"\n") {
            return Err(invalid());
        }
        let line = codex_rollout::parse_rollout_line_bytes(&bytes).map_err(|_| invalid())?;
        if line.ordinal != Some(cursor.end_ordinal_exclusive) {
            return Err(invalid());
        }
        // Model input and visible completion have different IDs. Only an adjacent
        // user input is safe to remove along with the matching completion.
        let input = match line.item {
            RolloutItem::EventMsg {
                event: EventMsg::TurnStarted(event),
                ..
            } if !started && event.turn_id == turn_id => {
                started = true;
                None
            }
            _ if !started => return Err(invalid()),
            RolloutItem::EventMsg {
                event:
                    EventMsg::TurnStarted(_) | EventMsg::TurnComplete(_) | EventMsg::TurnAborted(_),
                ..
            } => break,
            RolloutItem::ResponseItem(response) if matches!(&response.item, ResponseItem::Message {role, ..} if role == "user") => {
                Some(cursor)
            }
            RolloutItem::EventMsg {
                event: EventMsg::ItemCompleted(event),
                ..
            } if event.turn_id == turn_id => {
                if let TurnItem::UserMessage(user) = event.item {
                    if user.id == message_id {
                        if !saw_user || found.is_some() || message_id.is_empty() {
                            return Err(invalid());
                        }
                        found = Some(previous_input.ok_or_else(invalid)?);
                    }
                    saw_user = true;
                }
                None
            }
            _ => None,
        };
        previous_input = input;
        cursor.end_ordinal_exclusive += 1;
        cursor.end_byte_offset += u64::try_from(size).map_err(|_| invalid())?;
    }
    found.ok_or_else(invalid)
}

fn missing_turn_position(turn_id: &str) -> ThreadStoreError {
    ThreadStoreError::InvalidRequest {
        message: format!("turn {turn_id} does not have persisted rollout positions"),
    }
}

fn invalid_turn_position(turn_id: &str) -> ThreadStoreError {
    ThreadStoreError::Internal {
        message: format!("invalid rollout position for turn {turn_id}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fork_before_follow_up_honors_cancellation_before_decoding() {
        let start = HistoryPosition {
            thread_id: ThreadId::default(),
            end_byte_offset: 0,
            end_ordinal_exclusive: 0,
        };
        let end = HistoryPosition {
            end_byte_offset: 1,
            end_ordinal_exclusive: 1,
            ..start
        };
        let bytes = std::io::Cursor::new([0_u8]);
        let result = before_follow_up(bytes, start, end, "turn", "message", || true);
        assert!(matches!(
            result,
            Err(ThreadStoreError::Internal { message }) if message.contains("cancelled")
        ));
    }
}
