mod chat_state;
mod chat_ui;
mod demo;
mod engine;
mod history;
mod profile;
mod protocol;
#[cfg(test)]
mod protocol_tests;
mod session;

use chat_state::ChatState;
use demo::Demo;
use eframe::egui;
use engine::Engine;
use profile::Profile;
use session::{Command, Event};
use std::path::PathBuf;

const USAGE: &str = "elpis-native --profile DIR [--project DIR] (--demo | --engine ABSOLUTE_PATH)";

enum Backend {
    Demo(Demo),
    Server(Engine),
    Offline,
}

struct Desktop {
    state: ChatState,
    backend: Backend,
    profile: Profile,
    save_failed: bool,
}

impl Desktop {
    fn update_session(&mut self, ctx: &egui::Context) {
        match &mut self.backend {
            Backend::Server(engine) => {
                for event in engine.events.try_iter() {
                    self.state.event(event);
                }
            }
            Backend::Demo(demo) => demo.update(&mut self.state, ctx),
            Backend::Offline => {}
        }
    }

    fn flush(&mut self, ctx: &egui::Context) {
        let commands = self.state.take_commands();
        if std::mem::take(&mut self.state.dirty) {
            let saved = self.profile.save(&self.state.chats, self.state.selected);
            if let Err(error) = saved {
                self.state.status = format!("Could not save. {error}");
                self.save_failed = true;
            } else if self.save_failed {
                self.save_failed = false;
                self.state.status = if self.state.connected {
                    "Saved"
                } else {
                    "Offline"
                }
                .into();
            }
            ctx.request_repaint();
        }
        for command in commands {
            // Save outgoing text before delivery. A storage failure must never block Stop.
            if self.save_failed
                && let Command::Send { id, .. } = command
            {
                self.state.event(Event::Error {
                    id,
                    text: "Message not sent. Save the draft and try again.".into(),
                });
                continue;
            }
            match &mut self.backend {
                Backend::Server(engine) => {
                    if engine.send(command).is_err() {
                        self.state.event(Event::Disconnect {
                            text: "Engine disconnected. Check the chat before retrying.".into(),
                        });
                        break;
                    }
                }
                Backend::Demo(demo) => demo.command(command, &mut self.state),
                Backend::Offline => {}
            }
            ctx.request_repaint();
        }
    }
}

impl eframe::App for Desktop {
    fn ui(&mut self, ui: &mut egui::Ui, _: &mut eframe::Frame) {
        self.update_session(ui.ctx());
        chat_ui::render(ui, &mut self.state);
        self.flush(ui.ctx());
    }
}

fn install_fonts(ctx: &egui::Context) {
    let paths = [
        "/usr/share/fonts/truetype/noto/NotoSansArabic-Regular.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ];
    if let Some(data) = paths.iter().find_map(|path| std::fs::read(path).ok()) {
        let mut fonts = egui::FontDefinitions::default();
        fonts
            .font_data
            .insert("arabic".into(), egui::FontData::from_owned(data).into());
        for family in [egui::FontFamily::Proportional, egui::FontFamily::Monospace] {
            fonts
                .families
                .entry(family)
                .or_default()
                .push("arabic".into());
        }
        ctx.set_fonts(fonts);
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args_os().skip(1);
    let mut directory = None;
    let mut project = None;
    let mut engine = None;
    let mut demo = false;
    while let Some(flag) = args.next() {
        match flag.to_str() {
            Some("--demo") if !demo => demo = true,
            Some("--profile") if directory.is_none() => {
                directory = Some(PathBuf::from(args.next().ok_or(USAGE)?))
            }
            Some("--project") if project.is_none() => {
                project = Some(PathBuf::from(args.next().ok_or(USAGE)?))
            }
            Some("--engine") if engine.is_none() => {
                engine = Some(PathBuf::from(args.next().ok_or(USAGE)?))
            }
            Some("--help" | "-h") => {
                println!("{USAGE}");
                return Ok(());
            }
            _ => return Err(USAGE.into()),
        }
    }
    if demo == engine.is_some() || engine.as_ref().is_some_and(|path| !path.is_absolute()) {
        return Err(USAGE.into());
    }
    let directory = directory.ok_or(USAGE)?;
    let project = project.unwrap_or(std::env::current_dir()?).canonicalize()?;
    let profile = Profile::open(&directory, &project, demo)?;
    let (chats, selected) = profile.load()?;
    let mode = if demo { "Offline demo" } else { "Read-only" };
    let mut state = ChatState::new(mode.into(), chats, selected);
    let project_name = project
        .file_name()
        .unwrap_or(project.as_os_str())
        .to_string_lossy();
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_title(format!("Elpis · {project_name}"))
            .with_inner_size([1100.0, 760.0])
            .with_min_inner_size([560.0, 400.0]),
        ..Default::default()
    };
    eframe::run_native(
        "Elpis Native",
        options,
        Box::new(move |cc| {
            install_fonts(&cc.egui_ctx);
            let backend = if let Some(binary) = engine {
                match Engine::open(&binary, &directory, &project, cc.egui_ctx.clone()) {
                    Ok(engine) => Backend::Server(engine),
                    Err(error) => {
                        state.event(Event::Disconnect {
                            text: format!("Cannot open the engine. {error}"),
                        });
                        Backend::Offline
                    }
                }
            } else {
                state.event(Event::Ready);
                state.status = "Local replies only".into();
                Backend::Demo(Demo::default())
            };
            Ok(Box::new(Desktop {
                state,
                backend,
                profile,
                save_failed: false,
            }))
        }),
    )?;
    Ok(())
}
