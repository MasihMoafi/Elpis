//! Native chat view. The coordinator owns all conversation and transport state.
mod map;
mod navigation;
pub use map::{Map, permission};

use crate::chat_state::{Chat, ChatState};
use eframe::egui::{
    self, Align, Button, Color32, Event, Frame, Id, ImeEvent, Key, Label, Layout, Margin,
    Modifiers, RichText, ScrollArea, Ui, vec2,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Surface {
    Chat,
    Map,
    Draw,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action {
    ShowChat,
    ShowMap,
    ShowDraw,
    Browser,
}

struct Theme {
    canvas: Color32,
    sidebar: Color32,
    surface: Color32,
    card: Color32,
    ink: Color32,
    muted: Color32,
    edge: Color32,
    accent_text: Color32,
    error: Color32,
}

const AMBER: Color32 = Color32::from_rgb(242, 169, 59);

impl Theme {
    // Desktop foundation.css, default amber theme.
    fn new(ui: &Ui) -> Self {
        let tone = |dark, light| if ui.visuals().dark_mode { dark } else { light };
        let rgb = Color32::from_rgb;
        Self {
            canvas: tone(rgb(10, 11, 13), rgb(251, 251, 250)),
            sidebar: tone(rgb(13, 14, 17), rgb(242, 242, 241)),
            surface: tone(rgb(23, 25, 29), Color32::WHITE),
            card: tone(rgb(17, 19, 23), Color32::WHITE),
            ink: tone(rgb(230, 224, 211), rgb(37, 37, 36)),
            muted: tone(rgb(156, 149, 135), rgb(99, 99, 97)),
            edge: tone(rgb(58, 57, 55), rgb(224, 224, 222)),
            accent_text: tone(AMBER, rgb(137, 79, 0)),
            error: tone(rgb(255, 119, 135), rgb(181, 16, 46)),
        }
    }
}

pub fn render(ui: &mut Ui, state: &mut ChatState, surface: Surface) -> Option<Action> {
    let theme = Theme::new(ui);
    ui.visuals_mut().override_text_color = Some(theme.ink);
    let (action, refocus) = navigation::render(ui, state, surface, &theme);
    if surface != Surface::Chat {
        return action;
    }
    let chat = state.chats.get(state.selected)?;
    let editor = Id::unique(("draft", &chat.id));
    let last = Id::unique("last-chat-editor");
    let leaving = matches!(action, Some(Action::ShowDraw | Action::ShowMap));
    if leaving || refocus {
        // Never interpret the key that activated navigation as a submit.
        ui.memory_mut(|memory| memory.surrender_focus(editor));
    }
    let switched =
        !leaving && (refocus || ui.data_mut(|data| data.get_temp::<Id>(last) != Some(editor)));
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
                    RichText::new(state.mode.label())
                        .size(12.0)
                        .color(theme.accent_text),
                );
                ui.separator();
                ui.add(Label::new(RichText::new(&chat.title).size(14.0).strong()).truncate())
                    .on_hover_text(&chat.title);
                if let Some(pair)=&chat.pair
                    && let Some(other)=state.chats.iter().find(|other|other.id==pair.peer)
                {
                    ui.separator();
                    ui.add(Label::new(RichText::new(format!("Paired with {}",other.title)).size(13.0).color(theme.accent_text)).truncate())
                    .on_hover_text("Ask this agent to send a note or check its inbox. Open Map to read the exchange.");
                }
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

    // TextEdit drops focus on an outside click, including the click that selected this chat.
    if switched {
        ui.data_mut(|data| data.insert_temp(last, editor));
        ui.memory_mut(|memory| memory.request_focus(editor));
        ui.ctx().request_repaint();
    }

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
    action
}

fn column(ui: &mut Ui, contents: impl FnOnce(&mut Ui)) {
    let rect = ui.available_rect_before_wrap();
    let inset = ((rect.width() - 736.0) * 0.5).max(16.0);
    let bounds = rect.shrink2(vec2(inset, 0.0));
    ui.scope_builder(egui::UiBuilder::new().max_rect(bounds), |ui| {
        ui.set_width(bounds.width());
        contents(ui);
    });
}

fn transcript(ui: &mut Ui, chat: &Chat, theme: &Theme) {
    ui.add_space(32.0);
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
                        .fill(theme.card)
                        .stroke((1.0, theme.edge))
                        .corner_radius(10)
                        .inner_margin(Margin::symmetric(13, 11))
                        .show(ui, |ui| {
                            ui.set_max_width(ui.available_width() * 0.7);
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
        ui.add_space(28.0);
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
        let status = match (stopping, chat.progress.as_deref(), busy) {
            (true, _, _) => "Stopping…",
            (_, Some(progress), _) => progress,
            (_, _, true) => "Working",
            _ => return,
        };
        ui.add(Label::new(RichText::new(status).size(13.0).color(theme.accent_text)).truncate())
            .on_hover_text(status);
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
