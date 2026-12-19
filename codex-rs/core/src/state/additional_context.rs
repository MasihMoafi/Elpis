//! Elpis prompt projection. World State owns delivered context and its stable item IDs.

use crate::context::world_state::ActiveInputContext;
use crate::context_manager::ContextManager;
use codex_context_fragments::additional_context_key;
use codex_history::ResponseItemEnvelope;
use codex_protocol::models::ContentItem;
use codex_protocol::models::ResponseItem;
use std::collections::BTreeSet;

pub(crate) enum ContextProjection {
    Sample,
    Compaction,
}

pub(crate) struct AdditionalContextStore;

impl AdditionalContextStore {
    /// Recognize only standalone, classified messages. Text alone never grants provenance.
    fn fragment(item: &ResponseItem) -> Option<(&str, &str)> {
        let ResponseItem::Message {
            role,
            content,
            internal_chat_message_metadata_passthrough: Some(metadata),
            ..
        } = item
        else {
            return None;
        };
        let [kind] = metadata.content_item_kinds.as_deref()? else {
            return None;
        };
        let key = additional_context_key(kind)?;
        if !matches!(content.as_slice(), [ContentItem::InputText { .. }])
            || !matches!(role.as_str(), "user" | "developer")
        {
            return None;
        }
        Some((key, role))
    }

    pub(crate) fn is_fragment(item: &ResponseItem) -> bool {
        Self::fragment(item).is_some()
    }

    pub(crate) fn is_delivered_input(envelope: &ResponseItemEnvelope) -> bool {
        Self::is_fragment(&envelope.item) || Self::is_tool_context(envelope)
    }

    fn is_tool_context(envelope: &ResponseItemEnvelope) -> bool {
        matches!(
            &envelope.item,
            ResponseItem::FunctionCallOutput { call_id: None, .. }
        ) && envelope
            .metadata
            .as_ref()
            .is_some_and(|metadata| metadata.additional_context_tool_output)
    }

    /// Return indices in descending order so an unchanged snapshot keeps its shared storage.
    /// No role, content, or attribution is reconstructed from client input.
    pub(crate) fn stale_items(
        history: &ContextManager,
        projection: ContextProjection,
    ) -> Vec<usize> {
        let active = history
            .world_state_baseline()
            .map(|_| ActiveInputContext::from_history(history));
        let mut seen = BTreeSet::new();
        let mut stale = Vec::new();
        for (index, envelope) in history.annotated_items().iter().enumerate().rev() {
            if let Some((key, role)) = Self::fragment(&envelope.item) {
                // Older rollouts and history rewrites can lack a baseline. Recover the
                // last surviving classified message per key, including role changes.
                let current = match &active {
                    Some(active) => active.contains(envelope),
                    None => seen.insert(key),
                };
                if !current
                    && (role == "developer" || matches!(projection, ContextProjection::Compaction))
                {
                    stale.push(index);
                }
            } else if matches!(projection, ContextProjection::Compaction)
                && Self::is_tool_context(envelope)
                && active
                    .as_ref()
                    .is_some_and(|active| !active.contains(envelope))
            {
                stale.push(index);
            }
        }
        stale
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use codex_context_fragments::AnnotatedContent;
    use codex_context_fragments::message_from_parts;
    use codex_protocol::ResponseItemId;
    use codex_protocol::models::ContentItemKind;
    use codex_protocol::models::ContentItemMetadata;
    use codex_protocol::models::FunctionCallOutputPayload;
    use pretty_assertions::assert_eq;

    fn message(role: &str, kind: &str, text: &str) -> ResponseItem {
        let mut item = message_from_parts(
            role,
            vec![AnnotatedContent::text(
                text,
                ContentItemKind(kind.into()),
                ContentItemMetadata::harness(),
            )],
        );
        item.set_id(Some(ResponseItemId::with_suffix("msg", text)));
        item
    }

    fn tool(text: &str, context: bool) -> ResponseItemEnvelope {
        let mut envelope = ResponseItemEnvelope::new(ResponseItem::FunctionCallOutput {
            id: Some(ResponseItemId::with_suffix("fco", text)),
            call_id: None,
            name: Some("browser".into()),
            namespace: Some("agent".into()),
            output: FunctionCallOutputPayload::from_text(text.into()),
            internal_chat_message_metadata_passthrough: None,
        });
        envelope
            .metadata
            .get_or_insert_default()
            .additional_context_tool_output = context;
        envelope
    }

    #[test]
    fn projections_preserve_observations_and_unrelated_outputs() {
        let old = message("developer", "additional_content.setting", "old");
        let current = message("developer", "additional_content.setting", "current");
        let observed = message("user", "additional_content.observation", "observed");
        let lookalike = message(
            "user",
            "user.text",
            "<external_setting>copy</external_setting>",
        );
        let browser = tool("live", true);
        let unrelated = tool("unrelated", false);
        let mut history = ContextManager::default();
        history.replace_annotated(vec![
            ResponseItemEnvelope::new(old),
            ResponseItemEnvelope::new(observed.clone()),
            tool("past", true),
            ResponseItemEnvelope::new(current.clone()),
            browser.clone(),
            unrelated.clone(),
            ResponseItemEnvelope::new(lookalike.clone()),
        ]);
        let snapshot = serde_json::json!({"additional_context": {
            "setting": ["hash", current.id()],
            "browser": ["hash", browser.id()],
        }});
        history.set_world_state_baseline(snapshot.as_object().unwrap().into());

        let mut sample = history.clone();
        sample.project_context(ContextProjection::Sample);
        assert_eq!(
            sample.raw_items().cloned().collect::<Vec<_>>(),
            vec![
                observed,
                tool("past", true).item,
                current.clone(),
                browser.item.clone(),
                unrelated.item.clone(),
                lookalike.clone()
            ]
        );
        assert_eq!(history.raw_items().len(), 7);

        history.project_context(ContextProjection::Compaction);
        assert_eq!(
            history.raw_items().cloned().collect::<Vec<_>>(),
            vec![current, browser.item, unrelated.item, lookalike]
        );
    }

    #[test]
    fn explicit_empty_snapshot_withdraws_settings_and_keeps_user_observations() {
        let observed = message("user", "additional_content.note", "past");
        let mut history = ContextManager::default();
        history.replace(vec![
            message("developer", "additional_content.setting", "withdrawn"),
            observed.clone(),
        ]);
        history.set_world_state_baseline(Default::default());
        history.project_context(ContextProjection::Sample);
        assert_eq!(
            history.raw_items().cloned().collect::<Vec<_>>(),
            vec![observed]
        );
        history.project_context(ContextProjection::Compaction);
        assert_eq!(history.raw_items().len(), 0);
    }

    #[test]
    fn rollback_restores_surviving_setting_and_trims_delivered_tool_context() {
        let first = message("user", "user.text", "first");
        let original = message("developer", "additional_content.setting", "original");
        let mut history = ContextManager::default();
        history.replace_annotated(vec![
            ResponseItemEnvelope::new(original.clone()),
            ResponseItemEnvelope::new(first.clone()),
            ResponseItemEnvelope::new(message(
                "developer",
                "additional_content.setting",
                "second-setting",
            )),
            tool("second-tool", true),
            ResponseItemEnvelope::new(message("user", "user.text", "second")),
        ]);
        history.drop_last_n_user_turns(1);
        history.project_context(ContextProjection::Sample);
        assert_eq!(
            history.raw_items().cloned().collect::<Vec<_>>(),
            vec![original, first]
        );
    }
}
