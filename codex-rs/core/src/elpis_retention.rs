//! Select whole exchanges before rendering them in transcript order.
//! The provider's encrypted checkpoint stays outside the verbatim budget.
use super::*;

const GAP: &str = "[Earlier conversation omitted during compaction.]";

fn gap() -> ResponseItemEnvelope {
    ResponseItemEnvelope::new(ResponseItem::Message {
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

type Group = HistoryItemGroup<ResponseItemEnvelope>;

struct Exchange {
    groups: Vec<Group>,
    tokens: usize,
    priority: u8,
    gap_before: bool,
    has_reply: bool,
}

// Compare both speakers on the same signals. These are retention hints only.
// They never grant permission or change the provenance of a message.
fn priority(text: &str) -> u8 {
    let lower = text.to_lowercase();
    let words = lower.split(|c: char| !c.is_alphanumeric());
    let mut score = 0;
    for word in words {
        score = score.max(match word {
            "correction" | "instead" | "never" | "must" | "only" | "cancel" | "revoked"
            | "approved" | "rejected" | "decided" | "agreed" | "constraint" => 3,
            "verified" | "confirmed" | "measured" | "passed" | "failed" | "blocked" | "pending"
            | "remaining" | "unresolved" | "todo" => 2,
            _ => 0,
        });
    }
    score
}

fn exchanges(groups: Vec<Group>, budget: RetainedImageBudget) -> Vec<Exchange> {
    let mut result: Vec<Exchange> = Vec::new();
    let mut gap_before = false;
    for group in groups {
        if is_gap(&group.source) {
            gap_before = true;
            continue;
        }
        let tokens = group_cost(&group, budget).total;
        let (starts_turn, score) = match &group.source.item {
            ResponseItem::Message { role, content, .. } => {
                let text = crate::compact::content_items_to_text(content).unwrap_or_default();
                let score = priority(&text);
                // Keep short replies such as "Approved" and "Terminal only" with the proposal.
                let follow_up = role == "user"
                    && result.last().is_some_and(|previous| previous.has_reply)
                    && tokens <= 32
                    && (score == 3
                        || matches!(
                            text.trim()
                                .to_ascii_lowercase()
                                .trim_end_matches(['.', '!']),
                            "yes" | "no" | "do it" | "go ahead" | "agreed" | "ok"
                        ));
                (
                    role != "assistant" && !follow_up,
                    if follow_up { 3 } else { score },
                )
            }
            _ => (true, 0),
        };
        if gap_before || starts_turn || result.is_empty() {
            result.push(Exchange {
                groups: Vec::new(),
                tokens: 0,
                priority: 0,
                gap_before,
                has_reply: false,
            });
        }
        gap_before = false;
        let exchange = result
            .last_mut()
            .expect("exchange created for this message");
        exchange.tokens = exchange.tokens.saturating_add(tokens);
        exchange.priority = exchange.priority.max(score);
        exchange.has_reply |=
            matches!(&group.source.item, ResponseItem::Message {role, ..} if role == "assistant");
        exchange.groups.push(group);
    }
    result
}

pub(super) fn select(
    groups: Vec<Group>,
    limit: usize,
    budget: RetainedImageBudget,
) -> Vec<ResponseItemEnvelope> {
    let total = groups.iter().fold(0usize, |total, group| {
        total.saturating_add(group_cost(group, budget).total)
    });
    if total <= limit {
        return groups
            .into_iter()
            .flat_map(HistoryItemGroup::into_items)
            .collect();
    }
    let exchanges = exchanges(groups, budget);
    let gap_cost = approx_token_count(GAP);
    let mut keep = vec![false; exchanges.len()];
    let mut remaining = limit;
    let mut first = exchanges.len();
    // Protect a contiguous recent tail, extending to a complete exchange where possible.
    while first > 0 && limit - remaining < limit.div_ceil(4) {
        let index = first - 1;
        let exchange = &exchanges[index];
        let cost = exchange.tokens
            + usize::from(exchanges.get(first).is_some_and(|next| next.gap_before)) * gap_cost;
        if cost > remaining {
            // Keep the native image boundary policy when the tail includes oversized media.
            if first == exchanges.len()
                || exchange
                    .groups
                    .iter()
                    .any(|g| retained_input_image_count(&g.source.item) > 0)
            {
                let tail = exchanges.into_iter().skip(index).flat_map(|exchange| {
                    exchange.gap_before.then(gap).into_iter().chain(
                        exchange
                            .groups
                            .into_iter()
                            .flat_map(HistoryItemGroup::into_items),
                    )
                });
                // Leave space for the native middle-truncation notice.
                let reserve = approx_token_count(&format!("…{} tokens truncated…", u64::MAX));
                return truncate_retained_messages(
                    tail.collect(),
                    limit.saturating_sub(reserve),
                    budget,
                );
            }
            break;
        }
        keep[index] = true;
        remaining -= cost;
        first = index;
    }

    // Adding an exchange can create a gap, extend a span, or join two spans.
    // Charge only the change in markers so short messages do not waste the budget.
    let mut ranked: Vec<_> = (0..first).collect();
    ranked.sort_unstable_by_key(|&i| std::cmp::Reverse((exchanges[i].priority, i)));
    for index in ranked {
        let joins_left = index > 0 && keep[index - 1] && !exchanges[index].gap_before;
        let joins_right = keep.get(index + 1) == Some(&true) && !exchanges[index + 1].gap_before;
        let cost = exchanges[index].tokens;
        let available = remaining + usize::from(joins_left && joins_right) * gap_cost;
        let needed = cost + usize::from(!joins_left && !joins_right) * gap_cost;
        if needed <= available {
            keep[index] = true;
            remaining = available - needed;
        }
    }
    let mut history = Vec::new();
    let mut omitted = false;
    for (exchange, selected) in exchanges.into_iter().zip(keep) {
        if !selected {
            omitted = true;
            continue;
        }
        if (omitted || exchange.gap_before) && !history.is_empty() {
            history.push(gap());
        }
        omitted = false;
        history.extend(
            exchange
                .groups
                .into_iter()
                .flat_map(HistoryItemGroup::into_items),
        );
    }
    history
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;

    fn line(role: &str, text: &str) -> ResponseItemEnvelope {
        let part = if role == "assistant" {
            ContentItem::OutputText { text: text.into() }
        } else {
            ContentItem::InputText { text: text.into() }
        };
        ResponseItemEnvelope::new(ResponseItem::Message {
            id: None,
            role: role.into(),
            content: vec![part],
            phase: None,
            internal_chat_message_metadata_passthrough: None,
        })
    }

    fn compact(items: Vec<ResponseItemEnvelope>, limit: usize) -> Vec<ResponseItemEnvelope> {
        select(
            v2_history_item_groups(items).collect(),
            limit,
            RetainedImageBudget::Enabled,
        )
    }

    #[test]
    fn priorities_choose_exchanges_without_reordering_them() {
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
        let first = compact(input, 100);
        assert_eq!(first, expected);
        assert_eq!(compact(first, 100), expected);
    }

    #[test]
    fn a_new_decision_can_displace_a_previous_selection() {
        let old = line(
            "assistant",
            "Verified the old release on both platforms. The desktop and terminal packages passed every installation check.",
        );
        let previous = line(
            "user",
            "Please check the release notes again before we prepare the next round of builds.",
        );
        let first = compact(vec![old.clone(), previous.clone()], 64);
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
        let second = compact(next, 64);
        assert_eq!(second, vec![correction, tail]);
    }

    #[test]
    fn newest_oversized_exchange_preserves_the_request_and_short_reply() {
        let request = line("user", &"very long request ".repeat(100));
        let reply = line("assistant", "Done.");
        let selected = compact(vec![request, reply.clone()], 128);
        assert_eq!(selected.len(), 2);
        assert_eq!(selected.last(), Some(&reply));
        assert!(message_text_token_count(&selected[0].item) <= 128);
    }
}
