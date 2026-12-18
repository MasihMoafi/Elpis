use std::collections::BTreeMap;

use crate::context::AdditionalContextDeveloperFragment;
use crate::context::AdditionalContextUserFragment;
use crate::context::ContextualUserFragment;
use codex_context_fragments::AnnotatedContent;
use codex_context_fragments::RenderedFragment;
use codex_context_fragments::additional_context_key;
use codex_protocol::models::ContentItem;
use codex_protocol::models::ResponseItem;
use codex_protocol::protocol::AdditionalContextEntry;
use codex_protocol::protocol::AdditionalContextKind;

#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct AdditionalContextStore {
    visible: BTreeMap<String, RenderedFragment>,
}

impl AdditionalContextStore {
    /// Rebuild the comparison baseline from the window that will actually be sent.
    /// A compacted window may have dropped entries. A fork may already contain them.
    pub(crate) fn from_history<'a>(items: impl Iterator<Item = &'a ResponseItem>) -> Self {
        let mut visible = BTreeMap::new();
        for item in items {
            let ResponseItem::Message {
                role,
                content,
                internal_chat_message_metadata_passthrough: Some(metadata),
                ..
            } = item
            else {
                continue;
            };
            let Some([kind]) = metadata.content_item_kinds.as_deref() else {
                continue;
            };
            let Some(key) = additional_context_key(kind) else {
                continue;
            };
            let [ContentItem::InputText { text }] = content.as_slice() else {
                continue;
            };
            let role = match role.as_str() {
                "user" => "user",
                "developer" => "developer",
                _ => continue,
            };
            visible.insert(
                key.to_owned(),
                RenderedFragment::new(
                    role,
                    AnnotatedContent::input_text(text.clone(), kind.clone()),
                ),
            );
        }
        Self { visible }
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
