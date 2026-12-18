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
use codex_protocol::models::ContentItemKind;
use codex_protocol::models::ResponseItem;
use codex_protocol::protocol::AdditionalContextEntry;
use codex_protocol::protocol::AdditionalContextKind;

#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct AdditionalContextStore {
    visible: BTreeMap<String, RenderedFragment>,
}

pub(crate) enum ContextProjection {
    Sample,
    Compaction,
}

struct Fragment<'a> {
    key: &'a str,
    role: &'static str,
    content: &'a ContentItem,
    kind: &'a ContentItemKind,
}

impl AdditionalContextStore {
    fn fragment(item: &ResponseItem) -> Option<Fragment<'_>> {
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
        let [content @ ContentItem::InputText { .. }] = content.as_slice() else {
            return None;
        };
        let role = match role.as_str() {
            "user" => "user",
            "developer" => "developer",
            _ => return None,
        };
        Some(Fragment {
            key,
            role,
            content,
            kind,
        })
    }

    /// A compacted window may have dropped entries. A fork may already contain them.
    pub(crate) fn from_history<'a>(items: impl Iterator<Item = &'a ResponseItem>) -> Self {
        let visible = items
            .filter_map(Self::fragment)
            .map(|fragment| {
                let content =
                    AnnotatedContent::new(fragment.content.clone(), fragment.kind.clone());
                let rendered = RenderedFragment::new(fragment.role, content);
                (fragment.key.to_owned(), rendered)
            })
            .collect();
        Self { visible }
    }

    /// Keep the original envelopes and their trust levels. Never manufacture a new
    /// instruction from the client's pending input or from text in a transcript.
    pub(crate) fn filter_snapshot(
        &self,
        items: &mut Arc<Vec<ResponseItemEnvelope>>,
        projection: ContextProjection,
    ) {
        let mut seen = BTreeSet::new();
        let mut stale = Vec::new();
        for (index, envelope) in items.iter().enumerate().rev() {
            let Some(fragment) = Self::fragment(&envelope.item) else {
                continue;
            };
            // User-supplied observations belong to earlier turns until compaction.
            // Application settings have only one effective value on every sample.
            if matches!(projection, ContextProjection::Sample) && fragment.role == "user" {
                continue;
            }
            if !seen.insert(fragment.key)
                || !self.visible.get(fragment.key).is_some_and(|visible| {
                    visible.role() == fragment.role
                        && visible.annotated_content().content() == fragment.content
                })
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
