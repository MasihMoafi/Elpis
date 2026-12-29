use super::{AMBER, Action, Surface, Theme};
use crate::chat_state::ChatState;
use eframe::egui::{self, Button, Event, Frame, Id, Key, RichText, ScrollArea, Ui};

const ROW: f32 = 34.0;
const CHAT_KEYS: [Key; 9] = [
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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Request {
    NewChat,
    Map,
    Pair,
    Select(usize),
    Draw,
    Browser,
}

fn shortcut(events: &mut Vec<Event>, chat_count: usize) -> Option<Request> {
    let mut request = None;
    events.retain(|event| {
        let Event::Key {
            key,
            physical_key,
            pressed: true,
            modifiers,
            repeat,
        } = event
        else {
            return true;
        };
        if !modifiers.ctrl || modifiers.alt || modifiers.mac_cmd {
            return true;
        }
        let key = physical_key.unwrap_or(*key);
        let target = match (modifiers.shift, key) {
            (true, Key::M) => Request::Map,
            (true, Key::P) => Request::Pair,
            (true, Key::D) => Request::Draw,
            (true, Key::B) => Request::Browser,
            (false, Key::N) => Request::NewChat,
            (false, key) => {
                let Some(i) = CHAT_KEYS.iter().position(|&k| k == key) else {
                    return true;
                };
                if i >= chat_count {
                    return true;
                }
                Request::Select(i)
            }
            _ => return true,
        };
        if !repeat {
            request = Some(target);
        }
        false
    });
    request
}

/// The second result requests editor focus, even when re-opening the same conversation.
pub(super) fn render(
    ui: &mut Ui,
    state: &mut ChatState,
    surface: Surface,
    theme: &Theme,
) -> (Option<Action>, bool) {
    // A board save can veto navigation. Apply the intent only once the owner opens Chat.
    let pending = Id::unique("pending-chat-navigation");
    let accepted = ui
        .data_mut(|data| data.remove_temp::<Option<Request>>(pending))
        .flatten();
    let mut request = ui.input_mut(|input| shortcut(&mut input.events, state.chats.len()));
    let pairs = state.mode == crate::session::Mode::Fx;
    let compact = ui.available_width() < 680.0;
    let panel = if compact {
        egui::Panel::top("chat-strip").exact_size(ROW + 24.0)
    } else {
        egui::Panel::left("chats").exact_size((ui.available_width() * 0.24).clamp(204.0, 272.0))
    };
    panel
        .resizable(false)
        .frame(Frame::new().fill(theme.sidebar).inner_margin(12))
        .show(ui, |ui| {
            ui.spacing_mut().item_spacing.y = 4.0;
            ui.spacing_mut().button_padding.x = 10.0;
            let mut contents = |ui: &mut Ui| {
                if !compact {
                    ui.label(RichText::new("Elpis").size(21.0).strong());
                    ui.add_space(16.0);
                }
                let mut new = Button::new(RichText::new("New chat").size(14.0))
                    .fill(theme.surface)
                    .stroke((1.0, theme.edge))
                    .corner_radius(7);
                let width = if compact {
                    88.0
                } else {
                    new = new.shortcut_text("Ctrl+N");
                    ui.available_width()
                };
                if row_button(ui, width, new, theme)
                    .on_hover_text("New chat (Ctrl+N)")
                    .clicked()
                {
                    request = Some(Request::NewChat);
                }
                if compact {
                    tools(ui, surface, theme, compact, pairs, &mut request);
                    ui.separator();
                } else {
                    ui.add_space(18.0);
                    ui.label(RichText::new("Chats").size(13.0).color(theme.accent_text));
                    ui.add_space(4.0);
                }
                if let Some(index) = chats(ui, state, surface, theme, compact) {
                    request = Some(Request::Select(index));
                }
                if !compact {
                    ui.add_space(4.0);
                    ui.separator();
                    tools(ui, surface, theme, compact, pairs, &mut request);
                }
            };
            if compact {
                ui.horizontal_centered(contents);
            } else {
                contents(ui);
            }
        });

    if surface == Surface::Chat {
        request = request.or(accepted);
    } else if (request == Some(Request::Draw) && surface == Surface::Draw)
        || (request == Some(Request::Map) && surface == Surface::Map)
    {
        request = Some(Request::Select(state.selected));
    }
    match request {
        Some(Request::Browser) => (Some(Action::Browser), surface == Surface::Chat),
        Some(Request::Draw) => (Some(Action::ShowDraw), false),
        Some(Request::Map) if pairs => (Some(Action::ShowMap), false),
        Some(Request::Map | Request::Pair) if !pairs => (None, false),
        Some(Request::Map) => (None, false),
        Some(Request::NewChat | Request::Select(_) | Request::Pair) if surface != Surface::Chat => {
            ui.data_mut(|data| data.insert_temp(pending, request));
            ui.ctx().request_repaint();
            (Some(Action::ShowChat), false)
        }
        Some(Request::Pair) => {
            state.new_pair();
            (None, true)
        }
        Some(Request::NewChat) => {
            state.new_chat();
            (None, true)
        }
        Some(Request::Select(index)) => {
            state.select(index);
            (None, true)
        }
        None => (None, false),
    }
}

fn chats(
    ui: &mut Ui,
    state: &ChatState,
    surface: Surface,
    theme: &Theme,
    compact: bool,
) -> Option<usize> {
    let scroll = if compact {
        ScrollArea::horizontal().min_scrolled_width(0.0)
    } else {
        // Keep both tools visible as the conversation list grows.
        ScrollArea::vertical().min_scrolled_height(0.0).max_height(
            (ui.available_height()
                - if state.mode == crate::session::Mode::Fx {
                    3.0 * ROW + 28.0
                } else {
                    2.0 * ROW + 24.0
                })
            .max(0.0),
        )
    };
    scroll
        .auto_shrink([false, false])
        .id_salt("chat-list")
        .show(ui, |ui| {
            let last = ui.scope_id().with("last-selection");
            let changed = ui.data_mut(|data| {
                let previous = data.get_temp::<(usize, Surface)>(last);
                data.insert_temp(last, (state.selected, surface));
                previous != Some((state.selected, surface))
            });
            let mut choice = None;
            for (i, chat) in state.chats.iter().enumerate() {
                let width = if compact { 156.0 } else { ui.available_width() };
                let selected = state.selected == i && surface == Surface::Chat;
                let row = Button::new(RichText::new(&chat.title).size(14.0))
                    .truncate()
                    .selected(selected)
                    .right_text(if chat.busy { "Working" } else { "" });
                let hint = if i < CHAT_KEYS.len() {
                    format!("{}  (Ctrl+{})", chat.title, i + 1)
                } else {
                    chat.title.clone()
                };
                let row = nav_row(row, selected, theme);
                let response = row_button(ui, width, row, theme).on_hover_text(hint);
                if (changed && state.selected == i) || response.gained_focus() {
                    response.scroll_to_me(None);
                }
                if response.clicked() {
                    choice = Some(i);
                }
            }
            choice
        })
        .inner
}

fn row_button(ui: &mut Ui, width: f32, button: Button<'_>, theme: &Theme) -> egui::Response {
    let response = ui.add_sized([width, ROW], button);
    // A selected row has a permanent outer stroke. Keep keyboard focus distinct inside it.
    if response.has_focus() {
        ui.painter().rect_stroke(
            response.rect.shrink(3.0),
            4,
            (1.0, theme.accent_text),
            egui::StrokeKind::Inside,
        );
    }
    response
}

fn nav_row<'a>(button: Button<'a>, selected: bool, theme: &Theme) -> Button<'a> {
    let button = button.corner_radius(7);
    if selected {
        button.fill(theme.surface).stroke((2.0, AMBER))
    } else {
        button.frame_when_inactive(false)
    }
}

fn tools(
    ui: &mut Ui,
    surface: Surface,
    theme: &Theme,
    compact: bool,
    pairs: bool,
    request: &mut Option<Request>,
) {
    for (label, keys, hint, width, target) in [
        (
            "Map",
            "Ctrl+Shift+M",
            "See paired agents and read their messages",
            54.0,
            Request::Map,
        ),
        (
            "Draw",
            "Ctrl+Shift+D",
            "Toggle drawing board",
            64.0,
            Request::Draw,
        ),
        (
            "Browser",
            "Ctrl+Shift+B",
            "Open a private browser window",
            80.0,
            Request::Browser,
        ),
    ] {
        if target == Request::Map && !pairs {
            continue;
        }
        let selected = matches!(
            (target, surface),
            (Request::Draw, Surface::Draw) | (Request::Map, Surface::Map)
        );
        let mut button = Button::new(RichText::new(label).size(14.0));
        let width = if compact {
            width
        } else {
            button = button.shortcut_text(keys);
            ui.available_width()
        };
        if target == Request::Draw || target == Request::Map {
            button = button.selected(selected);
        }
        if row_button(ui, width, nav_row(button, selected, theme), theme)
            .on_hover_text(format!("{hint} ({keys})"))
            .clicked()
        {
            *request = Some(target);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use egui::Modifiers;

    fn key(key: Key, modifiers: Modifiers, repeat: bool) -> Event {
        Event::Key {
            key,
            physical_key: None,
            pressed: true,
            repeat,
            modifiers,
        }
    }

    #[test]
    fn drawing_and_browser_shortcuts_do_not_repeat_or_reach_the_board() {
        let chord = Modifiers::CTRL | Modifiers::SHIFT;
        for (letter, target) in [(Key::D, Request::Draw), (Key::B, Request::Browser)] {
            let mut events = vec![key(letter, chord, false)];
            assert_eq!(shortcut(&mut events, 1), Some(target));
            assert!(events.is_empty());
            events.push(key(letter, chord, true));
            assert_eq!(shortcut(&mut events, 1), None);
            assert!(events.is_empty());
        }
    }

    #[test]
    fn navigation_leaves_text_editing_and_unassigned_keys_alone() {
        let mut events = vec![
            key(Key::D, Modifiers::CTRL, false),
            key(Key::B, Modifiers::NONE, false),
            key(Key::Num2, Modifiers::CTRL, false),
            key(Key::Enter, Modifiers::SHIFT, false),
        ];
        let original = events.clone();
        assert_eq!(shortcut(&mut events, 1), None);
        assert_eq!(events, original);
        assert_eq!(shortcut(&mut events, 2), Some(Request::Select(1)));
        assert_eq!(events.len(), 3);
    }
}
