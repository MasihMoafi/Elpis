//! Native, read-only view of the coordinator's project snapshot. No agent or network access.
use eframe::egui::{self, Color32, RichText};
use serde::Deserialize;

#[derive(Deserialize)]
struct Checkpoint {
    name: String,
    #[serde(default)]
    project: String,
    #[serde(default)]
    status: String,
}

impl Checkpoint {
    fn label(&self) -> &'static str {
        match self.status.as_str() {
            "waiting" => "Needs you",
            "error" => "Blocked",
            "working" => "In progress",
            _ => "Needs review",
        }
    }

    fn matches(&self, query: &str, attention: bool) -> bool {
        (!attention || matches!(self.status.as_str(), "waiting" | "error"))
            && (self.name.to_lowercase().contains(query) || self.project.to_lowercase().contains(query))
    }
}

#[derive(Default)]
struct Roadmap {
    rows: Vec<Checkpoint>,
    filter: String,
    attention: bool,
}

impl eframe::App for Roadmap {
    fn ui(&mut self, ui: &mut egui::Ui, _: &mut eframe::Frame) {
        let accent = Color32::from_rgb(157, 189, 255);
        let secondary = Color32::from_rgb(181, 190, 204);
        egui::CentralPanel::default().show(ui, |ui| {
            ui.add_space(12.0);
            ui.label(RichText::new("ELPIS   /   PROJECT SNAPSHOT").color(accent).size(12.0));
            ui.heading(RichText::new("Checkpoints").strong());
            ui.add_space(10.0);
            ui.horizontal_wrapped(|ui| {
                let search = ui.add(egui::TextEdit::singleline(&mut self.filter).hint_text("Find a project or chat"));
                if ui.input(|input| input.modifiers.command && input.key_pressed(egui::Key::F)) {
                    search.request_focus();
                }
                ui.toggle_value(&mut self.attention, "Needs attention");
            });
            ui.add_space(10.0);
            let query = self.filter.trim().to_lowercase();
            let rows: Vec<_> = self.rows.iter().filter(|r| r.matches(&query, self.attention)).collect();
            if self.rows.is_empty() {
                ui.colored_label(secondary, "No project chats in this snapshot.");
            } else if rows.is_empty() {
                ui.colored_label(secondary, "No checkpoints match this view.");
            }
            if !rows.is_empty() {
                let pending = rows.iter().filter(|row| row.matches("", true)).count();
                ui.colored_label(secondary, format!("Showing {} of {}  ·  Needs attention  {}", rows.len(), self.rows.len(), pending));
            }
            egui::ScrollArea::vertical().show(ui, |ui| {
                for row in rows {
                    ui.separator();
                    ui.add_space(5.0);
                    ui.horizontal_wrapped(|ui| {
                        ui.label(RichText::new(row.label()).color(accent));
                        ui.colored_label(secondary, &row.project);
                    });
                    ui.label(RichText::new(&row.name).size(16.0).strong());
                    ui.add_space(5.0);
                }
            });
        });
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let rows = serde_json::from_reader(std::io::stdin().lock())?;
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_inner_size([630.0, 740.0])
            .with_min_inner_size([360.0, 300.0]),
        ..Default::default()
    };
    eframe::run_native("Elpis · Checkpoints", options, Box::new(move |cc| {
        cc.egui_ctx.set_visuals(egui::Visuals::dark());
        Ok(Box::new(Roadmap { rows, ..Default::default() }))
    }))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn closing_a_chat_never_verifies_work() {
        let row: Checkpoint = serde_json::from_str(r#"{"name":"Review release","status":"idle"}"#).unwrap();
        assert_eq!(row.label(), "Needs review");
        assert!(!row.matches("", true));
    }
    #[test]
    fn waiting_filter_and_search_compose() {
        let row = Checkpoint { project: "Alpha".into(), name: "Clear chat".into(), status: "waiting".into() };
        assert!(row.matches("alpha", true));
        assert!(row.matches("chat", true));
        assert!(!row.matches("beta", true));
    }
}
