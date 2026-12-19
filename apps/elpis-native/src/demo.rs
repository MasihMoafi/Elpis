//! An explicit offline mode for exercising the window without an account.
use crate::chat_state::ChatState;
use crate::session::{Command, Event};
use eframe::egui;
use std::time::{Duration, Instant};

#[derive(Default)]
pub struct Demo(Vec<Reply>);

struct Reply {
    id: String,
    text: String,
    started: Instant,
    streaming: bool,
}

impl Demo {
    pub fn command(&mut self, command: Command, state: &mut ChatState) {
        match command {
            Command::Send { id, text } => self.0.push(Reply {
                id,
                text,
                started: Instant::now(),
                streaming: false,
            }),
            Command::Stop { id } => {
                self.0.retain(|reply| reply.id != id);
                state.event(Event::Done { id, stopped: true });
            }
            Command::Resume { .. } => unreachable!("Demo profiles cannot have engine threads"),
        }
    }

    pub fn update(&mut self, state: &mut ChatState, ctx: &egui::Context) {
        self.0.retain_mut(|reply| {
            let elapsed = reply.started.elapsed();
            let first = Duration::from_millis(550);
            let last = Duration::from_millis(1500);
            let id = reply.id.clone();
            if !reply.streaming && elapsed >= first {
                state.event(Event::Delta {
                    id: id.clone(),
                    text: "Local echo · ".into(),
                });
                reply.streaming = true;
            }
            if elapsed >= last {
                state.event(Event::Delta {
                    id: id.clone(),
                    text: std::mem::take(&mut reply.text),
                });
                state.event(Event::Done { id, stopped: false });
                return false;
            }
            let next = if reply.streaming { last } else { first };
            ctx.request_repaint_after(next - elapsed);
            true
        });
    }
}
