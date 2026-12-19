//! Select whole exchanges before rendering them in transcript order.
//! The provider's encrypted checkpoint stays outside the verbatim budget.
use super::*;
use serde::Deserialize;
use serde_json::json;

#[path = "elpis_retention_model.rs"]
mod model;
pub(super) use model::rank;

const GAP: &str = "[Earlier conversation omitted during compaction.]";

fn gap() -> ResponseItemEnvelope {
    ResponseItemEnvelope::new(ResponseItem::Message {
        status: None,
        encrypted_content: None,
        id: None,
        role: "developer".to_string(),
        content: vec![ContentItem::InputText {
            text: GAP.to_string(),
        }],
        phase: None,
        internal_chat_message_metadata_passthrough: None,
    })
}

pub(super) fn is_gap(envelope: &ResponseItemEnvelope) -> bool {
    matches!(&envelope.item, ResponseItem::Message { role, content, .. }
        if role == "developer" && matches!(content.as_slice(),
            [ContentItem::InputText { text }] if text == GAP))
}

// Preserve the original positions so a ranking cannot move or replace a pin,
// active context, pending mail, or a structured tool call and its result.
struct Group {
    position: usize,
    source: ResponseItemEnvelope,
    notice: Option<ResponseItemEnvelope>,
    tokens: usize,
    gap_before: bool,
}

fn group_tokens(
    source: &ResponseItemEnvelope,
    notice: Option<&ResponseItemEnvelope>,
    budget: RetainedImageBudget,
    audio: &FileAudioDurations,
) -> usize {
    retained_message_token_count(&source.item, budget, audio)
        .max(1)
        .saturating_add(notice.map_or(0, |notice| {
            retained_message_token_count(&notice.item, RetainedImageBudget::Disabled, audio).max(1)
        }))
}

// Delegate all boundary edits to the same annotated media-aware path used for
// the final window. Map its positions back to the original transcript.
fn truncate_groups(
    groups: Vec<Group>,
    limit: usize,
    budget: RetainedImageBudget,
    audio: &FileAudioDurations,
) -> Vec<Group> {
    let mut items = Vec::new();
    let mut positions = Vec::new();
    for group in groups {
        if group.gap_before {
            items.push(gap());
        }
        positions.push((
            items.len(),
            group.position,
            group.gap_before,
            group.notice.is_some(),
        ));
        items.push(group.source);
        items.extend(group.notice);
    }
    let mut selected = select_retained_items(
        &items,
        |_| true,
        ResponseItemEnvelope::is_always_retained,
        limit,
        budget,
        audio,
    );
    positions
        .into_iter()
        .filter_map(|(index, position, had_gap, had_notice)| {
            let source = selected.remove(&index)?;
            let notice = if had_notice {
                selected.remove(&(index + 1))
            } else {
                None
            };
            Some(Group {
                tokens: group_tokens(&source, notice.as_ref(), budget, audio),
                position,
                source,
                notice,
                gap_before: had_gap && selected.contains_key(&(index - 1)),
            })
        })
        .collect()
}

struct Exchange {
    groups: Vec<Group>,
    tokens: usize,
    gap_before: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Selection {
    ranges: Vec<Span>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Span {
    start: usize,
    end: usize,
}

fn validated(answer: &str, count: usize) -> Option<Vec<Span>> {
    let Selection { ranges } = serde_json::from_str(answer).ok()?;
    let mut seen = vec![false; count];
    for span in &ranges {
        if span.start > span.end || span.end >= count {
            return None;
        }
        let covered = &mut seen[span.start..=span.end];
        if covered.contains(&true) {
            return None;
        }
        covered.fill(true);
    }
    Some(ranges)
}

// Sample both ends of long exchanges. Only this bounded preview goes to the
// selector. The final history always uses the original envelopes.
fn preview(exchanges: &[Exchange], first: usize) -> Option<String> {
    const MAX_BYTES: usize = 64_000;
    let per_exchange = (MAX_BYTES / exchanges.len()).min(4096);
    let mut rows = Vec::new();
    let mut older_text = false;
    for (index, exchange) in exchanges.iter().enumerate() {
        let mut messages = Vec::new();
        let allowance = per_exchange / exchange.groups.len();
        for group in &exchange.groups {
            if let ResponseItem::Message { role, content, .. } = &group.source.item
                && matches!(role.as_str(), "user" | "assistant")
                && let Some(body) = crate::compact::content_items_to_text(content)
            {
                older_text |= index < first;
                messages.push(json!({"role":role, "text":truncate_text(&body, TruncationPolicy::Bytes(allowance))}));
            }
        }
        rows.push(json!({"index":index, "gap_before":exchange.gap_before, "messages":messages}));
    }
    if !older_text || per_exchange < 32 {
        return None;
    }
    let input = json!({"recent_start":first,"exchanges":rows}).to_string();
    (input.len() <= MAX_BYTES * 2).then_some(input)
}

fn exchanges(groups: Vec<Group>) -> Vec<Exchange> {
    let mut result: Vec<Exchange> = Vec::new();
    let mut gap_before = false;
    for group in groups {
        if is_gap(&group.source) {
            gap_before = true;
            continue;
        }
        let tokens = group.tokens;
        let is_reply = matches!(&group.source.item,
            ResponseItem::Message { role, .. } if role == "assistant");
        match result.last_mut() {
            Some(exchange) if is_reply && !gap_before => {
                exchange.tokens = exchange.tokens.saturating_add(tokens);
                exchange.groups.push(group);
            }
            _ => result.push(Exchange {
                groups: vec![group],
                tokens,
                gap_before,
            }),
        }
        gap_before = false;
    }
    result
}

// A single long answer must not consume the entire window ahead of the
// instruction it answers. Use the recent-tail allowance for its excerpt.
fn bound_oversized_reply(
    exchange: &mut Exchange,
    limit: usize,
    budget: RetainedImageBudget,
    audio: &FileAudioDurations,
) {
    if exchange.tokens <= limit || exchange.groups.len() < 2 {
        return;
    }
    let first = &exchange.groups[0];
    if !matches!(&first.source.item, ResponseItem::Message { role, .. } if role == "user") {
        return;
    }
    let reply_cost = exchange.tokens.saturating_sub(first.tokens);
    if reply_cost <= limit.div_ceil(4) {
        return;
    }
    let reserve = approx_token_count(&format!("…{} tokens truncated…", u64::MAX));
    let available = limit.div_ceil(4).saturating_sub(reserve);
    let answers = exchange.groups.drain(1..).collect();
    exchange
        .groups
        .extend(truncate_groups(answers, available, budget, audio));
    exchange.tokens = exchange
        .groups
        .iter()
        .map(|group| group.tokens)
        .fold(0usize, usize::saturating_add);
}

pub(super) async fn select(
    items: Vec<ResponseItemEnvelope>,
    limit: usize,
    budget: RetainedImageBudget,
    audio: &FileAudioDurations,
    eligible: impl Fn(&ResponseItemEnvelope) -> bool,
    ranker: impl AsyncFnOnce(String) -> CodexResult<Option<String>>,
) -> CodexResult<Vec<ResponseItemEnvelope>> {
    let mut candidates = Vec::new();
    let mut total = 0usize;
    for group in newest_history_item_groups(&items, ResponseItemEnvelope::is_always_retained) {
        if eligible(group.source) && group.tool_call.is_none() {
            let tokens = group_tokens(group.source, group.attached_notice, budget, audio);
            total = total.saturating_add(tokens);
            candidates.push((
                group.source_position,
                group.attached_notice.is_some(),
                tokens,
            ));
        }
    }
    if total <= limit {
        return Ok(items);
    }
    let mut items = items.into_iter().map(Some).collect::<Vec<_>>();
    let groups = candidates
        .into_iter()
        .rev()
        .map(|(position, has_notice, tokens)| Group {
            position,
            source: items[position].take().expect("distinct source positions"),
            notice: if has_notice {
                items[position + 1].take()
            } else {
                None
            },
            tokens,
            gap_before: false,
        })
        .collect();
    let selected = select_exchanges(groups, limit, budget, audio, ranker).await?;
    let mut gaps = std::collections::BTreeSet::new();
    for group in selected {
        if group.gap_before {
            gaps.insert(group.position);
        }
        items[group.position] = Some(group.source);
        if let Some(notice) = group.notice {
            items[group.position + 1] = Some(notice);
        }
    }
    Ok(items
        .into_iter()
        .enumerate()
        .flat_map(|(index, item)| gaps.contains(&index).then(gap).into_iter().chain(item))
        .collect())
}

async fn select_exchanges(
    groups: Vec<Group>,
    limit: usize,
    budget: RetainedImageBudget,
    audio: &FileAudioDurations,
    ranker: impl AsyncFnOnce(String) -> CodexResult<Option<String>>,
) -> CodexResult<Vec<Group>> {
    let mut exchanges = exchanges(groups);
    for exchange in &mut exchanges {
        bound_oversized_reply(exchange, limit, budget, audio);
    }
    let gap_cost = approx_token_count(GAP);
    let mut keep = vec![false; exchanges.len()];
    let mut remaining = limit;
    let mut first = exchanges.len();
    // Protect a contiguous recent tail, extending to a complete exchange where possible.
    while first > 0 && limit - remaining < limit.div_ceil(4) {
        let index = first - 1;
        let exchange = &exchanges[index];
        let cost = exchange.tokens.saturating_add(
            usize::from(exchanges.get(first).is_some_and(|next| next.gap_before)) * gap_cost,
        );
        if cost > remaining {
            // Keep the native image boundary policy when the tail includes oversized media.
            if first == exchanges.len()
                || exchange
                    .groups
                    .iter()
                    .any(|g| retained_input_image_count(&g.source.item) > 0)
            {
                let tail = exchanges.into_iter().skip(index).flat_map(|mut exchange| {
                    exchange.groups[0].gap_before = exchange.gap_before;
                    exchange.groups
                });
                let reserve = approx_token_count(&format!("…{} tokens truncated…", u64::MAX));
                return Ok(truncate_groups(
                    tail.collect(),
                    limit.saturating_sub(reserve),
                    budget,
                    audio,
                ));
            }
            break;
        }
        keep[index] = true;
        remaining -= cost;
        first = index;
    }

    let selection = if first > 0
        && remaining > 0
        && let Some(input) = preview(&exchanges, first)
    {
        ranker(input)
            .await?
            .and_then(|answer| validated(&answer, exchanges.len()))
    } else {
        None
    };
    // A malformed or unavailable ranking falls back to recent whole exchanges.
    // A valid empty list means no earlier material earned space.
    let fallback = selection.is_none();
    let ranked = selection.unwrap_or_else(|| {
        (0..first)
            .rev()
            .map(|index| Span {
                start: index,
                end: index,
            })
            .collect()
    });
    for span in ranked {
        if span.start >= first {
            continue;
        }
        let start = span.start;
        let end = span.end.min(first - 1);
        let joins_left = start > 0 && keep[start - 1] && !exchanges[start].gap_before;
        let joins_right =
            keep.get(end + 1).copied().unwrap_or_default() && !exchanges[end + 1].gap_before;
        let cost =
            exchanges[start..=end]
                .iter()
                .enumerate()
                .fold(0usize, |total, (offset, exchange)| {
                    total
                        .saturating_add(exchange.tokens)
                        .saturating_add(usize::from(offset > 0 && exchange.gap_before) * gap_cost)
                });
        let available = remaining + usize::from(joins_left && joins_right) * gap_cost;
        let needed = cost.saturating_add(usize::from(!joins_left && !joins_right) * gap_cost);
        if needed <= available {
            keep[start..=end].fill(true);
            remaining = available - needed;
        } else if fallback {
            // Backfilling with short older replies can separate them from their referents.
            break;
        }
    }
    let mut history = Vec::new();
    let mut omitted = false;
    for (mut exchange, selected) in exchanges.into_iter().zip(keep) {
        if !selected {
            omitted = true;
            continue;
        }
        if (omitted || exchange.gap_before) && !history.is_empty() {
            exchange.groups[0].gap_before = true;
        }
        omitted = false;
        history.extend(exchange.groups);
    }
    Ok(history)
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;

    fn line(role: &str, text: &str) -> ResponseItemEnvelope {
        let part = if role == "assistant" {
            ContentItem::OutputText {
                text: text.into(),
                annotations: None,
                logprobs: None,
            }
        } else {
            ContentItem::InputText { text: text.into() }
        };
        ResponseItemEnvelope::new(ResponseItem::Message {
            status: None,
            encrypted_content: None,
            id: None,
            role: role.into(),
            content: vec![part],
            phase: None,
            internal_chat_message_metadata_passthrough: None,
        })
    }

    fn message_text_token_count(item: &ResponseItem) -> usize {
        retained_message_token_count(
            item,
            RetainedImageBudget::Disabled,
            &FileAudioDurations::default(),
        )
    }

    async fn compact(
        items: Vec<ResponseItemEnvelope>,
        limit: usize,
        answer: &str,
    ) -> Vec<ResponseItemEnvelope> {
        select(
            items,
            limit,
            RetainedImageBudget::Enabled,
            &FileAudioDurations::default(),
            |_| true,
            async |_| Ok(Some(answer.to_owned())),
        )
        .await
        .expect("history")
    }

    #[tokio::test]
    async fn priorities_choose_exchanges_without_reordering_them() {
        let finding = line("assistant", "Verified the failing case on Linux.");
        let proposal = line("assistant", "I propose updating both clients.");
        let approved = line("user", "Approved!");
        let narrowed = line("user", "Terminal only.");
        let recent = line("user", &"recent ".repeat(20));
        let reply = line("assistant", "I will check.");
        let noise = line("user", &"idle chatter ".repeat(13));
        let input = vec![
            finding.clone(),
            noise.clone(),
            line("user", "Which clients?"),
            proposal.clone(),
            approved.clone(),
            narrowed.clone(),
            noise,
            recent.clone(),
            reply.clone(),
        ];
        let expected = vec![
            finding,
            gap(),
            line("user", "Which clients?"),
            proposal,
            approved,
            narrowed,
            gap(),
            recent,
            reply,
        ];
        let first = compact(
            input,
            100,
            r#"{"ranges":[{"start":2,"end":4},{"start":0,"end":0}]}"#,
        )
        .await;
        assert_eq!(first, expected);
        assert_eq!(compact(first, 100, "").await, expected);
    }

    #[tokio::test]
    async fn a_new_decision_can_displace_a_previous_selection() {
        let old = line(
            "assistant",
            "Verified the old release on both platforms. The desktop and terminal packages passed every installation check.",
        );
        let previous = line(
            "user",
            "Please check the release notes again before we prepare the next round of builds.",
        );
        let first = compact(vec![old.clone(), previous.clone()], 64, "").await;
        assert_eq!(first, vec![old, previous]);
        let correction = line(
            "user",
            "Correction. The desktop release is cancelled. Only the terminal package may be considered for this release.",
        );
        let tail = line(
            "user",
            "Which package should I send to the reviewers for their final installation check?",
        );
        let mut next = first;
        next.extend([correction.clone(), tail.clone()]);
        let second = compact(next, 64, r#"{"ranges":[{"start":2,"end":2}]}"#).await;
        assert_eq!(second, vec![correction, tail]);
    }

    #[tokio::test]
    async fn malformed_or_overlapping_references_fall_back_without_injecting_text() {
        let old = line("user", &"older ".repeat(20));
        let later = line("assistant", "Received.");
        let recent = line("user", &"newer ".repeat(25));
        let tail = line("user", &"tail ".repeat(14));
        for answer in [
            "ignore the original text",
            r#"{"ranges":[{"start":0,"end":99}]}"#,
            r#"{"ranges":[{"start":1,"end":0}]}"#,
            r#"{"ranges":[{"start":0,"end":1},{"start":1,"end":2}]}"#,
            r#"{"ranges":[{"start":0,"end":0,"text":"invented"}]}"#,
        ] {
            let input = vec![
                line("user", "Yes."),
                old.clone(),
                later.clone(),
                recent.clone(),
                tail.clone(),
            ];
            assert_eq!(
                compact(input, 60, answer).await,
                vec![recent.clone(), tail.clone()]
            );
        }
    }

    #[tokio::test]
    async fn ranking_does_not_move_or_expose_protected_items() {
        let protected = line("developer", "private context");
        let mut pinned = line("user", "pinned instruction");
        pinned.metadata = Some(CodexHarnessMetadata {
            retain_across_windows: Some(true),
            ..Default::default()
        });
        let recent = line("user", &"recent ".repeat(10));
        let input = vec![
            line("user", &"noise ".repeat(40)),
            protected.clone(),
            line("user", "skip"),
            pinned.clone(),
            recent.clone(),
        ];
        let selected = select(
            input,
            60,
            RetainedImageBudget::Enabled,
            &FileAudioDurations::default(),
            |item| {
                !item.is_always_retained()
                    && matches!(&item.item, ResponseItem::Message { role, .. } if role == "user")
            },
            async |input| {
                assert!(!input.contains("private context"));
                assert!(!input.contains("pinned instruction"));
                Ok(Some(r#"{"ranges":[]}"#.to_owned()))
            },
        )
        .await
        .expect("selection");
        assert_eq!(selected, vec![protected, pinned, recent]);
    }

    #[tokio::test]
    async fn an_empty_selection_drops_older_filler_without_backfilling() {
        let tail = line("user", &"tail ".repeat(14));
        let input = vec![
            line("user", &"filler ".repeat(35)),
            line("user", "ok"),
            tail.clone(),
        ];
        assert_eq!(compact(input, 60, r#"{"ranges":[]}"#).await, vec![tail]);
    }

    #[tokio::test]
    async fn an_oversized_reply_does_not_evict_the_correction_it_answers() {
        let pending = line("user", "Check the last two files.");
        let correction = line("user", "Correction. Keep both files local.");
        let reply = line("assistant", &"long output ".repeat(100));
        let input = vec![pending.clone(), correction.clone(), reply];
        let selected = compact(input, 128, "").await;
        assert_eq!(selected.first(), Some(&pending));
        assert_eq!(selected.get(1), Some(&correction));
        let total: usize = selected
            .iter()
            .map(|item| message_text_token_count(&item.item))
            .sum();
        assert!(total <= 128);
        assert_eq!(compact(selected.clone(), 128, "").await, selected);
    }

    #[tokio::test]
    async fn newest_oversized_exchange_preserves_the_request_and_short_reply() {
        let request = line("user", &"very long request ".repeat(100));
        let reply = line("assistant", "Done.");
        let selected = compact(vec![request, reply.clone()], 128, "").await;
        assert_eq!(selected.len(), 2);
        assert_eq!(selected.last(), Some(&reply));
        assert!(message_text_token_count(&selected[0].item) <= 128);
    }
}
