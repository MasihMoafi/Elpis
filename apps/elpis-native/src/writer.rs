//! One writer owns the profile lock. While a write is in flight, newer edits
//! stay in ChatState. The next frame snapshots only the latest revision.
use crate::chat_state::{Chat, ChatState};
use crate::profile::Profile;
use eframe::egui;
use std::io;
use std::sync::mpsc::{self, Receiver, SyncSender, TryRecvError};
use std::thread;

struct Snapshot {
    chats: Vec<Chat>,
    selected: usize,
}

impl Snapshot {
    fn new(state: &ChatState, demo: bool) -> Self {
        Self {
            chats: state
                .chats
                .iter()
                .map(|chat| Chat {
                    id: chat.id.clone(),
                    pair: chat.pair.clone(),
                    title: chat.title.clone(),
                    draft: chat.draft.clone(),
                    messages: if demo {
                        chat.messages.clone()
                    } else {
                        Vec::new()
                    },
                    thread: chat.thread.clone(),
                    pending: chat.pending.clone(),
                    busy: chat.busy,
                    ..Chat::default()
                })
                .collect(),
            selected: state.selected,
        }
    }
}

pub struct Writer {
    send: SyncSender<Snapshot>,
    results: Receiver<io::Result<()>>,
    demo: bool,
    pub busy: bool,
}

impl Writer {
    pub fn start(profile: Profile, demo: bool, ctx: egui::Context) -> io::Result<Self> {
        Self::spawn(demo, ctx, move |snapshot| {
            profile.save(&snapshot.chats, snapshot.selected)
        })
    }

    fn spawn(
        demo: bool,
        ctx: egui::Context,
        save: impl Fn(Snapshot) -> io::Result<()> + Send + 'static,
    ) -> io::Result<Self> {
        let (send, input) = mpsc::sync_channel(1);
        let (reply, results) = mpsc::sync_channel(1);
        thread::Builder::new()
            .name("profile-writer".into())
            .spawn(move || {
                while let Ok(snapshot) = input.recv() {
                    if reply.send(save(snapshot)).is_err() {
                        break;
                    }
                    ctx.request_repaint();
                }
            })?;
        Ok(Self {
            send,
            results,
            busy: false,
            demo,
        })
    }

    // Some(Ok) means all changes known at this point are on disk.
    pub fn poll(&mut self, state: &mut ChatState) -> Option<io::Result<()>> {
        let mut completed = false;
        if self.busy {
            match self.results.try_recv() {
                Err(TryRecvError::Empty) => return None,
                Err(TryRecvError::Disconnected) => {
                    self.busy = false;
                    return Some(Err(io::Error::other("Draft writer stopped")));
                }
                Ok(result) => {
                    self.busy = false;
                    if result.is_err() {
                        return Some(result);
                    }
                    completed = true;
                }
            }
        }
        if std::mem::take(&mut state.dirty) {
            if self.send.try_send(Snapshot::new(state, self.demo)).is_err() {
                return Some(Err(io::Error::other("Draft writer unavailable")));
            }
            self.busy = true;
            None
        } else {
            completed.then_some(Ok(()))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::{Event, Message};
    use std::time::Duration;

    #[test]
    fn held_write_preserves_the_latest_edit_without_copying_engine_history() {
        let mut state = ChatState::new(crate::session::Mode::Server, vec![], 0);
        state.event(Event::Ready);
        state.chats[0].messages.push(Message {
            role: "user".into(),
            text: "private".into(),
        });
        let (started, saved) = mpsc::sync_channel(1);
        let (release, wait) = mpsc::sync_channel(1);
        let mut writer = Writer::spawn(false, egui::Context::default(), move |snapshot| {
            started.send(snapshot).unwrap();
            wait.recv_timeout(Duration::from_secs(3)).unwrap();
            Ok(())
        })
        .unwrap();
        state.chats[0].draft = "old".into();
        assert!(writer.poll(&mut state).is_none());
        let first = saved.recv_timeout(Duration::from_secs(3)).unwrap();
        assert!(first.chats[0].messages.is_empty());
        for text in ["one", "two", "latest"] {
            state.chats[0].draft = text.into();
            state.dirty = true;
            assert!(writer.poll(&mut state).is_none());
        }
        assert!(saved.try_recv().is_err());
        release.send(()).unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(3);
        let latest = loop {
            assert!(writer.poll(&mut state).is_none());
            if let Ok(snapshot) = saved.try_recv() {
                break snapshot;
            }
            assert!(std::time::Instant::now() < deadline);
            thread::sleep(Duration::from_millis(1));
        };
        assert_eq!(latest.chats[0].draft, "latest");
        release.send(()).unwrap();
        loop {
            if let Some(result) = writer.poll(&mut state) {
                result.unwrap();
                break;
            }
            assert!(std::time::Instant::now() < deadline);
            thread::sleep(Duration::from_millis(1));
        }
        assert!(!writer.busy);
    }
}
