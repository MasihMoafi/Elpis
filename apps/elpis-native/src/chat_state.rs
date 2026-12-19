use crate::session::{Command, Event, Message};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Chat {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub draft: String,
    #[serde(default)]
    pub messages: Vec<Message>,
    #[serde(default)]
    pub thread: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending: Option<String>,
    #[serde(default)]
    pub busy: bool,
    #[serde(skip)]
    pub progress: Option<String>,
}

impl Chat {
    fn append(&mut self, role: &str, text: String) {
        self.messages.push(Message {
            role: role.into(),
            text,
        });
    }
}

pub struct ChatState {
    pub chats: Vec<Chat>,
    pub selected: usize,
    pub mode: String,
    pub status: String,
    pub connected: bool,
    pub dirty: bool,
    commands: Vec<Command>,
    stopping: HashSet<String>,
    restoring: HashSet<String>,
}

impl ChatState {
    pub fn new(mode: String, mut chats: Vec<Chat>, selected: usize) -> Self {
        let mut dirty = selected >= chats.len();
        for chat in &mut chats {
            if chat.busy {
                chat.busy = false;
                chat.append(
                    "system",
                    "Reply interrupted when the session closed.".into(),
                );
                dirty = true;
            }
            chat.progress = None;
        }
        let mut state = Self {
            selected: selected.min(chats.len().saturating_sub(1)),
            chats,
            mode,
            status: "Connecting…".into(),
            connected: false,
            dirty,
            commands: Vec::new(),
            stopping: HashSet::new(),
            restoring: HashSet::new(),
        };
        if state.chats.is_empty() {
            state.new_chat();
        }
        state.recover_drafts();
        state
    }

    // Never combine an uncertain send with text written during the reply.
    fn recover_drafts(&mut self) {
        let count = self.chats.len();
        for index in 0..count {
            let chat = &mut self.chats[index];
            if chat.busy {
                continue;
            }
            if let Some(text) = chat.pending.take() {
                self.dirty = true;
                if chat.draft.is_empty() {
                    chat.draft = text;
                } else {
                    self.add_chat("Recovered draft", text);
                }
            }
        }
    }

    pub fn new_chat(&mut self) {
        self.selected = self.chats.len();
        self.add_chat("New chat", String::new());
    }

    fn add_chat(&mut self, title: &str, draft: String) {
        let mut number = self.chats.len() + 1;
        let mut id = format!("chat-{number}");
        while self.chats.iter().any(|chat| chat.id == id) {
            number += 1;
            id = format!("chat-{number}");
        }
        self.chats.push(Chat {
            id,
            draft,
            title: title.into(),
            ..Chat::default()
        });
        self.dirty = true;
    }

    pub fn select(&mut self, index: usize) {
        if index < self.chats.len() && index != self.selected {
            self.selected = index;
            self.dirty = true;
        }
    }

    pub fn can_send(&self) -> bool {
        let chat = &self.chats[self.selected];
        self.connected
            && !chat.busy
            && !self.restoring.contains(&chat.id)
            && !chat.draft.trim().is_empty()
    }

    pub fn send(&mut self) {
        if !self.can_send() {
            return;
        }
        let chat = &mut self.chats[self.selected];
        let text = std::mem::take(&mut chat.draft);
        if chat.messages.is_empty() && chat.thread.is_none() {
            chat.title = text
                .trim()
                .lines()
                .next()
                .unwrap_or_default()
                .chars()
                .take(64)
                .collect();
        }
        self.commands.push(Command::Send {
            id: chat.id.clone(),
            text: text.clone(),
        });
        chat.pending = Some(text.clone());
        chat.append("user", text);
        chat.busy = true;
        self.dirty = true;
    }

    pub fn unsent(&mut self, id: &str) {
        let Some(index) = self.chats.iter().position(|chat| chat.id == id) else {
            return;
        };
        let chat = &mut self.chats[index];
        // Roll back the optimistic row only when dispatch has not happened.
        if chat
            .messages
            .last()
            .is_some_and(|last| last.role == "user" && Some(&last.text) == chat.pending.as_ref())
        {
            chat.messages.pop();
            if chat.messages.is_empty() {
                chat.title = "New chat".into();
            }
        }
        self.finish(index);
    }

    pub fn stopping(&self) -> bool {
        self.stopping.contains(&self.chats[self.selected].id)
    }

    pub fn stop(&mut self) {
        let chat = &self.chats[self.selected];
        if let Some(position) = self
            .commands
            .iter()
            .position(|command| matches!(command, Command::Send { id, .. } if *id == chat.id))
        {
            self.commands.remove(position);
            self.unsent(&chat.id.clone());
            return;
        }
        if self.connected && chat.busy && self.stopping.insert(chat.id.clone()) {
            self.commands.push(Command::Stop {
                id: chat.id.clone(),
            });
        }
    }

    pub fn take_commands(&mut self) -> Vec<Command> {
        std::mem::take(&mut self.commands)
    }

    fn finish(&mut self, index: usize) {
        let chat = &mut self.chats[index];
        chat.busy = false;
        chat.progress = None;
        self.stopping.remove(&chat.id);
        self.dirty = true;
        if chat.pending.is_some() {
            self.recover_drafts();
        }
    }

    pub fn event(&mut self, event: Event) {
        let id = match &event {
            Event::Ready => {
                if !self.connected {
                    self.connected = true;
                    self.status = "Connected".into();
                    for chat in &mut self.chats {
                        if let Some(thread) = &chat.thread {
                            self.restoring.insert(chat.id.clone());
                            chat.progress = Some("Restoring chat…".into());
                            self.commands.push(Command::Resume {
                                id: chat.id.clone(),
                                thread: thread.clone(),
                            });
                        }
                    }
                }
                return;
            }
            Event::Disconnect { text } => {
                self.connected = false;
                self.status = text.clone();
                self.commands.clear();
                self.stopping.clear();
                self.restoring.clear();
                for chat in &mut self.chats {
                    chat.progress = None;
                    if chat.busy {
                        chat.busy = false;
                        chat.append("system", text.clone());
                        self.dirty = true;
                    }
                }
                self.recover_drafts();
                return;
            }
            Event::Bound { id, .. }
            | Event::History { id, .. }
            | Event::Delta { id, .. }
            | Event::Progress { id, .. }
            | Event::Done { id, .. }
            | Event::Error { id, .. } => id,
        };
        let Some(index) = self.chats.iter().position(|c| c.id == *id) else {
            return;
        };
        let chat = &mut self.chats[index];
        match event {
            Event::History { messages, .. } if self.restoring.remove(&chat.id) => {
                chat.messages = messages;
                chat.progress = None;
            }
            Event::Error { text, .. } if self.restoring.contains(&chat.id) => {
                chat.progress = Some(format!("Could not restore chat. {text}"));
            }
            Event::Bound { id, thread } if chat.busy && chat.thread.is_none() => {
                chat.thread = Some(thread);
                self.dirty = true;
                if self.stopping.contains(&id) {
                    self.unsent(&id);
                } else if let Some(text) = &chat.pending {
                    self.commands.push(Command::Send {
                        id,
                        text: text.clone(),
                    });
                }
            }
            Event::Delta { text, .. } if chat.busy && !text.is_empty() => {
                self.dirty |= chat.pending.take().is_some() || chat.thread.is_none();
                if !self.stopping.contains(&chat.id) {
                    match chat.messages.last_mut() {
                        Some(last) if last.role == "assistant" => last.text.push_str(&text),
                        _ => chat.append("assistant", text),
                    }
                }
            }
            Event::Progress { text, .. } if chat.busy => chat.progress = Some(text),
            Event::Done { stopped, .. } if chat.busy => {
                if stopped {
                    chat.append("system", "Reply stopped.".into());
                }
                if !stopped || chat.thread.is_some() {
                    chat.pending = None;
                }
                self.finish(index);
            }
            Event::Error { text, .. } if chat.busy => {
                chat.append("system", text);
                self.finish(index);
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session() -> ChatState {
        let mut state = ChatState::new("test".into(), vec![], 0);
        state.event(Event::Ready);
        state.chats[0].draft = "  سلام\nworld ".into();
        state
    }

    #[test]
    fn interleaved_replies_follow_their_chat_and_leave_drafts_alone() {
        let mut state = session();
        state.send();
        assert_eq!(state.chats[0].title, "سلام");
        state.chats[0].draft = "next".into();
        state.send();
        state.new_chat();
        state.chats[1].draft = "second".into();
        state.send();
        let a = state.chats[0].id.clone();
        let b = state.chats[1].id.clone();
        assert_ne!(a, b);
        assert_eq!(
            state.take_commands(),
            vec![
                Command::Send {
                    id: a.clone(),
                    text: "  سلام\nworld ".into()
                },
                Command::Send {
                    id: b.clone(),
                    text: "second".into()
                },
            ]
        );
        for (id, text) in [(&a, "one"), (&b, "two"), (&a, "!")] {
            state.event(Event::Delta {
                id: id.clone(),
                text: text.into(),
            });
        }
        state.event(Event::Error {
            id: a,
            text: "interrupted".into(),
        });
        assert_eq!(state.chats[0].messages[1].text, "one!");
        assert_eq!(state.chats[0].messages[2].role, "system");
        assert!(!state.chats[0].busy);
        assert!(state.chats[1].busy);
        assert_eq!(state.chats[1].messages[1].text, "two");
        state.select(0);
        assert_eq!(state.chats[0].draft, "next");
        assert_eq!(state.chats.len(), 2);
    }

    #[test]
    fn stop_waits_for_confirmation_and_ignores_late_output() {
        let mut state = session();
        let id = state.chats[0].id.clone();
        state.send();
        state.take_commands();
        state.stop();
        state.stop();
        assert!(state.stopping());
        assert_eq!(
            state.take_commands(),
            vec![Command::Stop { id: id.clone() }]
        );
        state.event(Event::Delta {
            id: id.clone(),
            text: "late".into(),
        });
        state.event(Event::Done {
            id: id.clone(),
            stopped: true,
        });
        state.event(Event::Delta {
            id,
            text: "later".into(),
        });
        assert!(!state.stopping());
        assert!(!state.chats[0].busy);
        assert_eq!(state.chats[0].messages.len(), 2);
        assert_eq!(state.chats[0].messages[1].text, "Reply stopped.");
    }

    #[test]
    fn restart_and_disconnect_preserve_both_drafts_without_replaying() {
        let mut state = session();
        state.send();
        state.chats[0].draft = "next".into();
        let saved = serde_json::to_string(&state.chats).unwrap();
        let mut restored = ChatState::new("test".into(), serde_json::from_str(&saved).unwrap(), 0);
        for session in [&mut state, &mut restored] {
            session.event(Event::Disconnect {
                text: "Offline".into(),
            });
            session.send();
            session.event(Event::Ready);
            assert!(session.take_commands().is_empty());
            assert!(!session.chats[0].busy);
            assert_eq!(session.chats[0].draft, "next");
            assert_eq!(session.chats[1].draft, "  سلام\nworld ");
            assert_eq!(session.selected, 0);
        }
    }

    #[test]
    fn first_prompt_can_be_cancelled_before_the_new_thread_is_saved() {
        let mut state = session();
        state.send();
        state.take_commands();
        let id = state.chats[0].id.clone();
        state.event(Event::Bound {
            id,
            thread: "durable".into(),
        });
        state.stop();
        assert!(state.take_commands().is_empty());
        assert_eq!(state.chats[0].draft, "  سلام\nworld ");
        assert!(state.chats[0].messages.is_empty());
        assert!(!state.chats[0].busy);
    }

    #[test]
    fn each_saved_thread_requires_its_own_history_before_sending() {
        let chats = ["chat-1", "chat-3"].map(|id| Chat {
            id: id.into(),
            thread: Some(format!("thread-{id}")),
            draft: "draft".into(),
            ..Chat::default()
        });
        let mut state = ChatState::new("test".into(), chats.into(), 1);
        state.event(Event::Ready);
        state.event(Event::Ready);
        state.send();
        state.stop();
        assert_eq!(
            state.take_commands(),
            ["chat-1", "chat-3"].map(|id| Command::Resume {
                id: id.into(),
                thread: format!("thread-{id}"),
            })
        );
        state.event(Event::Error {
            id: "chat-3".into(),
            text: "gone".into(),
        });
        state.event(Event::History {
            id: "chat-1".into(),
            messages: vec![],
        });
        assert!(!state.can_send());
        assert!(state.chats[1].progress.as_ref().unwrap().contains("gone"));
        state.select(0);
        assert!(state.can_send());
        state.new_chat();
        assert_ne!(state.chats[2].id, "chat-3");
    }
}
