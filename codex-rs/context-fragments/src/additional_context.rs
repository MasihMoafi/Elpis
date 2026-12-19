use codex_protocol::models::ContentItemKind;

const CONTEXT_KIND_PREFIX: &str = "additional_content.";

/// Only classifications assigned by the harness identify additional context.
/// User text that resembles a fragment is still ordinary user text.
pub fn additional_context_key(kind: &ContentItemKind) -> Option<&str> {
    kind.as_str().strip_prefix(CONTEXT_KIND_PREFIX)
}
