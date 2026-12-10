//! Return-to-latest affordance in the owned transcript's existing composer gap.
//! The control is hidden whenever the current final transcript row is visible.
//! Rendering owns the hit rectangle; hidden controls never intercept pointer input.

use super::*;
use crossterm::event::MouseButton;
use crossterm::event::MouseEvent;
use crossterm::event::MouseEventKind;
use ratatui::layout::Position as ScreenPosition;
use ratatui::widgets::Paragraph;
use unicode_width::UnicodeWidthStr;

#[derive(Default)]
pub(super) struct FollowControl {
    area: Option<Rect>,
    pointer: Option<ScreenPosition>,
    prompt_area: Option<Rect>,
    pub(super) has_prompt: bool,
    pressed: Option<Rect>,
}

impl TranscriptView {
    pub(crate) fn render_follow_control(&mut self, area: Option<Rect>, buf: &mut Buffer) {
        let Some(area) = area.filter(|area| !area.is_empty()) else {
            self.follow_control = FollowControl::default();
            return;
        };
        let Some(label) = self.follow_control_label(area.width) else {
            self.follow_control = FollowControl::default();
            return;
        };
        let prompt_label = " My last message ";
        let prompt_width = prompt_label.width() as u16;
        let show_prompt = self.follow_control.has_prompt && area.width >= prompt_width + 5;
        let label = if show_prompt {
            self.follow_control_label(area.width - prompt_width - 1)
                .unwrap_or(label)
        } else {
            label
        };
        let width = label.width() as u16 + if show_prompt { prompt_width + 1 } else { 0 };
        let target = Rect::new(
            area.x + (area.width - width) / 2,
            area.y,
            label.width() as u16,
            /*height*/ 1,
        );
        let hovered = self
            .follow_control
            .pointer
            .is_some_and(|point| target.contains(point));
        self.follow_control.area = Some(target);
        let style =
            crate::style::user_message_style().fg(crate::style::user_message_accent_color());
        self.follow_control.prompt_area = show_prompt.then(|| {
            let rect = Rect::new(target.right() + 1, target.y, prompt_width, 1);
            let hovered = self
                .follow_control
                .pointer
                .is_some_and(|point| rect.contains(point));
            Paragraph::new(prompt_label)
                .style(if hovered {
                    style.reversed().bold()
                } else {
                    style
                })
                .render(rect, buf);
            rect
        });
        let style = if hovered {
            style.reversed().bold()
        } else {
            style
        };
        Paragraph::new(label).style(style).render(target, buf);
    }

    pub(super) fn follow_control_label(&self, width: u16) -> Option<&'static str> {
        if self.area.is_empty()
            || self.tail_visible
            || self.highlight.is_some()
            || self.selection.is_some()
            || self.is_search_editing()
        {
            return None;
        }
        let labels = if self.unseen_activity {
            [
                " New activity · ↓ Back to bottom · esc ",
                " New activity · ↓ Bottom ",
                " New · ↓ Bottom ",
                " ↓ Bottom ",
                " ↓ ",
            ]
        } else {
            [
                " ↓ Back to bottom · esc ",
                " ↓ Back to bottom ",
                " ↓ Bottom · esc ",
                " ↓ Bottom ",
                " ↓ ",
            ]
        };
        labels
            .into_iter()
            .find(|label| label.width() <= usize::from(width))
    }

    pub(super) fn handle_follow_control_mouse(
        &mut self,
        event: MouseEvent,
        cells: &[Arc<dyn HistoryCell>],
    ) -> Option<ViewAction> {
        let control = &mut self.follow_control;
        let area = control.area?;
        let point = ScreenPosition::new(event.column, event.row);
        let target = |point| {
            [Some(area), control.prompt_area]
                .into_iter()
                .flatten()
                .find(|rect| rect.contains(point))
        };
        let was_hovered = control.pointer.and_then(target);
        let hovered = target(point);
        control.pointer = Some(point);
        match event.kind {
            MouseEventKind::Down(MouseButton::Left) if hovered.is_some() => {
                control.pressed = hovered;
                Some(ViewAction::Changed)
            }
            MouseEventKind::Up(MouseButton::Left) if control.pressed.is_some() => {
                if control.pressed.take() == hovered {
                    if hovered == Some(area) {
                        self.jump_to_latest();
                    } else if let Some(index) = prompt_header::last_prompt(cells) {
                        self.jump_to_entry(cells, index);
                    }
                }
                Some(ViewAction::Changed)
            }
            MouseEventKind::Drag(MouseButton::Left) if control.pressed.is_some() => {
                Some(ViewAction::Changed)
            }
            MouseEventKind::Moved if hovered != was_hovered => Some(ViewAction::Changed),
            _ => None,
        }
    }
}

#[cfg(test)]
#[path = "follow_control_tests.rs"]
mod tests;
