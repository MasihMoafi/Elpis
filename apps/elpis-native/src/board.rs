//! A single private drawing. Drawboard starts only when this panel is opened.
mod document;
mod plugin;
mod protocol;
mod surface;
mod wake;

use document::Document;
use eframe::egui;
use std::path::PathBuf;
use surface::Surface;

pub struct Board {
    profile: PathBuf,
    document: Option<Document>,
    surface: Option<Surface>,
    stopped: Option<String>,
    unsaved: Option<String>,
    recovered: Option<String>,
    unconfirmed: bool,
}

impl Board {
    pub fn new(profile: PathBuf) -> Self {
        Self {
            profile,
            document: None,
            surface: None,
            stopped: None,
            unsaved: None,
            recovered: None,
            unconfirmed: false,
        }
    }

    fn open(&mut self, ui: &egui::Ui) -> Result<(), String> {
        if self.document.is_none() {
            self.document = Some(Document::open(&self.profile).map_err(|error| error.to_string())?);
        }
        let vault = self
            .profile
            .canonicalize()
            .map_err(|error| error.to_string())?;
        self.surface = Some(Surface::start(ui, vault)?);
        Ok(())
    }

    fn save(&mut self) -> Result<(), String> {
        self.unsaved = self
            .document
            .as_mut()
            .and_then(|document| document.save().err())
            .map(|error| format!("Drawing not saved. {error}"));
        self.unsaved.clone().map_or(Ok(()), Err)
    }

    fn finish(&mut self) -> Result<(), String> {
        if self.unconfirmed {
            return Err("Drawboard stopped before confirming your last input.".into());
        }
        if let (Some(surface), Some(document)) = (&mut self.surface, &mut self.document) {
            surface.finish(document)?;
        }
        Ok(())
    }

    pub fn flush(&mut self) -> Result<(), String> {
        let finished = self.finish();
        // Keep the most recent acknowledged edit even if the child has stopped.
        self.save()?;
        finished
    }

    fn recover(&mut self) -> Result<(), String> {
        self.finish()?;
        let document = self.document.as_ref().ok_or("No drawing to recover.")?;
        let path = document.save_copy().map_err(|error| error.to_string())?;
        self.recovered = Some(format!(
            "Saved your edits as {} in this profile. Reopening the original.",
            path.file_name().unwrap_or_default().to_string_lossy()
        ));
        self.document = None;
        self.surface = None;
        self.unsaved = None;
        self.stopped = None;
        Ok(())
    }

    pub fn show(&mut self, ui: &mut egui::Ui) {
        if let Some(message) = &self.recovered {
            let mut dismissed = false;
            ui.horizontal_wrapped(|ui| {
                ui.label(message);
                dismissed = ui.button("Dismiss").clicked();
            });
            if dismissed {
                self.recovered = None;
            }
        }
        if let Some(error) = &self.unsaved {
            let mut retry = false;
            let mut copy = false;
            ui.horizontal_wrapped(|ui| {
                ui.colored_label(ui.visuals().error_fg_color, error);
                retry = ui.button("Retry save").clicked();
                copy = ui.button("Save a copy and reopen").clicked();
            });
            if retry || copy {
                let result = if retry { self.flush() } else { self.recover() };
                self.unsaved = result.err();
                ui.ctx().request_repaint();
                return;
            }
        }
        if self.surface.is_none() && self.stopped.is_none() {
            self.stopped = self.open(ui).err();
        }
        if let Some(error) = &self.stopped {
            let mut restart = false;
            ui.vertical_centered(|ui| {
                ui.add_space((ui.available_height() * 0.35).max(0.0));
                ui.heading("Drawboard unavailable");
                ui.label(error);
                let label = if self.unconfirmed {
                    ui.label("The last input may be missing.");
                    "Restart from the last confirmed edit"
                } else {
                    "Retry"
                };
                restart = ui.button(label).clicked();
            });
            if restart {
                self.stopped = None;
                self.unconfirmed = false;
                ui.ctx().request_repaint();
            }
            return;
        }
        let (Some(surface), Some(document)) = (&mut self.surface, &mut self.document) else {
            return;
        };
        if surface.source {
            if ui.button("Back to drawing").clicked() {
                surface.source = false;
            }
            egui::ScrollArea::both().show(ui, |ui| {
                ui.monospace(&document.text);
            });
            return;
        }
        if let Err(error) = surface.show(ui, document) {
            self.unconfirmed = surface.unconfirmed;
            self.stopped = Some(error);
            self.surface = None;
            ui.ctx().request_repaint();
        }
        if document.dirty && self.unsaved.is_none() && self.save().is_err() {
            ui.ctx().request_repaint();
        }
    }
}
