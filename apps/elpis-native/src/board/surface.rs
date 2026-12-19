//! Drawboard rendering, adapted from Rustidian. See RUSTIDIAN-LICENSE.
use super::document::{Document, NAME};
use super::plugin::Plugin;
use super::protocol::{self, Frame, Mesh, Painted, VERSION};
use eframe::egui;
use std::collections::HashMap;
use std::path::PathBuf;
use std::time::{Duration, Instant};

pub struct Surface {
    ctx: egui::Context,
    plugin: Plugin,
    vault: PathBuf,
    input: egui::RawInput,
    style: egui::Style,
    sequence: u64,
    pending: Option<Instant>,
    pass: Option<u64>,
    textures: HashMap<egui::TextureId, egui::TextureHandle>,
    meshes: Vec<Mesh>,
    text_focus: bool,
    drag: Option<(egui::Pos2, egui::Modifiers)>,
    pub source: bool,
    pub unconfirmed: bool,
}

impl Surface {
    pub fn start(ui: &egui::Ui, vault: PathBuf) -> Result<Self, String> {
        Ok(Self {
            ctx: ui.ctx().clone(),
            plugin: Plugin::start(ui.ctx(), &vault)?,
            vault,
            input: Default::default(),
            style: protocol::wire_style(ui.style()),
            sequence: 0,
            pending: None,
            pass: None,
            textures: HashMap::new(),
            meshes: Vec::new(),
            text_focus: false,
            drag: None,
            source: false,
            unconfirmed: false,
        })
    }

    fn send(&mut self, document: &Document) -> Result<(), String> {
        self.sequence += 1;
        let mut input = self.input.clone();
        self.input.events.clear();
        input.dropped_files.clear();
        self.plugin.send(Frame {
            protocol: VERSION,
            sequence: self.sequence,
            key: (1, NAME.into()),
            vault: self.vault.clone(),
            text: document.text.clone(),
            input,
            style: self.style.clone(),
            show_drawing: true,
            disabled: false,
        })?;
        self.pending = Some(Instant::now());
        Ok(())
    }

    fn receive(&mut self, document: &mut Document, wait: Duration) -> Result<bool, String> {
        let Some(sent) = self.pending else {
            return Ok(true);
        };
        let Some(mut reply) = self.plugin.receive(wait)? else {
            if sent.elapsed() > Duration::from_secs(5) {
                return Err("Drawboard stopped responding.".into());
            }
            self.ctx.request_repaint_after(Duration::from_millis(8));
            return Ok(false);
        };
        self.pending = None;
        if let Some(text) = reply.text.take() {
            document.update(text).map_err(|error| error.to_string())?;
        }
        self.source = reply.fallthrough;
        self.text_focus = reply.text_focus;
        self.unconfirmed = self.text_focus || self.drag.is_some() || !self.input.events.is_empty();
        self.render(reply)?;
        Ok(true)
    }

    fn render(&mut self, mut reply: Painted) -> Result<(), String> {
        for (id, updates) in reply.textures {
            for delta in updates {
                if let Some([x, y]) = delta.pos {
                    let handle = self.textures.get_mut(&id).ok_or("Unknown board image.")?;
                    let [w, h] = delta.image.size();
                    let [width, height] = handle.size();
                    if x.saturating_add(w) > width || y.saturating_add(h) > height {
                        return Err("Invalid board image update.".into());
                    }
                    handle.set_partial([x, y], delta.image, delta.options);
                } else {
                    let texture = self
                        .ctx
                        .load_texture("Drawboard", delta.image, delta.options);
                    self.textures.insert(id, texture);
                }
            }
        }
        for shape in &mut reply.meshes {
            let texture = self
                .textures
                .get(&shape.mesh.texture_id)
                .ok_or("Missing board image.")?;
            shape.mesh.texture_id = texture.id();
            if !shape.mesh.is_valid() {
                return Err("Invalid Drawboard graphics.".into());
            }
        }
        self.meshes = reply.meshes;
        for id in reply.free {
            self.textures.remove(&id);
        }
        self.ctx.output_mut(|output| output.append(reply.platform));
        for command in reply.viewport_commands {
            use egui::ViewportCommand::{RequestCopy, RequestCut, RequestPaste};
            if matches!(command, RequestCopy | RequestCut | RequestPaste) {
                self.ctx.send_viewport_cmd(command);
            }
        }
        if reply.repaint_ms != u64::MAX {
            self.ctx
                .request_repaint_after(Duration::from_millis(reply.repaint_ms.max(8)));
        }
        Ok(())
    }

    fn collect(&mut self, ui: &egui::Ui, rect: egui::Rect) {
        let mut input = ui.input(|state| state.raw.clone());
        input.events = ui.input(|state| state.events.clone());
        input.events.retain(|event| match event {
            egui::Event::PointerButton {
                pos,
                pressed,
                button,
                modifiers,
            } => {
                if *pressed && !rect.contains(*pos) {
                    return false;
                }
                if *button == egui::PointerButton::Primary {
                    self.drag = pressed.then_some((*pos, *modifiers));
                }
                true
            }
            egui::Event::PointerMoved(pos) => {
                if let Some((point, _)) = &mut self.drag {
                    *point = *pos;
                }
                true
            }
            _ => true,
        });
        input.screen_rect = Some(rect);
        input.hovered_files.clear();
        input.dropped_files.clear();
        self.style = protocol::wire_style(ui.style());
        self.unconfirmed |= !input.events.is_empty();
        self.input.append(input);
    }

    pub fn show(&mut self, ui: &mut egui::Ui, document: &mut Document) -> Result<(), String> {
        let rect = ui.available_rect_before_wrap();
        let pass = ui.ctx().cumulative_frame_nr();
        if self.pass != Some(pass) && rect.is_positive() && ui.is_enabled() {
            self.pass = Some(pass);
            self.collect(ui, rect);
            ui.input_mut(|input| {
                use egui::Key::{Equals, Minus, Num0, Plus};
                for key in [Num0, Plus, Equals, Minus] {
                    input.consume_key(egui::Modifiers::COMMAND, key);
                }
            });
            let waiting = self.pending.is_some();
            if self.receive(document, Duration::ZERO)?
                && (!waiting || !self.input.events.is_empty())
                && !self.source
            {
                self.send(document)?;
                self.receive(document, Duration::from_millis(12))?;
            }
        }
        if self.meshes.is_empty() {
            ui.centered_and_justified(|ui| ui.spinner());
            return Ok(());
        }
        for shape in &self.meshes {
            ui.painter()
                .with_clip_rect(rect.intersect(shape.clip))
                .add(egui::Shape::mesh(shape.mesh.clone()));
        }
        let id = ui.make_persistent_id("board-text-focus");
        let proxy = ui.interact(rect, id, egui::Sense::focusable_noninteractive());
        if self.text_focus {
            egui::text_edit::TextEditState::default().store(ui.ctx(), id);
            proxy.request_focus();
        } else if proxy.has_focus() {
            proxy.surrender_focus();
        }
        ui.allocate_space(rect.size());
        Ok(())
    }

    pub fn finish(&mut self, document: &mut Document) -> Result<(), String> {
        let deadline = Instant::now() + Duration::from_millis(500);
        let mut accept_passes = 0;
        if let Some((pos, modifiers)) = self.drag.take() {
            self.input.events.push(egui::Event::PointerButton {
                pos,
                button: egui::PointerButton::Primary,
                pressed: false,
                modifiers,
            });
        }
        loop {
            if !self.receive(document, deadline.saturating_duration_since(Instant::now()))? {
                return Err("Waiting for Drawboard. Try again in a moment.".into());
            }
            if self.input.events.is_empty() {
                if !self.text_focus {
                    return Ok(());
                }
                if accept_passes == 2 {
                    return Err("Finish editing the drawing text before leaving.".into());
                }
                accept_passes += 1;
                if accept_passes == 2 {
                    // The editor disappears on the pass after it commits the label.
                    self.send(document)?;
                    continue;
                }
                // Rustidian stores a label in the editor until Ctrl+Enter or blur.
                let modifiers = egui::Modifiers::CTRL | egui::Modifiers::COMMAND;
                for pressed in [true, false] {
                    self.input.events.push(egui::Event::Key {
                        key: egui::Key::Enter,
                        physical_key: Some(egui::Key::Enter),
                        pressed,
                        repeat: false,
                        modifiers,
                    });
                }
            }
            self.send(document)?;
        }
    }
}
