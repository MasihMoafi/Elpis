//! Native chat view. The coordinator owns all conversation and transport state.
use crate::chat_state::ChatState;
use eframe::egui::{self, Color32, Frame, Id, Key, Label, Margin, Modifiers, RichText, ScrollArea};

struct Theme {
    canvas: Color32,
    surface: Color32,
    accent: Color32,
    ink: Color32,
    muted: Color32,
    edge: Color32,
}

impl Theme {
    fn new(ui: &egui::Ui) -> Self {
        let dark = ui.visuals().dark_mode;
        let tone = |night, day| if dark { night } else { day };
        Self {
            canvas: tone(Color32::from_rgb(10, 11, 13), Color32::from_rgb(250, 250, 250)),
            surface: tone(Color32::from_rgb(23, 25, 29), Color32::from_rgb(255, 255, 255)),
            accent: tone(Color32::from_rgb(246, 189, 84), Color32::from_rgb(144, 83, 0)),
            ink: tone(Color32::from_rgb(238, 240, 244), Color32::from_rgb(26, 28, 32)),
            muted: tone(Color32::from_rgb(165, 171, 181), Color32::from_rgb(94, 98, 106)),
            edge: tone(Color32::from_rgb(56, 59, 65), Color32::from_rgb(217, 220, 225)),
        }
    }
}

pub fn render(ui: &mut egui::Ui, state: &mut ChatState) {
    let theme = Theme::new(ui);
    ui.visuals_mut().override_text_color = Some(theme.ink);
    let mut choice = [Key::Num1, Key::Num2].into_iter().enumerate().find_map(|(i, key)| {
        ui.input_mut(|input| input.consume_key(Modifiers::CTRL, key)).then_some(i)
    });
    let width = (ui.available_width() * 0.24).clamp(112.0, 256.0);
    egui::Panel::left("chats")
        .exact_size(width)
        .resizable(false)
        .frame(Frame::new().fill(theme.surface).inner_margin(12))
        .show(ui, |ui| {
            ui.label(RichText::new("Elpis").size(21.0).strong());
            ui.add_space(16.0);
            ui.label(RichText::new("CHATS").monospace().size(12.0).color(theme.accent));
            ui.add_space(4.0);
            ScrollArea::vertical().show(ui, |ui| {
                for (i, chat) in state.chats.iter().enumerate() {
                    let title = if chat.busy {
                        format!("{} · Working", chat.title)
                    } else {
                        chat.title.clone()
                    };
                    let mut row = egui::Button::new(RichText::new(title).size(14.0))
                        .truncate()
                        .corner_radius(4)
                        .min_size(egui::vec2(ui.available_width(), 34.0));
                    if state.selected == i {
                        row = row.fill(theme.canvas).stroke((2.0, theme.accent));
                    } else {
                        row = row.frame_when_inactive(false);
                    }
                    let hint = if i < 2 {
                        format!("{}    Ctrl+{}", chat.title, i + 1)
                    } else {
                        chat.title.clone()
                    };
                    if ui.add(row).on_hover_text(hint).clicked() {
                        choice = Some(i);
                    }
                }
            });
        });

    if let Some(i) = choice.filter(|&i| i < state.chats.len()) {
        state.select(i);
    }
    let Some(chat) = state.chats.get(state.selected) else {
        egui::CentralPanel::default().show(ui, |ui| {
            ui.heading("No chat selected");
            ui.label(&state.mode);
            ui.label(&state.status);
        });
        return;
    };
    let editor = Id::new(("draft", &chat.id));
    let last = Id::new("last-chat-editor");
    if ui.data_mut(|data| data.get_temp::<Id>(last) != Some(editor)) || choice.is_some() {
        ui.data_mut(|data| data.insert_temp(last, editor));
        ui.memory_mut(|memory| memory.request_focus(editor));
    }
    let inset = ((ui.available_width() - 760.0) / 2.0).clamp(12.0, 126.0) as i8;
    egui::Panel::top("chat-heading")
        .exact_size(52.0)
        .resizable(false)
        .frame(Frame::new().fill(theme.canvas).inner_margin(Margin::symmetric(inset, 14)))
        .show(ui, |ui| {
            ui.horizontal(|ui| {
                ui.label(RichText::new(&state.mode).monospace().size(12.0).color(theme.accent));
                ui.separator();
                ui.add(Label::new(RichText::new(&chat.title).size(14.0).strong()).truncate())
                    .on_hover_text(&chat.title);
            });
        });

    egui::Panel::bottom("composer")
        .exact_size(144.0)
        .resizable(false)
        .show_separator_line(false)
        .frame(Frame::new().fill(theme.canvas).inner_margin(Margin::symmetric(inset, 12)))
        .show(ui, |ui| composer(ui, state, editor, &theme));

    egui::CentralPanel::default()
        .frame(Frame::new().fill(theme.canvas).inner_margin(Margin::symmetric(inset, 0)))
        .show(ui, |ui| {
            let Some(chat) = state.chats.get(state.selected) else { return };
            ScrollArea::vertical()
                .id_salt(("history", &chat.id))
                .auto_shrink([false, false])
                .stick_to_bottom(true)
                .show(ui, |ui| {
                    ui.add_space(16.0);
                    if chat.messages.is_empty() && !chat.busy {
                        ui.add_space(ui.available_height().clamp(0.0, 360.0) * 0.4);
                        ui.vertical_centered(|ui| {
                            ui.label(RichText::new("What would you like to work on?").size(21.0));
                        });
                    }
                    for message in &chat.messages {
                        let body = RichText::new(&message.text).size(14.0);
                        match message.role.as_str() {
                            "user" => {
                                ui.with_layout(egui::Layout::right_to_left(egui::Align::Min), |ui| {
                                    let card = Frame::new().fill(theme.surface).inner_margin(12)
                                        .show(ui, |ui| {
                                            ui.set_max_width(ui.available_width() * 0.8);
                                            ui.add(Label::new(body).selectable(true).wrap());
                                        });
                                    let rect = card.response.rect;
                                    ui.painter().vline(rect.right(), rect.y_range(), (2.0, theme.accent));
                                });
                            }
                            "system" => {
                                ui.add(Label::new(body.color(theme.muted)).selectable(true).wrap());
                            }
                            _ => {
                                ui.add(Label::new(body).selectable(true).wrap());
                            }
                        }
                        ui.add_space(16.0);
                    }
                    if chat.busy {
                        ui.horizontal(|ui| {
                            ui.add(egui::Spinner::new().size(14.0).color(theme.accent));
                            ui.colored_label(theme.muted, "Working");
                        });
                    }
                });
        });
}

fn composer(ui: &mut egui::Ui, state: &mut ChatState, id: Id, theme: &Theme) {
    let Some(chat) = state.chats.get_mut(state.selected) else { return };
    let focused = ui.memory(|memory| memory.has_focus(id));
    // consume_key ignores extra Shift, so leave Shift+Enter for the multiline editor.
    let enter = focused && ui.input_mut(|input| {
        input.modifiers == Modifiers::NONE && input.consume_key(Modifiers::NONE, Key::Enter)
    });
    let escape = chat.busy && ui.input_mut(|input| input.consume_key(Modifiers::NONE, Key::Escape));
    let edge = if focused { theme.accent } else { theme.edge };
    let mut send = false;
    let mut stop = escape;
    Frame::new().fill(theme.surface).stroke((1.0, edge)).inner_margin(12).show(ui, |ui| {
        ScrollArea::vertical().id_salt(id).max_height(66.0).show(ui, |ui| {
            let field = egui::TextEdit::multiline(&mut chat.draft)
                .id(id)
                .frame(Frame::NONE)
                .desired_rows(3)
                .desired_width(f32::INFINITY)
                .font(egui::FontId::proportional(14.0))
                .hint_text("Message Elpis");
            ui.add(field).on_hover_text("Enter to send · Shift+Enter for a new line");
        });
        ui.add_space(6.0);
        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
            let ready = state.connected && !chat.draft.trim().is_empty();
            let action = if chat.busy { "Stop" } else { "Send" };
            let button = egui::Button::new(RichText::new(action).color(theme.canvas).strong())
                .fill(theme.accent).min_size(egui::vec2(68.0, 28.0));
            let clicked = ui.add_enabled(chat.busy || ready, button)
                .on_hover_text(if chat.busy { "Stop reply (Esc)" } else { "Send (Enter)" })
                .on_disabled_hover_text(if state.connected { "Type a message first" } else { "Waiting for connection" })
                .clicked();
            if chat.busy {
                stop |= clicked;
            } else {
                send = ready && (clicked || enter);
            }
            let color = if state.connected { theme.muted } else { theme.accent };
            ui.add(Label::new(RichText::new(&state.status).color(color).size(13.0)).truncate())
                .on_hover_text(&state.status);
        });
    });
    if stop {
        state.stop();
    } else if send {
        state.send();
    }
    if stop || send {
        ui.memory_mut(|memory| memory.request_focus(id));
    }
}
