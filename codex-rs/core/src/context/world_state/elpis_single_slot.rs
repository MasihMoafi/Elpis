//! Single-slot World State sections. Keep the cached prefix when adding sources.
//! Rebuild only a section carrying withdrawn content, including in resumed history.

use std::collections::BTreeSet;
use std::sync::Arc;

use codex_context_fragments::set_annotated_content;
use codex_context_fragments::to_annotated_content;
use codex_history::ResponseItemEnvelope;
use codex_protocol::models::ContentItem;
use codex_protocol::models::ResponseItem;

use super::AgentsMdState;
use super::ErasedWorldStateSection;
use super::PreviousSectionState;
use super::WorldState;
use super::WorldStateSection;
use super::WorldStateSnapshot;
use crate::elpis_admission::ELPIS_CONTINUITY_WORLD_STATE_ID;
use crate::elpis_admission::continuity_sources;

impl WorldState {
    /// Scan the retained fragments too: a resumed rollout can already have a
    /// withdrawal in its snapshot but still carry the old file in its prefix.
    pub(crate) fn vacate_stale_sources(
        &self,
        items: &mut Arc<Vec<ResponseItemEnvelope>>,
        snapshot: &WorldStateSnapshot,
    ) -> bool {
        let sections = &snapshot.sections;
        // The step defers changed instructions to the input message. Its persisted
        // snapshot still describes the old copy until delivery, so consult the
        // currently admitted section before deciding which old copies to remove.
        let deferred = if self.with_input && self.ledger_filtered_instructions {
            self.sections
                .get(AgentsMdState::ID)
                .and_then(|section| section.render_diff(PreviousSectionState::Absent, None).0)
        } else {
            None
        };
        let instructions = deferred
            .as_ref()
            .or_else(|| sections.get(AgentsMdState::ID))
            .and_then(|value| value["text"].as_str());
        let files = sections
            .get(ELPIS_CONTINUITY_WORLD_STATE_ID)
            .and_then(|value| value["body"].as_str())
            .map(continuity_sources)
            .unwrap_or_default();
        // The durable rollout can include both sides of an exclusion followed by
        // re-admission. Rebuild repeated blocks even if every path is now allowed.
        let mut seen_rules = BTreeSet::new();
        let mut seen_blocks = BTreeSet::new();
        let mut stale = BTreeSet::new();
        for envelope in items.iter() {
            let ResponseItem::Message { role, content, .. } = &envelope.item else {
                continue;
            };
            for part in content {
                let ContentItem::InputText { text } = part else {
                    continue;
                };
                if <AgentsMdState as WorldStateSection>::matches_retained_fragment(role, text)
                    && let Some((_, body)) = text.split_once("<INSTRUCTIONS>\n")
                    && let Some(rule) = body.strip_suffix("\n</INSTRUCTIONS>")
                    && (!seen_rules.insert(rule)
                        || (self.ledger_filtered_instructions
                            && !instructions.is_some_and(|current| current.contains(rule))))
                {
                    stale.insert(AgentsMdState::ID);
                }
                if let Some(section) = self.sections.get(ELPIS_CONTINUITY_WORLD_STATE_ID)
                    && section.matches_retained_fragment(role, text)
                    && continuity_sources(text).into_iter().any(|(path, block)| {
                        !seen_blocks.insert(block)
                            || !files.iter().any(|(current, _)| *current == path)
                    })
                {
                    stale.insert(ELPIS_CONTINUITY_WORLD_STATE_ID);
                }
            }
        }
        !stale.is_empty() && self.vacate_slots(items, &stale, true)
    }

    /// Removes every copy and note of every single-slot section from `items`, for a compaction
    /// that re-supplies each section's current content after it. Returns whether any went.
    pub(crate) fn vacate_all_single_slot_fragments(
        &self,
        items: &mut Arc<Vec<ResponseItemEnvelope>>,
    ) -> bool {
        let all = self
            .sections
            .iter()
            .filter(|(_, section)| section.owns_single_history_slot())
            .map(|(id, _)| *id)
            .collect::<BTreeSet<&str>>();
        !all.is_empty() && self.vacate_single_slot_fragments(items, &all)
    }

    /// Reconciles every single-slot section against retained history. `refilled` names the
    /// sections that rendered a new fragment in this update; their older copies all go. An
    /// empty slot loses every copy; an unchanged visible slot keeps only its newest copy.
    /// Returns whether history changed. History is cloned only when something is removed.
    pub(crate) fn vacate_single_slot_fragments(
        &self,
        items: &mut Arc<Vec<ResponseItemEnvelope>>,
        refilled: &BTreeSet<&str>,
    ) -> bool {
        self.vacate_slots(items, refilled, false)
    }

    fn vacate_slots(
        &self,
        items: &mut Arc<Vec<ResponseItemEnvelope>>,
        refilled: &BTreeSet<&str>,
        only_refilled: bool,
    ) -> bool {
        let single_slots = self
            .sections
            .iter()
            .filter(|(_, section)| section.owns_single_history_slot())
            .filter(|(id, _)| !only_refilled || refilled.contains(**id))
            .map(|(id, section)| (*id, section.as_ref()))
            .collect::<Vec<_>>();
        if single_slots.is_empty() {
            return false;
        }
        let removals = stale_slot_contents(items.as_slice(), &single_slots, refilled);
        if removals.is_empty() {
            return false;
        }
        let items = Arc::make_mut(items);
        // Newest first, and content indices descending, so each removal keeps the remaining
        // indices valid.
        for (item_index, content_indices) in removals {
            let item = &mut items[item_index].item;
            let Some(mut parts) = to_annotated_content(item) else {
                continue;
            };
            for content_index in content_indices {
                parts.remove(content_index);
            }
            if parts.is_empty() {
                items.remove(item_index);
            } else {
                let _ = set_annotated_content(item, parts);
            }
        }
        true
    }
}

/// Finds the retained single-slot copies that must go, as `(item index, content indices)`
/// with both levels ordered newest first.
fn stale_slot_contents(
    items: &[ResponseItemEnvelope],
    single_slots: &[(&'static str, &(dyn ErasedWorldStateSection + 'static))],
    refilled: &BTreeSet<&str>,
) -> Vec<(usize, Vec<usize>)> {
    let mut newest_retained = BTreeSet::<&str>::new();
    let mut removals = Vec::new();
    for (item_index, envelope) in items.iter().enumerate().rev() {
        let ResponseItem::Message { role, content, .. } = &envelope.item else {
            continue;
        };
        let mut stale = Vec::new();
        for (content_index, content) in content.iter().enumerate().rev() {
            let ContentItem::InputText { text } = content else {
                continue;
            };
            let mut matched_slot = None;
            let mut remove = false;
            for (id, section) in single_slots {
                if !section.matches_retained_fragment(role, text) {
                    continue;
                }
                if refilled.contains(*id)
                    || !section.has_model_visible_content()
                    || newest_retained.contains(*id)
                {
                    remove = true;
                    break;
                }
                matched_slot = Some(*id);
            }
            if remove {
                stale.push(content_index);
            } else if let Some(id) = matched_slot {
                newest_retained.insert(id);
            }
        }
        if !stale.is_empty() {
            removals.push((item_index, stale));
        }
    }
    removals
}
