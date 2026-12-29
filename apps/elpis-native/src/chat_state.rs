use crate::session::{Command, Event, Message, Mode};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum HistoryState {
    #[default]
    Unopened,
    Loading,
    Loaded,
    Failed,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Pair {
    pub parent: String,
    pub peer: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Chat {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pair: Option<Pair>,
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
    #[serde(skip)]
    pub history: HistoryState,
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
    pub mode: Mode,
    pub status: String,
    pub connected: bool,
    pub dirty: bool,
    pub permission: Option<crate::session::PeerPermission>,
    commands: Vec<Command>,
    stopping: HashSet<String>,
}

impl ChatState {
    pub fn new(mode: Mode, mut chats: Vec<Chat>, selected: usize) -> Self {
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
            permission: None,
            stopping: HashSet::new(),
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

    // Pairing only creates two fresh chats. Existing chats are never enrolled.
    pub fn new_pair(&mut self) {
        if self.mode != Mode::Fx {
            return;
        }
        if self.chats.iter().filter(|chat| chat.pair.is_some()).count() >= 2 * crate::mail::PAIRS {
            self.status = "Pair limit reached.".into();
            return;
        }
        let parent = self.chats[self.selected].id.clone();
        let left = self.chats.len();
        self.add_chat("First agent", String::new());
        self.add_chat("Second agent", String::new());
        for (index, other) in [(left, left + 1), (left + 1, left)] {
            let peer = self.chats[other].id.clone();
            self.chats[index].pair = Some(Pair {
                parent: parent.clone(),
                peer,
            });
        }
        self.selected = left;
    }

    pub fn peer(&self, command: &Command) -> Option<String> {
        let (Command::Send { id, .. } | Command::Resume { id, .. }) = command else {
            return None;
        };
        self.chats
            .iter()
            .find(|chat| &chat.id == id)?
            .pair
            .as_ref()
            .map(|pair| pair.peer.clone())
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
        if index < self.chats.len() {
            self.dirty |= self.selected != index;
            self.selected = index;
            self.restore_selected();
        }
    }

    // Opening a workspace must not enqueue every old transcript. A chat becomes
    // writable only when the server confirms the saved thread and permissions.
    fn restore_selected(&mut self) {
        let chat = &mut self.chats[self.selected];
        if self.connected
            && let Some(thread) = &chat.thread
            && matches!(chat.history, HistoryState::Unopened | HistoryState::Failed)
        {
            chat.history = HistoryState::Loading;
            chat.progress = Some("Restoring chat…".into());
            self.commands.push(Command::Resume {
                id: chat.id.clone(),
                thread: thread.clone(),
            });
        }
    }

    pub fn can_send(&self) -> bool {
        let chat = &self.chats[self.selected];
        self.connected
            && !chat.busy
            && (chat.thread.is_none() || chat.history == HistoryState::Loaded)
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
                // FX only persists a session on its first prompt. A cancelled
                // binding must not trap this draft on a missing session.
                if self.mode == Mode::Fx && chat.thread.take().is_some() {
                    chat.history = HistoryState::Unopened;
                    self.commands.push(Command::Stop { id: id.to_owned() });
                }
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

    // Keep unsaved sends here so Stop can still cancel them before dispatch.
    // Stop and history requests have no dependency on a draft write.
    pub fn deliverable(&mut self, saving: bool) -> Vec<Command> {
        if !saving {
            return self.take_commands();
        }
        let (waiting, ready) = self
            .take_commands()
            .into_iter()
            .partition(|cmd| matches!(cmd, Command::Send { .. }));
        self.commands = waiting;
        ready
    }

    pub fn take_commands(&mut self) -> Vec<Command> {
        std::mem::take(&mut self.commands)
    }

    fn finish(&mut self, index: usize) {
        let chat = &mut self.chats[index];
        if self.permission.as_ref().is_some_and(|p| p.from == chat.id) {
            self.permission = None;
        }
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
                    self.restore_selected();
                }
                return;
            }
            Event::PeerPermission(request) => {
                self.permission = Some(request.clone());
                return;
            }
            Event::Disconnect { text } => {
                self.permission = None;
                self.connected = false;
                self.status = text.clone();
                self.commands.clear();
                self.stopping.clear();
                for chat in &mut self.chats {
                    chat.history = HistoryState::Unopened;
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
            | Event::ReplaceReply { id, .. }
            | Event::Progress { id, .. }
            | Event::StopRejected { id }
            | Event::Done { id, .. }
            | Event::Error { id, .. } => id,
        };
        let Some(index) = self.chats.iter().position(|c| c.id == *id) else {
            return;
        };
        let chat = &mut self.chats[index];
        match event {
            Event::History { messages, .. } if chat.history == HistoryState::Loading => {
                chat.history = HistoryState::Loaded;
                chat.messages = messages;
                chat.progress = None;
            }
            Event::Error { text, .. } if chat.history == HistoryState::Loading => {
                chat.history = HistoryState::Failed;
                chat.progress = Some(format!("Could not restore chat. {text}"));
            }
            Event::Bound { id, thread } if chat.busy && chat.thread.is_none() => {
                chat.thread = Some(thread);
                chat.history = HistoryState::Loaded;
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
                // Output already queued before Stop can be the last part of a completed reply.
                match chat.messages.last_mut() {
                    Some(last) if last.role == "assistant" => last.text.push_str(&text),
                    _ => chat.append("assistant", text),
                }
            }
            Event::ReplaceReply { text, .. } if chat.busy => {
                chat.pending = None;
                self.dirty = true;
                match chat.messages.last_mut() {
                    Some(last) if last.role == "assistant" => {
                        if text.is_empty() {
                            chat.messages.pop();
                        } else {
                            last.text = text;
                        }
                    }
                    _ if !text.is_empty() => chat.append("assistant", text),
                    _ => {}
                }
            }
            Event::StopRejected { .. } if chat.busy && self.stopping.remove(&chat.id) => {
                chat.progress = Some("Could not stop the reply. You can try again.".into());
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
        let mut state = ChatState::new(Mode::Server, vec![], 0);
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
    fn stop_waits_for_confirmation_and_ignores_output_after_done() {
        let mut state = session();
        let id = state.chats[0].id.clone();
        state.chats[0].append("user", "earlier prompt".into());
        state.chats[0].append("assistant", "earlier reply".into());
        let history = state.chats[0].messages.clone();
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
            text: "already streamed".into(),
        });
        state.event(Event::Done {
            id: id.clone(),
            stopped: true,
        });
        state.event(Event::Delta {
            id: id.clone(),
            text: "later".into(),
        });
        state.event(Event::ReplaceReply {
            id,
            text: "late replacement".into(),
        });
        assert!(!state.stopping());
        assert!(!state.chats[0].busy);
        let messages = &state.chats[0].messages;
        assert_eq!(&messages[..2], history.as_slice());
        assert_eq!(messages.len(), 5);
        assert_eq!(messages[3].text, "already streamed");
        assert_eq!(messages[4].text, "Reply stopped.");
    }

    #[test]
    fn completed_reply_replaces_partial_text_even_when_stop_is_pending() {
        let mut state = session();
        let id = state.chats[0].id.clone();
        state.send();
        state.take_commands();
        state.event(Event::Delta {
            id: id.clone(),
            text: "incomplete".into(),
        });
        state.chats[0].draft = "next".into();
        state.stop();
        state.take_commands();
        state.new_chat();
        state.dirty = false;
        state.event(Event::ReplaceReply {
            id: id.clone(),
            text: "corrected\nanswer".into(),
        });
        assert!(state.dirty);
        state.event(Event::Done { id, stopped: false });
        assert!(state.chats[1].messages.is_empty());
        state.select(0);
        assert!(!state.stopping());
        assert!(state.can_send());
        assert_eq!(state.chats[0].draft, "next");
        assert_eq!(state.chats[0].messages.len(), 2);
        assert_eq!(state.chats[0].messages[1].text, "corrected\nanswer");
    }

    #[test]
    fn snapshots_can_add_and_retract_only_the_current_reply() {
        let mut state = session();
        let id = state.chats[0].id.clone();
        state.send();
        state.take_commands();
        for text in ["", "final", "final", "", ""] {
            state.event(Event::ReplaceReply {
                id: id.clone(),
                text: text.into(),
            });
            let chat = &state.chats[0];
            assert!(chat.pending.is_none());
            assert_eq!(chat.messages.len(), if text.is_empty() { 1 } else { 2 });
            assert_eq!(chat.messages[0].role, "user");
            if !text.is_empty() {
                assert_eq!(chat.messages[1].role, "assistant");
                assert_eq!(chat.messages[1].text, text);
            }
        }
    }

    #[test]
    fn rejected_stop_allows_an_explicit_retry_without_replaying_the_prompt() {
        let mut state = session();
        let id = state.chats[0].id.clone();
        state.send();
        state.take_commands();
        state.stop();
        state.take_commands();
        state.chats[0].draft = "next".into();
        state.event(Event::StopRejected { id: id.clone() });
        assert!(!state.stopping());
        assert!(state.chats[0].busy);
        let progress = state.chats[0].progress.as_deref().unwrap();
        assert!(progress.contains("try again"));
        assert_eq!(state.chats[0].draft, "next");
        assert_eq!(state.chats[0].pending.as_deref(), Some("  سلام\nworld "));
        state.send();
        assert!(state.take_commands().is_empty());
        state.stop();
        assert_eq!(state.take_commands(), [Command::Stop { id }]);
    }

    #[test]
    fn refused_dispatch_recovers_both_drafts_without_starting_twice() {
        let mut state = session();
        let id = state.chats[0].id.clone();
        state.send();
        state.take_commands();
        state.chats[0].draft = "next".into();
        for _ in 0..2 {
            state.event(Event::Bound {
                id: id.clone(),
                thread: "durable".into(),
            });
            state.send();
        }
        assert_eq!(
            state.take_commands(),
            [Command::Send {
                id: id.clone(),
                text: "  سلام\nworld ".into()
            }]
        );
        state.unsent(&id);
        assert!(state.can_send());
        assert!(state.chats[0].messages.is_empty());
        assert_eq!(state.chats[0].draft, "next");
        assert_eq!(state.chats[1].draft, "  سلام\nworld ");
        assert!(state.take_commands().is_empty());
    }

    #[test]
    fn restart_and_disconnect_preserve_both_drafts_without_replaying() {
        let mut state = session();
        state.send();
        state.chats[0].draft = "next".into();
        let saved = serde_json::to_string(&state.chats).unwrap();
        let mut restored = ChatState::new(Mode::Server, serde_json::from_str(&saved).unwrap(), 0);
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
    fn a_send_waits_for_storage_but_cancellation_does_not() {
        let mut state = session();
        state.send();
        assert!(state.deliverable(true).is_empty());
        state.stop();
        assert!(state.deliverable(false).is_empty());
        assert_eq!(state.chats[0].draft, "  سلام\nworld ");
        state.send();
        let id = state.chats[0].id.clone();
        assert!(matches!(
            state.deliverable(false).as_slice(),
            [Command::Send { .. }]
        ));
        state.stop();
        assert_eq!(state.deliverable(true), [Command::Stop { id }]);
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
    fn cancelling_an_unprompted_fx_chat_recovers_a_sendable_draft() {
        let mut state = session();
        state.mode = Mode::Fx;
        let id = state.chats[0].id.clone();
        state.send();
        state.take_commands();
        state.event(Event::Bound {
            id: id.clone(),
            thread: "temporary".into(),
        });
        state.stop();
        assert_eq!(state.take_commands(), [Command::Stop { id }]);
        assert!(state.chats[0].thread.is_none());
        assert!(state.can_send());
    }

    #[test]
    fn large_workspace_opens_only_the_selected_chat_and_reuses_loaded_history() {
        let chats = (0..1000)
            .map(|index| Chat {
                id: format!("local-{index}"),
                thread: Some(format!("thread-{index}")),
                ..Chat::default()
            })
            .collect();
        let mut state = ChatState::new(Mode::Server, chats, 999);
        state.event(Event::Ready);
        assert_eq!(
            state.take_commands(),
            [Command::Resume {
                id: "local-999".into(),
                thread: "thread-999".into(),
            }]
        );
        state.select(0);
        state.select(999);
        assert_eq!(state.take_commands().len(), 1);
        for id in ["local-999", "local-0"] {
            state.event(Event::History {
                id: id.into(),
                messages: vec![],
            });
        }
        state.select(0);
        state.select(999);
        assert!(state.take_commands().is_empty());
    }

    #[test]
    fn each_saved_thread_requires_its_own_history_before_sending() {
        let chats = ["chat-1", "chat-3"].map(|id| Chat {
            id: id.into(),
            thread: Some(format!("thread-{id}")),
            draft: "draft".into(),
            ..Chat::default()
        });
        let mut state = ChatState::new(Mode::Server, chats.into(), 1);
        state.chats[1].draft = "typed while connecting".into();
        state.send();
        assert!(state.take_commands().is_empty());
        state.event(Event::Ready);
        state.event(Event::Ready);
        state.chats[0].draft = "typed while restoring".into();
        state.send();
        state.stop();
        assert_eq!(
            state.take_commands(),
            ["chat-3"].map(|id| Command::Resume {
                id: id.into(),
                thread: format!("thread-{id}"),
            })
        );
        state.event(Event::Error {
            id: "chat-3".into(),
            text: "gone".into(),
        });
        assert!(!state.can_send());
        assert_eq!(state.chats[1].draft, "typed while connecting");
        assert!(state.chats[1].progress.as_ref().unwrap().contains("gone"));
        state.select(0);
        state.select(0);
        assert!(!state.can_send());
        assert_eq!(
            state.take_commands(),
            [Command::Resume {
                id: "chat-1".into(),
                thread: "thread-chat-1".into(),
            }]
        );
        state.event(Event::History {
            id: "chat-1".into(),
            messages: vec![],
        });
        assert!(state.can_send());
        assert_eq!(state.chats[0].draft, "typed while restoring");
        assert!(state.take_commands().is_empty());
        state.new_chat();
        assert_ne!(state.chats[2].id, "chat-3");
    }
}
