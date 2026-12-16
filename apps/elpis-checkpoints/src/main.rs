//! Native, read-only view of the coordinator's project snapshot. No agent or network access.
mod drawing;

use eframe::egui::{self, Color32, RichText};
use serde::Deserialize;

const CANVAS: Color32 = Color32::from_rgb(24, 28, 38);
const TEXT: Color32 = Color32::from_rgb(232, 236, 247);
const MUTED: Color32 = Color32::from_rgb(168, 179, 201);
const ACCENT: Color32 = Color32::from_rgb(164, 191, 251);
const LINE: Color32 = Color32::from_rgb(57, 65, 81);

// Keep urgent work above idle conversations, as in Workflows → Roadmap.
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, Ord, PartialEq, PartialOrd)]
#[serde(rename_all = "lowercase")]
enum Status {
    Waiting,
    Error,
    Plan,
    Working,
    Unread,
    Idle,
    #[default]
    #[serde(other)]
    Unknown,
}

impl Status {
    fn label(self) -> (&'static str, Color32) {
        match self {
            Self::Waiting => ("Needs you", Color32::from_rgb(250, 198, 111)),
            Self::Error => ("Blocked", Color32::from_rgb(255, 139, 151)),
            Self::Working => ("In progress", ACCENT),
            Self::Plan => ("Review plan", Color32::from_rgb(201, 174, 255)),
            Self::Unread => ("New reply", ACCENT),
            Self::Idle => ("Needs review", MUTED),
            Self::Unknown => ("Status unavailable", MUTED),
        }
    }

    fn needs_attention(self) -> bool {
        matches!(self, Self::Waiting | Self::Error | Self::Plan)
    }
}

#[derive(Deserialize)]
struct Checkpoint {
    name: String,
    #[serde(default)]
    project: String,
    #[serde(default)]
    status: Status,
}

impl Checkpoint {
    fn matches(&self, query: &str, attention: bool) -> bool {
        (!attention || self.status.needs_attention())
            && (query.is_empty()
                || self.name.to_lowercase().contains(query)
                || self.project.to_lowercase().contains(query))
    }

    fn show(&self, ui: &mut egui::Ui) {
        let (label, color) = self.status.label();
        ui.add_space(9.0);
        ui.horizontal_top(|ui| {
            let (mark, _) = ui.allocate_exact_size(egui::vec2(17.0, 20.0), egui::Sense::hover());
            ui.painter().circle_stroke(mark.center(), 5.0, (1.5, color));
            if self.status.needs_attention() || self.status == Status::Working {
                ui.painter().circle_filled(mark.center(), 2.0, color);
            }
            ui.vertical(|ui| {
                ui.label(egui::RichText::new(&self.name).color(TEXT).size(16.0).strong());
                ui.horizontal_wrapped(|ui| {
                    ui.label(RichText::new(label).color(color).size(14.0));
                    if !self.project.is_empty() {
                        ui.colored_label(LINE, " / ");
                        ui.label(RichText::new(&self.project).color(MUTED).size(14.0));
                    }
                });
            });
        });
        ui.add_space(9.0);
        let edge = ui.available_rect_before_wrap();
        ui.painter().hline(edge.x_range(), edge.top(), (1.0, LINE));
    }
}

#[derive(Default)]
struct Roadmap {
    rows: Vec<Checkpoint>,
    filter: String,
    attention: bool,
}

impl Roadmap {
    fn new(mut rows: Vec<Checkpoint>) -> Self {
        // Stable ties retain the desktop's newest-first order, even across pages.
        rows.sort_by_key(|row| row.status);
        Self { rows, ..Self::default() }
    }

    fn controls(&mut self, ui: &mut egui::Ui) {
        let count = self.rows.iter().filter(|row| row.status.needs_attention()).count();
        let narrow = ui.available_width() < 445.0;
        ui.horizontal_wrapped(|ui| {
            let width = if narrow { ui.available_width() } else { ui.available_width() - 165.0 };
            let search = ui.add_sized(
                [width, 32.0],
                egui::TextEdit::singleline(&mut self.filter)
                    .font(egui::FontId::proportional(15.0))
                    .hint_text("Find a project or chat"),
            );
            if ui.input(|input| input.modifiers.command && input.key_pressed(egui::Key::F)) {
                search.request_focus();
            }
            let toggle = egui::Button::new(format!("Needs attention  {count}"))
                .min_size(egui::vec2(152.0, 32.0))
                .selected(self.attention);
            if ui.add(toggle).clicked() {
                self.attention = !self.attention;
            }
        });
        if ui.input(|input| input.key_pressed(egui::Key::Escape)) {
            self.filter.clear();
            self.attention = false;
        }
    }
}

impl eframe::App for Roadmap {
    fn ui(&mut self, ui: &mut egui::Ui, _: &mut eframe::Frame) {
        let frame = egui::Frame::new().fill(CANVAS).inner_margin(20);
        egui::CentralPanel::default().frame(frame).show(ui, |ui| {
            ui.label(RichText::new("Elpis   /   Project snapshot").color(ACCENT).size(14.0));
            ui.add_space(3.0);
            ui.heading(RichText::new("Checkpoints").strong().size(25.0).color(TEXT));
            ui.add_space(13.0);
            self.controls(ui);
            ui.add_space(11.0);

            let query = self.filter.trim().to_lowercase();
            let rows: Vec<_> = self.rows.iter().filter(|r| r.matches(&query, self.attention)).collect();
            if self.rows.is_empty() {
                ui.colored_label(MUTED, "No project chats in this snapshot.");
            } else if rows.is_empty() {
                ui.colored_label(MUTED, "No matches. Press Escape to clear filters.");
            } else {
                let active = rows.iter().filter(|r| r.status == Status::Working).count();
                ui.colored_label(MUTED, format!("Showing {} of {}    ·    {active} in progress", rows.len(), self.rows.len()));
            }
            ui.add_space(5.0);
            egui::ScrollArea::vertical().auto_shrink([false, false]).show(ui, |ui| {
                for row in rows {
                    row.show(ui);
                }
            });
        });
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args_os().skip(1);
    if args.next().is_some_and(|arg| arg == "--drawing-roundtrip") {
        return drawing::roundtrip(args.collect());
    }
    let rows = serde_json::from_reader(std::io::stdin().lock())?;
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_inner_size([630.0, 740.0])
            .with_min_inner_size([360.0, 300.0]),
        ..Default::default()
    };
    eframe::run_native("Elpis · Checkpoints", options, Box::new(move |cc| {
        cc.egui_ctx.set_visuals(egui::Visuals::dark());
        Ok(Box::new(Roadmap::new(rows)))
    }))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn closing_a_chat_never_verifies_work() {
        let row: Checkpoint = serde_json::from_str(r#"{"name":"Review release","status":"idle"}"#).unwrap();
        assert_eq!(row.status.label().0, "Needs review");
        assert!(!row.matches("", true));
    }

    #[test]
    fn waiting_filter_and_search_compose() {
        let row = Checkpoint { project: "Alpha".into(), name: "Clear chat".into(), status: Status::Waiting };
        assert!(row.matches("alpha", true));
        assert!(row.matches("chat", true));
        assert!(!row.matches("beta", true));
    }

    #[test]
    fn decisions_lead_the_snapshot_and_ties_retain_recency() {
        let rows = serde_json::from_str(r#"[
            {"name":"Finished reply","status":"idle"},
            {"name":"Routine reply","status":"unread"},
            {"name":"Review design","status":"plan"},
            {"name":"Current work","status":"working"},
            {"name":"Waiting for a choice","status":"waiting"},
            {"name":"Newer failure","status":"error"},
            {"name":"Older failure","status":"error"},
            {"name":"Disconnected","status":"unrecognized"}
        ]"#).unwrap();
        let board = Roadmap::new(rows);
        let visible: Vec<_> = board.rows.iter().filter(|r| r.matches("", true)).map(|r| r.name.as_str()).collect();
        assert_eq!(visible, ["Waiting for a choice", "Newer failure", "Older failure", "Review design"]);
        assert_eq!(board.rows[4].status, Status::Working);
        assert_eq!(board.rows[5].status.label().0, "New reply");
        assert_eq!(board.rows[7].status.label().0, "Status unavailable");
    }
}
