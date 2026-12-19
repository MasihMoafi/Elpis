//! Read the visible transcript from a full app-server v2 thread/resume result.
use crate::session::Message;
use serde_json::Value;

const INVALID: &str = "The engine returned incomplete chat history.";

fn text(value: &Value) -> Result<&str, String> {
    value["text"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| INVALID.into())
}

pub fn messages(thread: &Value) -> Result<Vec<Message>, String> {
    let turns = thread["turns"].as_array().ok_or(INVALID)?;
    let mut messages = Vec::new();
    for turn in turns {
        if let Some(view) = turn.get("itemsView")
            && view != "full"
        {
            return Err(INVALID.into());
        }
        for item in turn["items"].as_array().ok_or(INVALID)? {
            let (role, body) = match item["type"].as_str().ok_or(INVALID)? {
                "userMessage" => {
                    let mut parts = Vec::new();
                    for part in item["content"].as_array().ok_or(INVALID)? {
                        if part["type"].as_str().ok_or(INVALID)? == "text" {
                            parts.push(text(part)?);
                        }
                    }
                    if parts.is_empty() {
                        continue;
                    }
                    ("user", parts.join("\n"))
                }
                "agentMessage" => ("assistant", text(item)?.to_owned()),
                _ => continue,
            };
            messages.push(Message {
                role: role.into(),
                text: body,
            });
        }
        let status = match turn["status"].as_str() {
            Some("completed") => continue,
            Some("interrupted") => "Reply stopped.",
            Some("failed") => "Reply failed.",
            Some("inProgress") => return Err("This chat still has a running turn.".into()),
            _ => return Err(INVALID.into()),
        };
        messages.push(Message {
            role: "system".into(),
            text: status.into(),
        });
    }
    if !turns.is_empty() && messages.is_empty() {
        return Err(INVALID.into());
    }
    Ok(messages)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn restores_only_conversation_text_in_order() {
        let thread = json!({"id":"t", "turns":[{
            "id":"one", "status":"completed", "itemsView":"full", "items":[
                {"type":"userMessage", "id":"1", "content":[
                    {"type":"text", "text":"first", "text_elements":[]},
                    {"type":"localImage", "path":"hidden"},
                    {"type":"text", "text":"second"}
                ]},
                {"type":"reasoning", "id":"2", "summary":["hidden"], "content":[]},
                {"type":"functionCallOutput", "id":"3", "name":"tool", "output":"hidden"},
                {"type":"agentMessage", "id":"4", "phase":"final_answer", "text":"answer"}
            ]
        }]});
        let restored = messages(&thread).unwrap();
        assert_eq!(restored.len(), 2);
        assert_eq!(restored[0].role, "user");
        assert_eq!(restored[0].text, "first\nsecond");
        assert_eq!(restored[1].role, "assistant");
        assert_eq!(restored[1].text, "answer");
    }

    #[test]
    fn keeps_partial_reply_and_marks_interruption() {
        let thread = json!({"turns":[{"status":"interrupted", "items":[
            {"type":"agentMessage", "id":"1", "text":"partial"}
        ]}]});
        let restored = messages(&thread).unwrap();
        assert_eq!(restored[0].text, "partial");
        assert_eq!(restored[1].role, "system");
        assert_eq!(restored[1].text, "Reply stopped.");
    }

    #[test]
    fn distinguishes_empty_chat_from_failed_turn() {
        assert!(messages(&json!({"turns":[]})).unwrap().is_empty());
        let thread = json!({"turns":[{
            "id":"one", "status":"failed", "items":[], "error":{"message":"hidden"}
        }]});
        let restored = messages(&thread).unwrap();
        assert_eq!(restored.len(), 1);
        assert_eq!(restored[0].role, "system");
        assert_eq!(restored[0].text, "Reply failed.");
    }

    #[test]
    fn rejects_missing_or_partial_history() {
        assert!(messages(&json!({})).is_err());
        for turn in [
            json!({"status":"completed", "itemsView":"summary", "items":[]}),
            json!({"status":"completed", "items":[{"type":"agentMessage"}]}),
            json!({"status":"completed", "items":[{"type":"userMessage", "content":null}]}),
            json!({"status":"inProgress", "items":[]}),
        ] {
            assert!(messages(&json!({"turns":[turn]})).is_err());
        }
    }
}
