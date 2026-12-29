mod board;
mod browser;
mod chat_state;
mod chat_ui;
mod connection;
mod demo;
mod engine;
mod fx;
mod history;
mod mail;
mod paint;
mod profile;
mod protocol;
#[cfg(test)]
mod protocol_tests;
mod session;
mod window;
mod writer;

use chat_state::ChatState;
use chat_ui::{Action, Surface};
use connection::Backend;
use demo::Demo;
use eframe::egui;
use profile::Profile;
use session::{Command, Event, Mode};
use std::path::PathBuf;

const USAGE: &str = "elpis-native --profile DIR [--project DIR] [--light] (--demo | --engine ABSOLUTE_PATH | --fx ABSOLUTE_PATH)";

struct Desktop {
    surface: Surface,
    map: chat_ui::Map,
    board: board::Board,
    browser: browser::Browser,
    notice: Option<String>,
    state: ChatState,
    backend: Backend,
    writer: writer::Writer,
    manual_save: bool,
    quitting: bool,
    discard: bool,
    save_failed: bool,
    confirm_close: bool,
}

impl Desktop {
    fn workspace(&mut self, ui: &mut egui::Ui) {
        if let Some(message) = self.browser.poll() {
            self.notice = Some(message);
        }
        if self.browser.is_running() {
            ui.ctx()
                .request_repaint_after(std::time::Duration::from_millis(400));
        }
        let mut action = chat_ui::render(ui, &mut self.state, self.surface);
        if self.surface == Surface::Map {
            let mail = match &self.backend {
                Backend::Server(engine) => Some(&engine.mail),
                _ => None,
            };
            let map_action = self.map.show(ui, &mut self.state, mail);
            action = action.or(map_action);
        }
        if let Some(request) = self.state.permission.clone()
            && let Some(allow) = chat_ui::permission(ui, &self.state, &request)
            && let Backend::Server(engine) = &self.backend
        {
            match engine.permit(request.turn, allow) {
                Ok(()) => self.state.permission = None,
                Err(err) => self.notice = Some(err.to_string()),
            }
        }
        if self.surface == Surface::Draw {
            egui::CentralPanel::default().show(ui, |ui| self.board.show(ui));
        }
        match action {
            Some(Action::ShowChat) => match self.board.flush() {
                Ok(()) => self.surface = Surface::Chat,
                Err(error) => self.notice = Some(error),
            },
            Some(Action::ShowDraw) => self.surface = Surface::Draw,
            Some(Action::ShowMap) => match self.board.flush() {
                Ok(()) => {
                    self.map = Default::default();
                    self.surface = Surface::Map;
                }
                Err(error) => self.notice = Some(error),
            },
            Some(Action::Browser) => {
                self.notice = self.browser.open("").err();
                ui.ctx()
                    .request_repaint_after(std::time::Duration::from_millis(400));
            }
            None => {}
        }
        if action.is_some() {
            ui.ctx().request_repaint();
        }
        if let Some(message) = &self.notice {
            let mut dismissed = false;
            egui::Window::new("Elpis")
                .collapsible(false)
                .resizable(false)
                .anchor(egui::Align2::CENTER_CENTER, egui::Vec2::ZERO)
                .show(ui.ctx(), |ui| {
                    ui.label(message);
                    dismissed = ui.button("Dismiss").clicked();
                });
            if dismissed {
                self.notice = None;
            }
        }
    }

    fn flush(&mut self, ctx: &egui::Context, manual_save: bool) {
        self.manual_save |= manual_save;
        if let Some(saved) = self.writer.poll(&mut self.state) {
            if let Err(error) = saved {
                self.state.status = format!("Unsaved · {error} · Ctrl+S to retry");
                self.save_failed = true;
            } else if self.save_failed || self.manual_save {
                self.save_failed = false;
                self.confirm_close = false;
                self.state.status = if self.state.connected {
                    "Draft saved"
                } else {
                    "Offline · draft saved"
                }
                .into();
            }
            self.manual_save = false;
            ctx.request_repaint();
        }
        for command in self.state.deliverable(self.writer.busy) {
            // Save outgoing text before delivery. A storage failure must never block Stop.
            if self.save_failed
                && let Command::Send { id, .. } = command
            {
                self.state.unsent(&id);
                continue;
            }
            self.backend.dispatch(command, &mut self.state);
            ctx.request_repaint();
        }
    }
}

impl eframe::App for Desktop {
    fn ui(&mut self, ui: &mut egui::Ui, _: &mut eframe::Frame) {
        self.frame(ui);
    }
}

impl Desktop {
    fn frame(&mut self, ui: &mut egui::Ui) {
        if self.discard {
            ui.ctx().send_viewport_cmd(egui::ViewportCommand::Close);
            return;
        }
        self.backend.update(&mut self.state, ui.ctx());
        let (quit, save, closing) = ui.input_mut(|input| {
            (
                input.consume_key(egui::Modifiers::CTRL, egui::Key::Q),
                input.consume_key(egui::Modifiers::CTRL, egui::Key::S),
                input.viewport().close_requested(),
            )
        });
        self.workspace(ui);
        self.backend.after_render(&mut self.state, ui.ctx());
        let board_error = (save || closing || quit)
            .then(|| self.board.flush().err())
            .flatten();
        if let Some(error) = &board_error {
            self.notice = Some(error.clone());
            ui.ctx().request_repaint();
        }
        self.state.dirty |= save || ((quit || closing) && self.save_failed);
        self.flush(ui.ctx(), save);
        self.quitting |= quit || closing;
        if self.quitting {
            if self.browser.is_running() || board_error.is_some() {
                ui.ctx()
                    .send_viewport_cmd(egui::ViewportCommand::CancelClose);
                self.quitting = false;
                if self.browser.is_running() {
                    self.notice =
                        Some("Close the temporary browser windows before quitting Elpis.".into());
                }
                ui.ctx().request_repaint();
            } else if self.writer.busy {
                ui.ctx()
                    .send_viewport_cmd(egui::ViewportCommand::CancelClose);
            } else if self.save_failed {
                self.quitting = false;
                ui.ctx()
                    .send_viewport_cmd(egui::ViewportCommand::CancelClose);
                self.confirm_close = true;
            } else if !closing {
                ui.ctx().send_viewport_cmd(egui::ViewportCommand::Close);
            }
        }
        if self.confirm_close {
            egui::Window::new("Unsaved changes")
                .fade_in(false)
                .frame(egui::Frame::window(ui.style()).fill(ui.visuals().window_fill().to_opaque()))
                .collapsible(false)
                .resizable(false)
                .anchor(egui::Align2::CENTER_CENTER, egui::Vec2::ZERO)
                .show(ui.ctx(), |ui| {
                    ui.label("The draft could not be saved. Copy it before quitting.");
                    ui.horizontal(|ui| {
                        if ui.button("Keep editing").clicked() {
                            self.confirm_close = false;
                        }
                        if ui
                            .add_enabled(
                                !self.writer.busy
                                    && !self.browser.is_running()
                                    && self.surface == Surface::Chat,
                                egui::Button::new("Quit without saving"),
                            )
                            .clicked()
                        {
                            self.discard = true;
                            self.confirm_close = false;
                            ui.ctx().send_viewport_cmd(egui::ViewportCommand::Close);
                        }
                    });
                });
        }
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
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--pair-server")) {
        return Ok(mail::serve()?);
    }
    let mut args = std::env::args_os().skip(1);
    let mut directory = None;
    let mut project = None;
    let mut engine = None;
    let mut mode = None;
    let mut light = false;
    while let Some(flag) = args.next() {
        match flag.to_str() {
            Some("--demo") if mode.is_none() => mode = Some(Mode::Demo),
            Some("--light") if !light => light = true,
            Some("--profile") if directory.is_none() => {
                directory = Some(PathBuf::from(args.next().ok_or(USAGE)?))
            }
            Some("--project") if project.is_none() => {
                project = Some(PathBuf::from(args.next().ok_or(USAGE)?))
            }
            Some(flag @ ("--engine" | "--fx")) if mode.is_none() => {
                mode = Some(if flag == "--fx" {
                    Mode::Fx
                } else {
                    Mode::Server
                });
                engine = Some(PathBuf::from(args.next().ok_or(USAGE)?))
            }
            Some("--help" | "-h") => {
                println!("{USAGE}");
                return Ok(());
            }
            _ => return Err(USAGE.into()),
        }
    }
    let mode = mode.ok_or(USAGE)?;
    if engine.as_ref().is_some_and(|path| !path.is_absolute()) {
        return Err(USAGE.into());
    }
    let directory = directory.ok_or(USAGE)?;
    let project = project.unwrap_or(std::env::current_dir()?).canonicalize()?;
    let profile = Profile::open(&directory, &project, mode)?;
    let (chats, selected) = profile.load()?;
    let mut state = ChatState::new(mode, chats, selected);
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
    let create = move |ctx: &egui::Context| -> std::io::Result<Desktop> {
        if light {
            ctx.set_theme(egui::Theme::Light);
        }
        install_fonts(ctx);
        let backend = if let Some(binary) = engine {
            Backend::Launch(binary, directory.clone(), project)
        } else {
            state.event(Event::Ready);
            state.status = "Local replies only".into();
            Backend::Demo(Demo::default())
        };
        Ok(Desktop {
            board: board::Board::new(profile.directory_path()),
            browser: browser::Browser::new(directory),
            surface: Surface::Chat,
            map: Default::default(),
            notice: None,
            state,
            backend,
            writer: writer::Writer::start(profile, mode == Mode::Demo, ctx.clone())?,
            manual_save: false,
            quitting: false,
            discard: false,
            save_failed: false,
            confirm_close: false,
        })
    };
    if mode == Mode::Fx {
        let ctx = egui::Context::default();
        return window::run(create(&ctx)?, ctx, options.viewport);
    }
    eframe::run_native(
        "Elpis Native",
        options,
        Box::new(move |cc| Ok(Box::new(create(&cc.egui_ctx)?))),
    )?;
    Ok(())
}
