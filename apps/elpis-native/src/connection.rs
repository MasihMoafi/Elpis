//! Engine startup never owns the UI thread. The window remains usable even
//! while an engine executable or its configuration is on a slow filesystem.
use crate::chat_state::ChatState;
use crate::demo::Demo;
use crate::engine::Engine;
use crate::session::{Command, Event};
use eframe::egui;
use std::io;
use std::path::PathBuf;
use std::sync::mpsc::{self, Receiver, TryRecvError};

pub enum Backend {
    Demo(Demo),
    Launch(PathBuf, PathBuf, PathBuf),
    Starting(Receiver<io::Result<Engine>>),
    Server(Engine),
    Offline,
}

impl Backend {
    pub fn update(&mut self, state: &mut ChatState, ctx: &egui::Context) {
        match self {
            Self::Starting(result) => {
                let error = match result.try_recv() {
                    Ok(Ok(engine)) => {
                        *self = Self::Server(engine);
                        ctx.request_repaint();
                        return;
                    }
                    Err(TryRecvError::Empty) => return,
                    Err(TryRecvError::Disconnected) => io::Error::other("Startup stopped."),
                    Ok(Err(error)) => error,
                };
                state.event(Event::Disconnect {
                    text: format!("Cannot open the engine. {error}"),
                });
                *self = Self::Offline;
            }
            Self::Server(engine) => {
                const FRAME_LIMIT: usize = 32;
                let mut processed = 0;
                for event in engine.events.try_iter().take(FRAME_LIMIT) {
                    processed += 1;
                    state.event(event);
                }
                if processed == FRAME_LIMIT {
                    ctx.request_repaint();
                }
            }
            Self::Demo(demo) => demo.update(state, ctx),
            Self::Launch(..) | Self::Offline => {}
        }
    }

    pub fn after_render(&mut self, state: &mut ChatState, ctx: &egui::Context) {
        if !matches!(self, Self::Launch(..)) {
            return;
        }
        let Self::Launch(binary, directory, project) = std::mem::replace(self, Self::Offline)
        else {
            unreachable!()
        };
        let (sender, receiver) = mpsc::sync_channel(1);
        let repaint = ctx.clone();
        let mode = state.mode;
        let launch = std::thread::Builder::new()
            .name("engine-startup".into())
            .spawn(move || {
                let result = Engine::open(&binary, &directory, &project, mode, repaint.clone());
                let _ = sender.send(result);
                repaint.request_repaint();
            });
        match launch {
            Ok(_) => *self = Self::Starting(receiver),
            Err(error) => {
                state.event(Event::Disconnect {
                    text: format!("Cannot open the engine. {error}"),
                });
                ctx.request_repaint();
            }
        }
    }

    pub fn dispatch(&mut self, command: Command, state: &mut ChatState) {
        match self {
            Self::Demo(demo) => demo.command(command, state),
            Self::Server(engine) => {
                if let Err(error) = engine.dispatch(command.clone(), state.peer(&command)) {
                    if error.kind() == io::ErrorKind::BrokenPipe {
                        state.event(Event::Disconnect {
                            text: "Engine disconnected. Check the chat before retrying.".into(),
                        });
                        return;
                    }
                    let text = format!("Could not deliver request. {error}");
                    match command {
                        Command::Stop { id } => state.event(Event::StopRejected { id }),
                        Command::Resume { id, .. } => state.event(Event::Error {
                            id,
                            text: text.clone(),
                        }),
                        Command::Send { id, .. } => state.unsent(&id),
                    }
                    state.status = text;
                }
            }
            _ => {}
        }
    }
}
