use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::sync::Arc;

use crate::context::AdditionalContextDeveloperFragment;
use crate::context::AdditionalContextUserFragment;
use crate::context::ContextualUserFragment;
use codex_context_fragments::AnnotatedContent;
use codex_context_fragments::RenderedFragment;
use codex_context_fragments::additional_context_key;
use codex_history::ResponseItemEnvelope;
use codex_protocol::models::ContentItem;
use codex_protocol::models::ResponseItem;
use codex_protocol::protocol::AdditionalContextEntry;
use codex_protocol::protocol::AdditionalContextKind;

#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct AdditionalContextStore {
    visible: BTreeMap<String, RenderedFragment>,
}

impl AdditionalContextStore {
    fn fragment(item: &ResponseItem) -> Option<(&str, RenderedFragment)> {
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
        let [ContentItem::InputText { text }] = content.as_slice() else {
            return None;
        };
        let role = match role.as_str() {
            "user" => "user",
            "developer" => "developer",
            _ => return None,
        };
        let content = AnnotatedContent::input_text(text.clone(), kind.clone());
        Some((key, RenderedFragment::new(role, content)))
    }

    /// A compacted window may have dropped entries. A fork may already contain them.
    pub(crate) fn from_history<'a>(items: impl Iterator<Item = &'a ResponseItem>) -> Self {
        let visible = items
            .filter_map(Self::fragment)
            .map(|(key, fragment)| (key.to_owned(), fragment))
            .collect();
        Self { visible }
    }

    /// Keep the original envelopes and their trust levels. Never manufacture a new
    /// instruction from the client's pending input or from text in a transcript.
    pub(crate) fn filter_snapshot(&self, items: &mut Arc<Vec<ResponseItemEnvelope>>) {
        let mut seen = BTreeSet::new();
        let mut stale = Vec::new();
        for (index, envelope) in items.iter().enumerate().rev() {
            if let Some((key, fragment)) = Self::fragment(&envelope.item)
                && (!seen.insert(key) || self.visible.get(key) != Some(&fragment))
            {
                stale.push(index);
            }
        }
        if !stale.is_empty() {
            let mut index = 0;
            Arc::make_mut(items).retain(|_| {
                let remove = stale.last() == Some(&index);
                if remove {
                    stale.pop();
                }
                index += 1;
                !remove
            });
        }
    }

    pub(crate) fn is_fragment(item: &ResponseItem) -> bool {
        Self::fragment(item).is_some()
    }

    pub(crate) fn merge(
        &mut self,
        values: BTreeMap<String, AdditionalContextEntry>,
    ) -> Vec<ResponseItem> {
        let mut next = BTreeMap::new();
        let mut changes = Vec::new();
        for (key, entry) in values {
            let fragment = match entry.kind {
                AdditionalContextKind::Untrusted => {
                    AdditionalContextUserFragment::new(key.clone(), entry.value).render_fragment()
                }
                AdditionalContextKind::Application => {
                    AdditionalContextDeveloperFragment::new(key.clone(), entry.value)
                        .render_fragment()
                }
            };
            if self.visible.get(&key) != Some(&fragment) {
                changes.push(fragment.clone().into());
            }
            next.insert(key, fragment);
        }
        self.visible = next;
        changes
    }
}
