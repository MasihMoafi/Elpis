//! Anthropic Messages.
//!
//! Adapted from v0.3.0's `anthropic_request` and `stream_anthropic_events`
//! (`core/src/chat_completions.rs`). A text block closes before a tool call is emitted, so each
//! Responses item completes in order.

use std::collections::HashMap;

use serde_json::Value;
use serde_json::json;
use sha2::Digest;
use sha2::Sha256;

use crate::GatewayError;
use crate::conversation::ANTHROPIC_THINKING_PREFIX;
use crate::conversation::Conversation;
use crate::conversation::IMAGE_OMITTED;
use crate::conversation::Part;
use crate::conversation::Turn;
use crate::emitter::Emitter;
use crate::emitter::StreamError;
use crate::emitter::Usage;

/// The canonical request has no provider-neutral output limit, so Anthropic's required
/// `max_tokens` is fixed, as in v0.3.0.
const ANTHROPIC_MAX_TOKENS: u64 = 8192;

/// Larger outputs for the deeper `output_config.effort` levels: thinking counts toward
/// `max_tokens`, so the default limit would cut an `xhigh` or `max` turn off mid-thought.
fn adaptive_max_tokens(effort: &str) -> u64 {
    match effort {
        "xhigh" => 32_000,
        "max" => 64_000,
        _ => ANTHROPIC_MAX_TOKENS,
    }
}

/// The thinking a request asks for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Thinking {
    /// Claude 4.6 and later decide how long to think; `output_config.effort` guides them.
    Adaptive(&'static str),
    /// Claude 4.5 thinks within a fixed token budget.
    Budget(u64),
}

/// The family and version of a Claude model id such as `claude-opus-5-5`, `claude-sonnet-4-6`
/// or `claude-haiku-4-5-20251001`. A date suffix is not a minor version.
fn claude_version(model: &str) -> Option<(u32, u32)> {
    let mut parts = model.strip_prefix("claude-")?.split('-');
    if !matches!(parts.next()?, "opus" | "sonnet" | "haiku" | "fable") {
        return None;
    }
    let major = parts.next()?.parse().ok()?;
    let minor = parts
        .next()
        .filter(|part| part.len() <= 2)
        .and_then(|part| part.parse().ok())
        .unwrap_or(0);
    Some((major, minor))
}

/// The thinking levels a Claude model accepts, lowest first (Anthropic's model table, 1 Nov
/// 2026): `output_config.effort` takes `low` to `max` from 4.7 on (Opus 4.7/4.8/5/5.5, Sonnet
/// 5/5.5, Haiku 5.5, Fable 5/5.1); 4.6 has no `xhigh`; 4.5 thinks within a token budget, offered
/// as three levels. Older models do not think.
pub(crate) fn thinking_levels(model: &str) -> &'static [&'static str] {
    match claude_version(model) {
        Some(version) if version >= (4, 7) => &["low", "medium", "high", "xhigh", "max"],
        Some((4, 6)) => &["low", "medium", "high", "max"],
        Some((4, 5)) => &["low", "medium", "high"],
        _ => &[],
    }
}

/// Every effort level, lowest first.
const EFFORT_ORDER: [&str; 5] = ["low", "medium", "high", "xhigh", "max"];

fn effort_rank(level: &str) -> Option<usize> {
    EFFORT_ORDER.iter().position(|known| *known == level)
}

fn thinking_for(model: &str, effort: Option<&str>) -> Option<Thinking> {
    let version = claude_version(model)?;
    let requested = match effort? {
        "minimal" => "low",
        other => other,
    };
    // A level the model accepts goes straight through; one it lacks (`xhigh` on 4.6) becomes
    // the deepest level below it, so a request never carries a value the API rejects.
    let rank = effort_rank(requested)?;
    let level = *thinking_levels(model)
        .iter()
        .rev()
        .find(|level| effort_rank(level).is_some_and(|level| level <= rank))?;
    Some(if version >= (4, 6) {
        Thinking::Adaptive(level)
    } else {
        Thinking::Budget(match level {
            "low" => 1024,
            "medium" => 4096,
            _ => 12288,
        })
    })
}

pub(crate) fn request(
    conversation: &Conversation,
    thread_id: Option<&str>,
) -> Result<Value, GatewayError> {
    let thinking = thinking_for(
        &conversation.model,
        conversation.reasoning_effort.as_deref(),
    );
    let mut system = vec![conversation.instructions.clone()];
    let mut messages = Vec::<Value>::new();
    let mut current_role: Option<&str> = None;
    let mut current_content = Vec::<Value>::new();
    // System text since the last message: if the conversation would end on an assistant
    // message, it becomes the closing user message instead.
    let mut trailing_system = 0usize;

    let flush = |messages: &mut Vec<Value>, role: &mut Option<&str>, content: &mut Vec<Value>| {
        if let Some(role) = role.take()
            && !content.is_empty()
        {
            messages.push(json!({"role": role, "content": std::mem::take(content)}));
        }
    };

    for turn in &conversation.turns {
        let (role, block) = match turn {
            Turn::System(text) => {
                system.push(text.clone());
                trailing_system += 1;
                continue;
            }
            Turn::User(text) => ("user", json!({"type": "text", "text": text})),
            Turn::UserParts(parts) => {
                // A user turn is a list of blocks, so the parts join the turn directly.
                trailing_system = 0;
                if current_role != Some("user") {
                    flush(&mut messages, &mut current_role, &mut current_content);
                    current_role = Some("user");
                }
                current_content.extend(parts.iter().map(content_block));
                continue;
            }
            Turn::Assistant(text) => ("assistant", json!({"type": "text", "text": text})),
            Turn::Thinking(block) => {
                if thinking.is_none() {
                    continue;
                }
                ("assistant", block.clone())
            }
            Turn::ToolCall {
                call_id,
                name,
                arguments,
            } => (
                "assistant",
                json!({
                    "type": "tool_use",
                    "id": call_id,
                    "name": name,
                    "input": parse_object(arguments, "Anthropic tool input")?,
                }),
            ),
            Turn::ToolResult { call_id, output } => (
                "user",
                json!({
                    "type": "tool_result",
                    "tool_use_id": call_id,
                    "content": output,
                }),
            ),
            Turn::ToolResultParts { call_id, parts } => (
                "user",
                json!({
                    "type": "tool_result",
                    "tool_use_id": call_id,
                    "content": parts.iter().map(content_block).collect::<Vec<_>>(),
                }),
            ),
        };
        trailing_system = 0;
        if current_role != Some(role) {
            flush(&mut messages, &mut current_role, &mut current_content);
            current_role = Some(role);
        }
        current_content.push(block);
    }
    flush(&mut messages, &mut current_role, &mut current_content);
    // Current Claude models refuse assistant prefill: a request must end with a user message.
    if messages
        .last()
        .is_some_and(|message| message["role"] == "assistant")
    {
        let closing = system.split_off(system.len() - trailing_system);
        let text = if closing.iter().all(|text| text.trim().is_empty()) {
            "Continue.".to_string()
        } else {
            closing.join("\n\n")
        };
        messages.push(json!({"role": "user", "content": [{"type": "text", "text": text}]}));
    }

    let system: Vec<Value> = system
        .into_iter()
        .filter(|text| !text.trim().is_empty())
        .map(|text| json!({"type": "text", "text": text}))
        .collect();
    let mut body = json!({
        "model": conversation.model,
        "max_tokens": ANTHROPIC_MAX_TOKENS,
        "stream": true,
        "messages": messages,
        "cache_control": {"type": "ephemeral"},
    });
    match thinking {
        Some(Thinking::Adaptive(effort)) => {
            body["thinking"] = json!({"type": "adaptive"});
            body["output_config"] = json!({"effort": effort});
            body["max_tokens"] = json!(adaptive_max_tokens(effort));
        }
        Some(Thinking::Budget(budget)) => {
            body["thinking"] = json!({"type": "enabled", "budget_tokens": budget});
            body["max_tokens"] = json!(ANTHROPIC_MAX_TOKENS + budget);
        }
        None => {}
    }
    if !system.is_empty() {
        body["system"] = Value::Array(system);
    }
    if !conversation.tools.is_empty() {
        body["tools"] = Value::Array(
            conversation
                .tools
                .iter()
                .map(|tool| {
                    let (description, input_schema) =
                        anthropic_input_schema(&tool.description, &tool.parameters);
                    json!({
                        "name": tool.name,
                        "description": description,
                        "input_schema": input_schema,
                    })
                })
                .collect(),
        );
    }
    keep_only_bound_thinking(&mut body, thread_id);
    Ok(body)
}

/// The field, in the gateway's own reasoning state only, that records what a signed thinking
/// block is bound to. It never reaches Anthropic.
const BINDING_FIELD: &str = "elpis_binding";

/// What a signed thinking block in the assistant turn after `messages_before` messages is bound
/// to: the thread, model, system, tools and those messages exactly as sent. Anthropic rejects a block
/// replayed under any other prefix ("bound to a different conversation", 1 Nov).
pub(crate) fn thinking_binding(body: &Value, messages_before: usize, thread_id: &str) -> String {
    let messages = body["messages"]
        .as_array()
        .map(|messages| &messages[..messages_before.min(messages.len())])
        .unwrap_or_default();
    let prefix = json!({
        "thread_id": thread_id,
        "model": body["model"],
        "system": body["system"],
        "tools": body["tools"],
        "messages": messages,
    });
    format!("{:x}", Sha256::digest(prefix.to_string().as_bytes()))
}

/// Replays a thinking block only into the conversation it was produced in: a fork, a child
/// agent's history shown to another agent, or a changed system or tool list drops it. An
/// assistant message left empty is removed, and same-role neighbours are joined.
fn keep_only_bound_thinking(body: &mut Value, thread_id: Option<&str>) {
    let count = body["messages"].as_array().map_or(0, Vec::len);
    for index in 0..count {
        if body["messages"][index]["role"] != "assistant" {
            continue;
        }
        let binding = thread_id.map(|id| thinking_binding(body, index, id));
        if let Some(content) = body["messages"][index]["content"].as_array_mut() {
            content.retain_mut(|block| {
                if !matches!(
                    block["type"].as_str(),
                    Some("thinking" | "redacted_thinking")
                ) {
                    return true;
                }
                let bound = block
                    .as_object_mut()
                    .and_then(|block| block.remove(BINDING_FIELD));
                binding.is_some() && bound.as_ref().and_then(Value::as_str) == binding.as_deref()
            });
        }
    }
    let Some(messages) = body["messages"].as_array_mut() else {
        return;
    };
    let mut joined: Vec<Value> = Vec::with_capacity(messages.len());
    for message in messages.drain(..) {
        if message["content"].as_array().is_some_and(Vec::is_empty) {
            continue;
        }
        match joined.last_mut() {
            Some(last) if last["role"] == message["role"] => {
                if let (Some(into), Some(from)) = (
                    last["content"].as_array_mut(),
                    message["content"].as_array(),
                ) {
                    into.extend(from.iter().cloned());
                }
            }
            _ => joined.push(message),
        }
    }
    *messages = joined;
}

/// One content block for a message part. An image becomes an image block: a base64 data URL
/// carries its bytes, an http(s) URL is fetched by Anthropic. Any other image reference cannot
/// be sent, so it stays the omitted note.
fn content_block(part: &Part) -> Value {
    match part {
        Part::Text(text) => json!({"type": "text", "text": text}),
        Part::Image(url) => match image_source(url) {
            Some(source) => json!({"type": "image", "source": source}),
            None => json!({"type": "text", "text": IMAGE_OMITTED}),
        },
    }
}

fn image_source(url: &str) -> Option<Value> {
    if url.starts_with("http://") || url.starts_with("https://") {
        return Some(json!({"type": "url", "url": url}));
    }
    let (header, data) = url.strip_prefix("data:")?.split_once(',')?;
    let media_type = header.strip_suffix(";base64")?;
    if media_type.is_empty() || data.is_empty() {
        return None;
    }
    Some(json!({"type": "base64", "media_type": media_type, "data": data}))
}

/// Anthropic refuses `anyOf`, `oneOf` and `allOf` at the top of an input schema, where MCP
/// servers put rules such as "give `doc_path` or `workspace_id`". Each branch's properties join
/// the object's, `allOf` branches add their required fields, and the rule itself moves into the
/// description so the model still sees it.
fn anthropic_input_schema(description: &str, parameters: &Value) -> (String, Value) {
    let mut description = description.to_string();
    let mut schema = parameters.clone();
    let Some(object) = schema.as_object_mut() else {
        return (description, schema);
    };
    for (keyword, rule) in [
        ("allOf", "all"),
        ("anyOf", "at least one"),
        ("oneOf", "exactly one"),
    ] {
        let Some(branches) = object.remove(keyword) else {
            continue;
        };
        for branch in branches.as_array().into_iter().flatten() {
            if let Some(properties) = branch.get("properties").and_then(Value::as_object)
                && let Some(merged) = object
                    .entry("properties")
                    .or_insert_with(|| json!({}))
                    .as_object_mut()
            {
                for (name, property) in properties {
                    merged
                        .entry(name.clone())
                        .or_insert_with(|| property.clone());
                }
            }
            if keyword == "allOf"
                && let Some(required) = branch.get("required").and_then(Value::as_array)
            {
                let merged = object.entry("required").or_insert_with(|| json!([]));
                if let Some(merged) = merged.as_array_mut() {
                    for field in required {
                        if !merged.contains(field) {
                            merged.push(field.clone());
                        }
                    }
                }
            }
        }
        description.push_str(&format!(
            "\n\nThe input must also match {rule} of these JSON schemas: {branches}"
        ));
    }
    object.insert("type".to_string(), json!("object"));
    (description, schema)
}

pub(crate) fn parse_object(text: &str, label: &str) -> Result<Value, GatewayError> {
    let value: Value = serde_json::from_str(text).map_err(|error| {
        GatewayError::bad_request(format!("{label} is not valid JSON: {error}"))
    })?;
    if value.is_object() {
        Ok(value)
    } else {
        Err(GatewayError::bad_request(format!(
            "{label} must be a JSON object"
        )))
    }
}

#[derive(Debug, Default)]
struct ToolAccumulator {
    name: String,
    call_id: String,
    arguments: String,
}

#[derive(Debug, Default)]
pub(crate) struct AnthropicStream {
    usage: Usage,
    stop_reason: Option<String>,
    tools: HashMap<u64, ToolAccumulator>,
    thinking: HashMap<u64, Value>,
    called_tool: bool,
    /// `thinking_binding` of the request this stream answers; stored with each thinking block.
    binding: Option<String>,
}

impl AnthropicStream {
    pub(crate) fn bind_thinking(&mut self, binding: String) {
        self.binding = Some(binding);
    }

    pub(crate) fn on_event(
        &mut self,
        event: &str,
        data: &str,
        out: &mut Emitter,
    ) -> Result<(), StreamError> {
        let data = data.trim();
        if data.is_empty() {
            return Ok(());
        }
        let value: Value = serde_json::from_str(data).map_err(|error| {
            StreamError::new(format!("invalid Anthropic stream payload: {error}"))
        })?;
        let kind = value.get("type").and_then(Value::as_str).unwrap_or(event);
        let index = value.get("index").and_then(Value::as_u64).unwrap_or(0);
        match kind {
            "message_start" => {
                let number = |key: &str| {
                    value
                        .pointer(&format!("/message/usage/{key}"))
                        .and_then(Value::as_i64)
                        .unwrap_or(0)
                };
                self.usage.input_tokens = number("input_tokens")
                    + number("cache_creation_input_tokens")
                    + number("cache_read_input_tokens");
                self.usage.cached_input_tokens = number("cache_read_input_tokens");
                self.usage.cache_write_tokens = number("cache_creation_input_tokens");
                self.usage.output_tokens = number("output_tokens");
            }
            "content_block_start" => {
                match value.pointer("/content_block/type").and_then(Value::as_str) {
                    Some("text") => {
                        out.text(
                            value
                                .pointer("/content_block/text")
                                .and_then(Value::as_str)
                                .unwrap_or_default(),
                        );
                    }
                    Some("tool_use") => {
                        out.close_message();
                        let arguments = value
                            .pointer("/content_block/input")
                            .filter(|input| {
                                input.as_object().is_some_and(|input| !input.is_empty())
                            })
                            .map(Value::to_string)
                            .unwrap_or_default();
                        self.tools.insert(
                            index,
                            ToolAccumulator {
                                name: text_at(&value, "/content_block/name"),
                                call_id: text_at(&value, "/content_block/id"),
                                arguments,
                            },
                        );
                    }
                    Some("thinking") => {
                        self.thinking.insert(
                            index,
                            json!({
                                "type": "thinking",
                                "thinking": text_at(&value, "/content_block/thinking"),
                                "signature": "",
                            }),
                        );
                    }
                    Some("redacted_thinking") => {
                        self.thinking.insert(
                            index,
                            json!({
                                "type": "redacted_thinking",
                                "data": text_at(&value, "/content_block/data"),
                            }),
                        );
                    }
                    _ => {}
                }
            }
            "content_block_delta" => match value.pointer("/delta/type").and_then(Value::as_str) {
                Some("text_delta") => {
                    out.text(
                        value
                            .pointer("/delta/text")
                            .and_then(Value::as_str)
                            .unwrap_or_default(),
                    );
                }
                Some("input_json_delta") => {
                    if let Some(tool) = self.tools.get_mut(&index) {
                        tool.arguments.push_str(
                            value
                                .pointer("/delta/partial_json")
                                .and_then(Value::as_str)
                                .unwrap_or_default(),
                        );
                    }
                }
                Some(delta @ ("thinking_delta" | "signature_delta")) => {
                    if let Some(block) = self.thinking.get_mut(&index) {
                        let (field, pointer) = if delta == "thinking_delta" {
                            ("thinking", "/delta/thinking")
                        } else {
                            ("signature", "/delta/signature")
                        };
                        let joined = format!(
                            "{}{}",
                            text_at(block, &format!("/{field}")),
                            text_at(&value, pointer)
                        );
                        block[field] = json!(joined);
                    }
                }
                _ => {}
            },
            "content_block_stop" => {
                if let Some(mut block) = self.thinking.remove(&index) {
                    if let Some(binding) = &self.binding {
                        block[BINDING_FIELD] = json!(binding);
                    }
                    out.reasoning_state(format!("{ANTHROPIC_THINKING_PREFIX}{block}"));
                }
                if let Some(tool) = self.tools.remove(&index) {
                    let arguments = if tool.arguments.trim().is_empty() {
                        "{}".to_string()
                    } else {
                        tool.arguments
                    };
                    if tool.name.is_empty()
                        || tool.call_id.is_empty()
                        || !serde_json::from_str::<Value>(&arguments).is_ok_and(|v| v.is_object())
                    {
                        return Err(StreamError::new(
                            "Anthropic returned an incomplete tool call",
                        ));
                    }
                    out.tool_call(&tool.name, &tool.call_id, &arguments)?;
                    self.called_tool = true;
                }
            }
            "message_delta" => {
                if let Some(reason) = value.pointer("/delta/stop_reason").and_then(Value::as_str) {
                    self.stop_reason = Some(reason.to_string());
                }
                if let Some(output_tokens) = value
                    .pointer("/usage/output_tokens")
                    .and_then(Value::as_i64)
                {
                    self.usage.output_tokens = output_tokens;
                }
            }
            "message_stop" => {
                if !self.tools.is_empty() {
                    return Err(StreamError::new(
                        "the Anthropic stream stopped inside a tool call",
                    ));
                }
                let end_turn = if self.called_tool {
                    Some(false)
                } else {
                    anthropic_end_turn(self.stop_reason.as_deref())
                };
                out.completed(Some(&self.usage), end_turn);
            }
            "error" => {
                let error_type = value
                    .pointer("/error/type")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                let message = value
                    .pointer("/error/message")
                    .and_then(Value::as_str)
                    .unwrap_or("Anthropic stream error")
                    .to_string();
                return Err(if error_type == "overloaded_error" {
                    StreamError::with_code("server_is_overloaded", message)
                } else {
                    StreamError::new(message)
                });
            }
            _ => {}
        }
        Ok(())
    }
}

fn text_at(value: &Value, pointer: &str) -> String {
    value
        .pointer(pointer)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}

fn anthropic_end_turn(reason: Option<&str>) -> Option<bool> {
    match reason {
        Some("end_turn" | "stop_sequence") => Some(true),
        Some("tool_use" | "max_tokens" | "pause_turn" | "refusal") => Some(false),
        Some(_) | None => None,
    }
}

#[cfg(test)]
#[path = "anthropic_tests.rs"]
mod tests;
