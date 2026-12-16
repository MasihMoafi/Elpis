//! Separate opt-in native trial. The default fixture cannot contact a model.
mod chat_state;
mod chat_ui;

use chat_state::{Chat, ChatState};
use eframe::egui;
use serde_json::{Value, json};
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::time::{Duration, Instant};

struct Engine {
    child: Child,
    input: Option<ChildStdin>,
    events: Receiver<Value>,
}

impl Engine {
    fn open(adapter: &Path, ctx: egui::Context) -> io::Result<Self> {
        let mut child = Command::new("node").arg(adapter)
            .stdin(Stdio::piped()).stdout(Stdio::piped()).spawn()?;
        let output = child.stdout.take().unwrap();
        let input = child.stdin.take();
        let (tx, events) = mpsc::channel();
        std::thread::spawn(move || {
            for line in io::BufReader::new(output).lines().map_while(Result::ok) {
                let Ok(event) = serde_json::from_str::<Value>(&line) else { continue };
                if tx.send(event).is_err() { return; }
                ctx.request_repaint();
            }
            let _ = tx.send(json!({"type":"disconnect","text":"Disconnected. No automatic retry."}));
            ctx.request_repaint();
        });
        Ok(Self { child, input, events })
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        drop(self.input.take());
        for _ in 0..35 {
            if let Ok(Some(_)) = self.child.try_wait() { return; }
            std::thread::sleep(Duration::from_millis(100));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

struct Reply { id: String, prompt: String, started: Instant, first: bool }

struct Trial {
    state: ChatState,
    profile: Option<PathBuf>,
    engine: Option<Engine>,
    pending: Vec<Reply>,
    ready: bool,
}

fn save(path: &Path, chats: &[Chat]) -> io::Result<()> {
    use std::os::unix::fs::OpenOptionsExt;
    let temp = path.with_extension(format!("{}.partial", std::process::id()));
    let mut file = std::fs::OpenOptions::new().create_new(true).write(true).mode(0o600).open(&temp)?;
    let result = (|| {
        serde_json::to_writer(&mut file, chats)?;
        file.flush()?;
        std::fs::rename(&temp, path)
    })();
    if result.is_err() { let _ = std::fs::remove_file(temp); }
    result
}

impl Trial {
    fn receive(&mut self, ctx: &egui::Context) -> bool {
        let mut changed = false;
        if let Some(engine) = &self.engine {
            while let Ok(event) = engine.events.try_recv() {
                self.state.event(event);
                changed = true;
            }
        }
        self.pending.retain_mut(|reply| {
            let elapsed = reply.started.elapsed();
            if !reply.first && elapsed >= Duration::from_millis(550) {
                self.state.event(json!({"type":"delta","id":reply.id,"text":"Local echo · "}));
                reply.first = true;
                changed = true;
            }
            if elapsed >= Duration::from_millis(1500) {
                self.state.event(json!({"type":"delta","id":reply.id,"text":reply.prompt}));
                self.state.event(json!({"type":"done","id":reply.id}));
                changed = true;
                return false;
            }
            ctx.request_repaint_after(Duration::from_millis(50));
            true
        });
        changed
    }

    fn dispatch(&mut self, command: Value) {
        if let Some(engine) = self.engine.as_mut() {
            if writeln!(engine.input.as_mut().unwrap(), "{command}").is_err() {
                self.state.event(json!({"type":"disconnect","text":"Send failed. Check the turn before retrying."}));
            }
            return;
        }
        let id = String::from(command["id"].as_str().unwrap());
        if command["op"] == "stop" {
            self.pending.retain(|reply| reply.id != id);
            self.state.event(json!({"type":"done","id":id}));
        } else {
            self.pending.push(Reply {
                id, prompt: command["text"].as_str().unwrap().to_owned(), started: Instant::now(), first: false,
            });
        }
    }
}

impl eframe::App for Trial {
    fn ui(&mut self, ui: &mut egui::Ui, _: &mut eframe::Frame) {
        let changed = self.receive(ui.ctx());
        let before: Vec<_> = self.state.chats.iter().map(|c| c.draft.clone()).collect();
        chat_ui::render(ui, &mut self.state);
        let commands = self.state.take_commands();
        let dirty = changed || !commands.is_empty() || self.state.chats.iter().zip(before).any(|(c, old)| old != c.draft);
        if dirty {
            for command in commands { self.dispatch(command); }
            if let Some(path) = &self.profile {
                if save(path, &self.state.chats).is_err() { self.state.status = "Draft could not be saved".into(); }
            }
            ui.ctx().request_repaint();
        }
        if !self.ready {
            self.ready = true;
            println!("READY");
        }
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args_os().skip(1);
    let mut fixture = None;
    let mut profile = None;
    let mut adapter = None;
    while let Some(flag) = args.next() {
        let path = PathBuf::from(args.next().ok_or("Expected a file path")?);
        match flag.to_str() {
            Some("--fixture") => fixture = Some(path),
            Some("--profile") => profile = Some(path),
            Some("--engine") => adapter = Some(path),
            _ => return Err("Use --fixture FILE [--profile FILE] or --engine chat-engine.mts".into()),
        }
    }
    let live = adapter.is_some();
    if live && (fixture.is_some() || profile.is_some()) { return Err("Engine sessions must be temporary".into()); }
    let mut chats: Vec<Chat> = if let Some(path) = profile.as_ref().filter(|p| p.exists()).or(fixture.as_ref()) {
        serde_json::from_slice(&std::fs::read(path)?)?
    } else {
        serde_json::from_str(include_str!("../trial.json"))?
    };
    if chats.len() != 2 || chats[0].id != "a" || chats[1].id != "b" { return Err("Expected trial chats a and b".into()); }
    if live {
        for (i, chat) in chats.iter_mut().enumerate() {
            chat.messages.clear();
            chat.title = format!("Temporary chat {}", i + 1);
        }
    }
    let mode = if live { "Engine · temporary · read-only" } else { "Offline · sample replies" };
    let mut state = ChatState::new(mode.into(), chats);
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default().with_inner_size([1100.0,760.0]).with_min_inner_size([560.0,400.0]),
        ..Default::default()
    };
    eframe::run_native("Elpis · Native chat trial", options, Box::new(move |cc| {
        let engine = adapter.map(|path| Engine::open(&path, cc.egui_ctx.clone())).transpose()?;
        if engine.is_none() { state.event(json!({"type":"ready"})); state.status = "Offline sample".into(); }
        Ok(Box::new(Trial { state, profile, engine, pending: vec![], ready: false }))
    }))?;
    Ok(())
}
