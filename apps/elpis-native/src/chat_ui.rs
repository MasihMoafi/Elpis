//! Native chat view. The coordinator owns all conversation and transport state.
use crate::chat_state::{Chat, ChatState};
use eframe::egui::{
    self, Align, Button, Color32, Event, Frame, Id, ImeEvent, Key, Label, Layout, Margin,
    Modifiers, RichText, ScrollArea, Ui, vec2,
};

struct Theme {
    canvas: Color32,
    sidebar: Color32,
    surface: Color32,
    ink: Color32,
    muted: Color32,
    edge: Color32,
    accent_text: Color32,
    error: Color32,
}

const AMBER: Color32 = Color32::from_rgb(242, 169, 59);
const SHORTCUTS: [Key; 9] = [
    Key::Num1,
    Key::Num2,
    Key::Num3,
    Key::Num4,
    Key::Num5,
    Key::Num6,
    Key::Num7,
    Key::Num8,
    Key::Num9,
];

impl Theme {
    // Desktop foundation.css, default amber theme.
    fn new(ui: &Ui) -> Self {
        let tone = |dark, light| if ui.visuals().dark_mode { dark } else { light };
        let rgb = Color32::from_rgb;
        Self {
            canvas: tone(rgb(10, 11, 13), rgb(251, 251, 250)),
            sidebar: tone(rgb(13, 14, 17), rgb(242, 242, 241)),
            surface: tone(rgb(23, 25, 29), Color32::WHITE),
            ink: tone(rgb(230, 224, 211), rgb(37, 37, 36)),
            muted: tone(rgb(156, 149, 135), rgb(99, 99, 97)),
            edge: tone(rgb(58, 57, 55), rgb(224, 224, 222)),
            accent_text: tone(AMBER, rgb(137, 79, 0)),
            error: tone(rgb(255, 119, 135), rgb(181, 16, 46)),
        }
    }
}

pub fn render(ui: &mut Ui, state: &mut ChatState) {
    let theme = Theme::new(ui);
    ui.visuals_mut().override_text_color = Some(theme.ink);
    let mut shortcut = |key| ui.input_mut(|input| input.consume_key(Modifiers::CTRL, key));
    if shortcut(Key::Q) {
        ui.ctx().send_viewport_cmd(egui::ViewportCommand::Close);
    }
    if shortcut(Key::S) {
        state.dirty = true;
    }
    if shortcut(Key::N) {
        state.new_chat();
    }
    if let Some(index) = SHORTCUTS.into_iter().position(&mut shortcut) {
        state.select(index);
    }
    navigation(ui, state, &theme);
    let Some(chat) = state.chats.get(state.selected) else {
        return;
    };
    let editor = Id::unique(("draft", &chat.id));
    let last = Id::unique("last-chat-editor");
    let switched = ui.data_mut(|data| data.get_temp::<Id>(last) != Some(editor));
    if switched {
        ui.data_mut(|data| data.insert_temp(last, editor));
        ui.memory_mut(|memory| memory.request_focus(editor));
    }

    egui::Panel::top("heading")
        .exact_size(52.0)
        .resizable(false)
        .frame(
            Frame::new()
                .fill(theme.canvas)
                .inner_margin(Margin::symmetric(16, 14)),
        )
        .show(ui, |ui| {
            ui.horizontal(|ui| {
                ui.label(
                    RichText::new(&state.mode)
                        .size(12.0)
                        .color(theme.accent_text),
                );
                ui.separator();
                ui.add(Label::new(RichText::new(&chat.title).size(14.0).strong()).truncate())
                    .on_hover_text(&chat.title);
            });
        });

    let height = ui
        .data_mut(|data| data.get_temp::<f32>(editor.with("height")))
        .unwrap_or(40.0)
        .clamp(40.0, (ui.available_height() * 0.3).clamp(40.0, 144.0));
    egui::Panel::bottom("composer")
        .exact_size(height + 130.0)
        .resizable(false)
        .show_separator_line(false)
        .frame(Frame::new().fill(theme.canvas))
        .show(ui, |ui| {
            column(ui, |ui| composer(ui, state, editor, height, &theme))
        });

    egui::CentralPanel::default()
        .frame(Frame::new().fill(theme.canvas))
        .show(ui, |ui| {
            let chat = &state.chats[state.selected];
            ScrollArea::vertical()
                .id_salt(("history", &chat.id))
                .auto_shrink([false, false])
                .stick_to_bottom(true)
                .show(ui, |ui| column(ui, |ui| transcript(ui, chat, &theme)));
        });
}

fn column(ui: &mut Ui, contents: impl FnOnce(&mut Ui)) {
    let rect = ui.available_rect_before_wrap();
    let inset = ((rect.width() - 760.0) * 0.5).max(16.0);
    let bounds = rect.shrink2(vec2(inset, 0.0));
    ui.scope_builder(egui::UiBuilder::new().max_rect(bounds), |ui| {
        ui.set_width(bounds.width());
        contents(ui);
    });
}

fn navigation(ui: &mut Ui, state: &mut ChatState, theme: &Theme) {
    let compact = ui.available_width() < 680.0;
    let panel = if compact {
        egui::Panel::top("chat-strip").exact_size(58.0)
    } else {
        egui::Panel::left("chats").exact_size((ui.available_width() * 0.24).clamp(190.0, 272.0))
    };
    panel
        .resizable(false)
        .frame(Frame::new().fill(theme.sidebar).inner_margin(12))
        .show(ui, |ui| {
            let mut contents = |ui: &mut Ui| {
                if !compact {
                    ui.label(RichText::new("Elpis").size(21.0).strong());
                    ui.add_space(16.0);
                }
                let width = if compact { 92.0 } else { ui.available_width() };
                let mut new = Button::new(RichText::new("New chat").size(14.0))
                    .fill(theme.surface)
                    .stroke((1.0, theme.edge))
                    .corner_radius(7);
                if !compact {
                    new = new.shortcut_text("Ctrl+N");
                }
                if ui
                    .add_sized([width, 34.0], new)
                    .on_hover_text("New chat (Ctrl+N)")
                    .clicked()
                {
                    state.new_chat();
                }
                if !compact {
                    ui.add_space(18.0);
                    ui.label(RichText::new("Chats").size(13.0).color(theme.accent_text));
                    ui.add_space(4.0);
                }
                let scroll = if compact {
                    ScrollArea::horizontal()
                } else {
                    ScrollArea::vertical()
                };
                scroll.id_salt("chat-list").show(ui, |ui| {
                    let last = ui.id().with("last-selection");
                    let changed = ui.data_mut(|data| {
                        let previous = data.get_temp::<usize>(last);
                        data.insert_temp(last, state.selected);
                        previous != Some(state.selected)
                    });
                    let mut choice = None;
                    for (i, chat) in state.chats.iter().enumerate() {
                        let width = if compact { 152.0 } else { ui.available_width() };
                        let mut row = Button::new(RichText::new(&chat.title).size(14.0))
                            .truncate()
                            .corner_radius(7)
                            .right_text(if chat.busy { "Working" } else { "" });
                        if state.selected == i {
                            row = row.fill(theme.surface).stroke((2.0, AMBER));
                        } else {
                            row = row.frame_when_inactive(false);
                        }
                        let hint = if i < SHORTCUTS.len() {
                            format!("{}  (Ctrl+{})", chat.title, i + 1)
                        } else {
                            chat.title.clone()
                        };
                        let response = ui.add_sized([width, 34.0], row).on_hover_text(hint);
                        if changed && state.selected == i {
                            response.scroll_to_me(None);
                        }
                        if response.clicked() {
                            choice = Some(i);
                        }
                    }
                    if let Some(index) = choice {
                        state.select(index);
                    }
                });
            };
            if compact {
                ui.horizontal_centered(contents);
            } else {
                contents(ui);
            }
        });
}

fn transcript(ui: &mut Ui, chat: &Chat, theme: &Theme) {
    ui.add_space(20.0);
    if chat.messages.is_empty() && !chat.busy && chat.progress.is_none() {
        ui.add_space(ui.clip_rect().height() * 0.38);
        ui.vertical_centered(|ui| {
            ui.label(RichText::new("What would you like to work on?").size(21.0));
        });
    }
    for message in &chat.messages {
        let body = RichText::new(&message.text).size(14.0);
        if message.role == "user" {
            ui.horizontal(|ui| {
                ui.with_layout(Layout::right_to_left(Align::Min), |ui| {
                    let card = Frame::new()
                        .fill(theme.surface)
                        .corner_radius(7)
                        .inner_margin(Margin::symmetric(13, 11))
                        .show(ui, |ui| {
                            ui.set_max_width(ui.available_width() * 0.8);
                            ui.add(Label::new(body).selectable(true).wrap());
                        });
                    let rect = card.response.rect.shrink2(vec2(1.0, 5.0));
                    ui.painter()
                        .vline(rect.right(), rect.y_range(), (2.0, AMBER));
                });
            });
        } else {
            let color = match message.role.as_str() {
                "system" => theme.muted,
                "error" => theme.error,
                _ => theme.ink,
            };
            ui.add(Label::new(body.color(color)).selectable(true).wrap());
        }
        ui.add_space(24.0);
    }
}

// Use each key's own modifiers. A Shift release can arrive in the same frame as Enter.
fn take_enter(events: &mut Vec<Event>, composing: &mut bool) -> bool {
    let mut submit = false;
    let mut ime = *composing;
    events.retain(|event| {
        match event {
            Event::Ime(ImeEvent::Preedit { text, .. }) => {
                *composing = !text.is_empty();
                ime |= *composing;
            }
            Event::Ime(ImeEvent::Commit(_)) => {
                *composing = false;
                ime = true;
            }
            Event::Key {
                key: Key::Enter,
                pressed: true,
                modifiers,
                repeat,
                ..
            } if *modifiers == Modifiers::NONE => {
                submit |= !ime && !repeat;
                return false;
            }
            _ => {}
        }
        true
    });
    submit
}

fn composer(ui: &mut Ui, state: &mut ChatState, id: Id, height: f32, theme: &Theme) {
    let chat = &state.chats[state.selected];
    let busy = chat.busy;
    let stopping = state.stopping();
    let focused = ui.memory(|memory| memory.has_focus(id));
    let ime_id = id.with("composing");
    let mut composing = focused && ui.data_mut(|data| data.get_temp(ime_id).unwrap_or(false));
    let enter = focused && ui.input_mut(|input| take_enter(&mut input.events, &mut composing));
    ui.data_mut(|data| data.insert_temp(ime_id, composing));
    let mut stop = busy
        && !stopping
        && !composing
        && ui.input_mut(|input| input.consume_key(Modifiers::NONE, Key::Escape));
    let mut send = false;
    ui.spacing_mut().item_spacing.y = 0.0;
    ui.horizontal(|ui| {
        ui.set_min_height(20.0);
        if busy {
            let text = if stopping { "Stopping…" } else { "Working" };
            ui.label(RichText::new(text).size(13.0).color(theme.accent_text));
        }
        if !stopping && let Some(progress) = &chat.progress {
            ui.add(Label::new(RichText::new(progress).size(13.0).color(theme.muted)).truncate())
                .on_hover_text(progress);
        }
    });
    ui.add_space(18.0);
    let edge = if focused { AMBER } else { theme.edge };
    Frame::new()
        .fill(theme.surface)
        .stroke((1.0, edge))
        .corner_radius(10)
        .inner_margin(Margin::symmetric(20, 16))
        .show(ui, |ui| {
            ScrollArea::vertical()
                .id_salt(id)
                .min_scrolled_height(0.0)
                .max_height(height)
                .auto_shrink([false, false])
                .show(ui, |ui| {
                    let field = egui::TextEdit::multiline(&mut state.chats[state.selected].draft)
                        .id(id)
                        .frame(Frame::NONE)
                        .desired_rows(2)
                        .desired_width(f32::INFINITY)
                        .font(egui::FontId::proportional(14.0))
                        .hint_text("Message Elpis");
                    let response = ui
                        .add(field)
                        .on_hover_text("Enter to send · Shift+Enter for a new line");
                    state.dirty |= response.changed();
                    ui.data_mut(|data| data.insert_temp(id.with("height"), response.rect.height()));
                });
            ui.add_space(8.0);
            ui.horizontal(|ui| {
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                    let ready = state.can_send() && !composing;
                    let enabled = if busy {
                        state.connected && !stopping
                    } else {
                        ready
                    };
                    let reason = if !state.connected {
                        &state.status
                    } else if stopping {
                        "Stopping reply…"
                    } else if composing {
                        "Finish composing your text first"
                    } else if let Some(progress) = &state.chats[state.selected].progress {
                        progress
                    } else {
                        "Type a message first"
                    };
                    let action = if busy { "Stop" } else { "Send" };
                    let button =
                        Button::new(RichText::new(action).color(Color32::from_gray(20)).strong())
                            .fill(AMBER)
                            .corner_radius(7)
                            .min_size(vec2(68.0, 28.0));
                    let clicked = ui
                        .add_enabled(enabled, button)
                        .on_hover_text(if busy {
                            "Stop reply (Esc)"
                        } else {
                            "Send (Enter)"
                        })
                        .on_disabled_hover_text(reason)
                        .clicked();
                    stop |= busy && clicked;
                    send = ready && (clicked || enter);
                    let color = if state.connected {
                        theme.muted
                    } else {
                        theme.accent_text
                    };
                    ui.add(
                        Label::new(RichText::new(&state.status).color(color).size(13.0)).truncate(),
                    )
                    .on_hover_text(&state.status);
                });
            });
        });
    if stop {
        state.stop();
    } else if send {
        state.send();
    }
    if stop || send {
        ui.memory_mut(|memory| memory.request_focus(id));
        ui.ctx().request_repaint();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn enter(modifiers: Modifiers) -> Event {
        Event::Key {
            key: Key::Enter,
            physical_key: None,
            pressed: true,
            repeat: false,
            modifiers,
        }
    }

    #[test]
    fn only_plain_enter_submits_and_shift_enter_reaches_the_editor() {
        let mut events = vec![enter(Modifiers::SHIFT), enter(Modifiers::NONE)];
        assert!(take_enter(&mut events, &mut false));
        assert_eq!(events, vec![enter(Modifiers::SHIFT)]);
        assert!(!take_enter(&mut events, &mut false));
    }

    #[test]
    fn confirming_a_candidate_keeps_the_message_in_the_editor() {
        let mut composing = false;
        let mut events = vec![Event::Ime(ImeEvent::Preedit {
            text: "سلام".into(),
            active_range_chars: None,
        })];
        assert!(!take_enter(&mut events, &mut composing));
        assert!(composing);
        let commit = Event::Ime(ImeEvent::Commit("سلام".into()));
        let mut events = vec![commit.clone(), enter(Modifiers::NONE)];
        assert!(!take_enter(&mut events, &mut composing));
        assert_eq!(events, vec![commit]);
        assert!(!composing);
        assert!(take_enter(
            &mut vec![enter(Modifiers::NONE)],
            &mut composing
        ));
    }
}
