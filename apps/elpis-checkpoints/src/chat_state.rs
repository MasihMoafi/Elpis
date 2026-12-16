use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Message {
    pub role: String,
    pub text: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Chat {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub draft: String,
    #[serde(default)]
    pub messages: Vec<Message>,
    #[serde(default)]
    pub busy: bool,
}

impl Chat {
    fn append(&mut self, role: &str, text: String) {
        self.messages.push(Message { role: role.into(), text });
    }
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum Event {
    Ready,
    Delta { id: String, text: String },
    Done { id: String },
    Error { id: String, text: String },
    Disconnect { text: String },
}

pub struct ChatState {
    pub chats: Vec<Chat>,
    pub selected: usize,
    pub mode: String,
    pub status: String,
    pub connected: bool,
    commands: Vec<Value>,
    stopping: HashSet<String>,
}

impl ChatState {
    pub fn new(mode: String, mut chats: Vec<Chat>) -> Self {
        for chat in &mut chats {
            if chat.busy {
                chat.busy = false;
                chat.append("system", "Reply interrupted when the session closed.".into());
            }
        }
        Self {
            chats,
            selected: 0,
            mode,
            status: "Connecting…".into(),
            connected: false,
            commands: Vec::new(),
            stopping: HashSet::new(),
        }
    }

    pub fn select(&mut self, index: usize) {
        if index < self.chats.len() {
            self.selected = index;
        }
    }

    pub fn send(&mut self) {
        let Some(chat) = self.chats.get_mut(self.selected) else { return };
        if !self.connected || chat.busy || chat.draft.trim().is_empty() {
            return;
        }
        let text = std::mem::take(&mut chat.draft);
        self.commands.push(json!({"op":"send", "id":chat.id, "text":text}));
        chat.append("user", text);
        chat.busy = true;
    }

    pub fn stop(&mut self) {
        let Some(chat) = self.chats.get(self.selected) else { return };
        // Events carry only a chat id. Wait for the terminal event before allowing a new turn.
        if self.connected && chat.busy && self.stopping.insert(chat.id.clone()) {
            self.commands.push(json!({"op":"stop", "id":chat.id}));
        }
    }

    pub fn take_commands(&mut self) -> Vec<Value> {
        std::mem::take(&mut self.commands)
    }

    fn finish(&mut self, id: String, error: Option<String>) {
        if let Some(chat) = self.chats.iter_mut().find(|c| c.busy && c.id == id) {
            chat.busy = false;
            let stopped = self.stopping.remove(&id);
            if let Some(text) = error {
                chat.append("system", text);
            } else if stopped {
                chat.append("system", "Reply stopped.".into());
            }
        }
    }

    pub fn event(&mut self, value: Value) {
        let Ok(event) = serde_json::from_value::<Event>(value) else { return };
        match event {
            Event::Ready => {
                self.connected = true;
                self.status = "Connected".into();
            }
            Event::Disconnect { text } => {
                self.connected = false;
                self.status = text;
                self.commands.clear();
                self.stopping.clear();
                for chat in self.chats.iter_mut().filter(|c| c.busy) {
                    chat.busy = false;
                    chat.append("system", self.status.clone());
                }
            }
            Event::Delta { id, text } => {
                if text.is_empty() || self.stopping.contains(&id) {
                    return;
                }
                if let Some(chat) = self.chats.iter_mut().find(|c| c.busy && c.id == id) {
                    match chat.messages.last_mut() {
                        Some(last) if last.role == "assistant" => last.text.push_str(&text),
                        _ => chat.append("assistant", text),
                    }
                }
            }
            Event::Done { id } => self.finish(id, None),
            Event::Error { id, text } => self.finish(id, Some(text)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session() -> ChatState {
        let chats = serde_json::from_value(json!([
            {"id":"a", "title":"First", "draft":"  hello\n"},
            {"id":"b", "title":"Second", "draft":"سلام"}
        ])).unwrap();
        let mut state = ChatState::new("test".into(), chats);
        state.event(json!({"type":"ready"}));
        state
    }

    #[test]
    fn interleaved_replies_follow_their_chat_and_leave_drafts_alone() {
        let mut state = session();
        state.send();
        state.chats[0].draft = "next".into();
        state.send();
        state.select(1);
        state.send();
        assert_eq!(state.take_commands(), vec![
            json!({"op":"send","id":"a","text":"  hello\n"}),
            json!({"op":"send","id":"b","text":"سلام"}),
        ]);
        state.event(json!({"type":"delta","id":"a","text":"one"}));
        state.event(json!({"type":"delta","id":"b","text":"two"}));
        state.event(json!({"type":"delta","id":"a","text":"!"}));
        state.event(json!({"type":"error","id":"a","text":"interrupted"}));
        assert_eq!(state.chats[0].messages[1].text, "one!");
        assert_eq!(state.chats[0].messages[2].role, "system");
        assert!(!state.chats[0].busy);
        assert!(state.chats[1].busy);
        assert_eq!(state.chats[1].messages[1].text, "two");
        state.select(0);
        assert_eq!(state.chats[0].draft, "next");
    }

    #[test]
    fn stop_is_sent_once_and_late_output_is_ignored() {
        let mut state = session();
        state.send();
        state.take_commands();
        state.stop();
        state.stop();
        assert_eq!(state.take_commands(), vec![json!({"op":"stop","id":"a"})]);
        state.event(json!({"type":"delta","id":"a","text":"late"}));
        state.event(json!({"type":"done","id":"a"}));
        state.event(json!({"type":"delta","id":"a","text":"later"}));
        assert!(!state.chats[0].busy);
        assert_eq!(state.chats[0].messages.len(), 2);
        assert_eq!(state.chats[0].messages[1].role, "system");
    }

    #[test]
    fn disconnect_and_restore_never_replay_a_send() {
        let mut state = session();
        state.send();
        let mut restored = ChatState::new(state.mode.clone(), state.chats.clone());
        for session in [&mut state, &mut restored] {
            session.event(json!({"type":"disconnect","text":"Offline"}));
            session.select(1);
            session.send();
            session.event(json!({"type":"ready"}));
            assert!(session.take_commands().is_empty());
            assert!(!session.chats[0].busy);
            assert_eq!(session.chats[0].messages.len(), 2);
            assert_eq!(session.chats[1].draft, "سلام");
        }
    }
}
