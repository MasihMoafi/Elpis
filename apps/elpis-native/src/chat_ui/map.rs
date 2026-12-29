//! One diagram for each user-created pair. The path opens the actual mailbox.
use super::{Action, Theme};
use crate::chat_state::{Chat, ChatState};
use crate::mail::{Mail, Note};
use crate::session::PeerPermission;
use eframe::egui::{
    self, Align, Button, Frame, Id, Key, Label, Layout, Margin, Modifiers, Rect, RichText,
    ScrollArea, Sense, Ui, pos2, vec2,
};

#[derive(Default)]
pub struct Map {
    open: Option<usize>,
}

fn title<'a>(state: &'a ChatState, id: &str) -> &'a str {
    state
        .chats
        .iter()
        .find(|chat| chat.id == id)
        .map_or("Unknown chat", |chat| &chat.title)
}

pub fn permission(ui: &mut Ui, state: &ChatState, question: &PeerPermission) -> Option<bool> {
    let from = title(state, &question.from);
    let to = title(state, &question.to);
    let theme = Theme::new(ui);
    let decision = egui::Modal::new(Id::unique(("peer-approval", question.turn)))
        .frame(
            Frame::new()
                .fill(theme.surface)
                .stroke((1.0, theme.edge))
                .corner_radius(12)
                .inner_margin(20),
        )
        .show(ui.ctx(), |ui| {
            ui.set_width(386.0);
            let heading = if question.text.is_some() {
                "Send a message?"
            } else {
                "Check the inbox?"
            };
            ui.label(RichText::new(heading).color(theme.ink).strong().size(19.0));
            ui.add_space(9.0);
            let description = if question.text.is_some() {
                format!("From {from} to {to}")
            } else {
                format!("{from} wants to read notes from {to}.")
            };
            ui.label(RichText::new(description).color(theme.ink).size(14.0));
            if let Some(body) = &question.text {
                ui.add_space(9.0);
                Frame::new()
                    .fill(theme.canvas)
                    .corner_radius(7)
                    .inner_margin(12)
                    .show(ui, |ui| {
                        ui.set_min_width(ui.available_width());
                        ScrollArea::vertical().max_height(115.0).show(ui, |ui| {
                            ui.add(
                                Label::new(RichText::new(body).color(theme.ink).size(15.0))
                                    .wrap()
                                    .selectable(true),
                            );
                        });
                    });
            }
            ui.add_space(18.0);
            let mut allow = None;
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                let ok = Button::new(
                    RichText::new("Allow once")
                        .color(egui::Color32::from_gray(20))
                        .strong()
                        .size(14.0),
                )
                .fill(super::AMBER)
                .corner_radius(7);
                if ui
                    .add_sized([116.0, 34.0], ok)
                    .on_hover_text("Ctrl+Shift+Y")
                    .clicked()
                    || ui.input_mut(|i| i.consume_key(Modifiers::CTRL | Modifiers::SHIFT, Key::Y))
                {
                    allow = Some(true);
                }
                let no = Button::new(RichText::new("Decline").color(theme.ink).size(14.0))
                    .fill(theme.surface)
                    .stroke((1.0, theme.edge))
                    .corner_radius(7);
                if ui.add_sized([88.0, 34.0], no).clicked() {
                    allow = Some(false);
                }
            });
            allow
        });
    decision
        .inner
        .or_else(|| decision.should_close().then_some(false))
}

impl Map {
    pub fn show(
        &mut self,
        ui: &mut Ui,
        state: &mut ChatState,
        mail: Option<&Mail>,
    ) -> Option<Action> {
        let theme = Theme::new(ui);
        let mut change = None;
        let mut create = false;
        let mut close = ui.input_mut(|i| i.consume_key(Modifiers::NONE, Key::Escape));
        let mut selected = None;
        egui::CentralPanel::default()
            .frame(Frame::new().fill(theme.canvas).inner_margin(Margin::symmetric(22, 16)))
            .show(ui, |ui| {
                ui.horizontal(|ui| {
                    ui.label(RichText::new("Agent map").strong().size(20.0));
                    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                        if ui.add_sized([100.0, 32.0], Button::new("Back to chat").corner_radius(7)).clicked() {
                            change = Some(Action::ShowChat);
                        }
                        let button = Button::new(RichText::new("New pair").strong().color(egui::Color32::from_gray(20)))
                            .fill(super::AMBER).corner_radius(7);
                        create = ui.add_sized([88.0, 32.0], button)
                            .on_hover_text("Create two linked chats under the selected conversation (Ctrl+Shift+P)").clicked();
                    });
                });
                ui.add_space(9.0);
                ui.separator();
                let mut pairs = Vec::new();
                for (index, chat) in state.chats.iter().enumerate() {
                    if let Some(pair) = &chat.pair
                        && let Some(other) = state.chats.iter().position(|c| c.id == pair.peer)
                        && index < other {
                        pairs.push((index, other, pair.parent.as_str()));
                    }
                }
                if pairs.is_empty() {
                    ui.add_space(60.0);
                    ui.vertical_centered(|ui| {
                        ui.heading("Let two agents compare notes");
                        ui.add_space(10.0);
                        ui.label("Choose New pair, then give each chat a task.");
                        ui.label("Only the two agents you pair can use their shared mailbox.");
                    });
                    return;
                }
                pairs.sort_by_key(|(a, b, _)| !(state.selected == *a || state.selected == *b));
                ScrollArea::vertical().auto_shrink([false,false]).id_salt("agent-map").show(ui,|ui| {
                    for (a, b, parent) in pairs {
                        let left = &state.chats[a];
                        let right = &state.chats[b];
                        let count = mail.map_or(0, |host| host.count(&left.id, &right.id));
                        ui.push_id(a, |ui| {
                            let open = self.open == Some(a);
                            match diagram(ui, &theme, title(state, parent), left, right, count, open) {
                                Some(Pick::Chat(id)) => selected=state.chats.iter().position(|c| c.id==id),
                                Some(Pick::Parent) => selected=state.chats.iter().position(|c| c.id==parent),
                                Some(Pick::Connection) => self.open = (!open).then_some(a),
                                None => {}
                            }
                            if self.open == Some(a) {
                                ui.horizontal(|ui| {
                                    ui.label(RichText::new("Messages").size(16.0).strong());
                                    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                                        close |= ui.add_sized([68.0,28.0], Button::new("Close").corner_radius(6)).clicked();
                                    });
                                });
                                if let Some(host) = mail {
                                    if count == 0 {
                                        ui.label("Ask one agent to send a note, then ask its partner to check the inbox.");
                                    }
                                    for note in host.messages(&left.id, &right.id) {
                                        note_row(ui, left, right, &note, &theme);
                                    }
                                } else {
                                    ui.label("Waiting for the mailbox.");
                                }
                            }
                            ui.add_space(12.0);
                            ui.separator();
                        });
                    }
                });
            });
        if close && self.open.take().is_none() {
            change = Some(Action::ShowChat);
        }
        if create {
            state.new_pair();
            change = Some(Action::ShowChat);
        } else if let Some(index) = selected {
            state.select(index);
            change = Some(Action::ShowChat);
        }
        change
    }
}

enum Pick<'a> {
    Chat(&'a str),
    Parent,
    Connection,
}

fn diagram<'a>(
    ui: &mut Ui,
    theme: &Theme,
    parent: &str,
    left: &'a Chat,
    right: &'a Chat,
    count: usize,
    open: bool,
) -> Option<Pick<'a>> {
    let width = ui.available_width();
    let (bounds, _) = ui.allocate_exact_size(vec2(width, 184.0), Sense::hover());
    let center = bounds.center().x;
    let y = bounds.top() + 129.0;
    let gap = (width * 0.31).clamp(128.0, 190.0);
    let card_width = ((width - gap) * 0.5).min(258.0);
    let node = |dir: f32| {
        Rect::from_center_size(
            pos2(center + dir * (gap + card_width) * 0.5, y),
            vec2(card_width, 60.0),
        )
    };
    let root = Rect::from_center_size(
        pos2(center, bounds.top() + 43.0),
        vec2(width.min(248.0), 42.0),
    );
    let a = node(-1.0);
    let b = node(1.0);
    let line = |p, q| {
        ui.painter().line_segment([p, q], (1.5, theme.edge));
    };
    let branch = pos2(center, root.bottom() + 17.0);
    line(root.center_bottom(), branch);
    for card in [a, b] {
        let elbow = pos2(card.center().x, branch.y);
        line(branch, elbow);
        line(elbow, card.center_top());
    }
    let mark = if count == 0 {
        theme.muted
    } else {
        theme.accent_text
    };
    ui.painter()
        .line_segment([a.right_center(), b.left_center()], (2.0, mark));
    let mut pick = None;
    if card(ui, root, parent, theme).clicked() {
        pick = Some(Pick::Parent);
    }
    for (rect, chat) in [(a, left), (b, right)] {
        if card(ui, rect, &chat.title, theme).clicked() {
            pick = Some(Pick::Chat(&chat.id));
        }
    }
    let caption = match count {
        0 => "No messages".to_owned(),
        1 => "1 message".into(),
        n => format!("{n} messages"),
    };
    let bridge = Rect::from_center_size(pos2(center, y), vec2(gap, 42.0));
    let hit = ui
        .interact(bridge, ui.scope_id().with("messages"), Sense::click())
        .on_hover_cursor(egui::CursorIcon::PointingHand)
        .on_hover_text("Inspect messages between these agents");
    hit.widget_info(|| egui::WidgetInfo::labeled(egui::Role::Button, true, &caption));
    let badge = Rect::from_center_size(bridge.center(), vec2(104.0, 34.0));
    let thickness = if hit.hovered() || hit.has_focus() || open {
        2.0
    } else {
        1.0
    };
    ui.painter().rect(
        badge,
        17,
        theme.surface,
        (thickness, mark),
        egui::StrokeKind::Inside,
    );
    ui.painter().text(
        badge.center(),
        egui::Align2::CENTER_CENTER,
        caption,
        egui::FontId::proportional(14.0),
        mark,
    );
    if hit.clicked() {
        return Some(Pick::Connection);
    }
    pick
}

fn card(ui: &mut Ui, rect: Rect, title: &str, theme: &Theme) -> egui::Response {
    ui.place(
        rect,
        Button::new(RichText::new(title).size(14.0))
            .truncate()
            .fill(theme.surface)
            .stroke((1.0, theme.edge))
            .corner_radius(8),
    )
    .on_hover_text(format!("Open {title}"))
}

fn note_row(ui: &mut Ui, left: &Chat, right: &Chat, note: &Note, theme: &Theme) {
    let (from, to) = if note.from == left.id {
        (left, right)
    } else {
        (right, left)
    };
    let status = if note.read { "Read" } else { "Sent" };
    let stamp = format!(
        "{:02}:{:02} UTC · {status}",
        (note.sent / 3600) % 24,
        (note.sent / 60) % 60
    );
    ui.add_space(7.0);
    Frame::new()
        .fill(theme.surface)
        .stroke((1.0, theme.edge))
        .corner_radius(8)
        .inner_margin(13)
        .show(ui, |ui| {
            ui.set_min_width(ui.available_width());
            ui.horizontal(|ui| {
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                    ui.label(RichText::new(stamp).size(12.0).color(theme.muted));
                    ui.with_layout(Layout::left_to_right(Align::Center), |ui| {
                        ui.add(
                            Label::new(
                                RichText::new(format!("{} to {}", from.title, to.title))
                                    .color(theme.accent_text)
                                    .strong(),
                            )
                            .truncate(),
                        );
                    });
                });
            });
            ui.add_space(5.0);
            ui.label(RichText::new(&note.text).size(15.0));
        });
}
