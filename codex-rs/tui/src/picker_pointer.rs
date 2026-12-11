//! Visible picker rows own their pointer targets. An action needs a press and release on
//! the same painted item; a drag or a changed result list must not confirm another item.
use crossterm::event::{MouseButton, MouseEvent, MouseEventKind};
use ratatui::layout::{Position, Rect};
use std::cell::RefCell;

pub(crate) enum PointerAction<K> {
    Handled,
    Activate(K),
    Up,
    Down,
}
#[derive(Debug)]
pub(crate) struct PickerPointer<K> {
    pub(crate) rows: RefCell<Vec<(Rect, K)>>,
    pressed: Option<K>,
}
impl<K> Default for PickerPointer<K> {
    fn default() -> Self {
        Self {
            rows: RefCell::default(),
            pressed: None,
        }
    }
}
impl<K: Clone + Eq> PickerPointer<K> {
    pub(crate) fn retain_targets(&mut self, unchanged: impl Fn(&K) -> bool) {
        self.rows.get_mut().retain(|(_, key)| unchanged(key));
        if self.pressed.as_ref().is_some_and(|key| !unchanged(key)) {
            self.cancel();
        }
    }

    pub(crate) fn cancel(&mut self) {
        self.pressed = None;
    }
    pub(crate) fn event(&mut self, event: MouseEvent) -> Option<PointerAction<K>> {
        if !event.modifiers.is_empty() {
            self.cancel();
            return None;
        }
        let point = Position::new(event.column, event.row);
        let target = self
            .rows
            .borrow()
            .iter()
            .find(|(r, _)| r.contains(point))
            .map(|(_, k)| k.clone());
        match event.kind {
            MouseEventKind::Down(MouseButton::Left) => {
                self.pressed = target;
                self.pressed.as_ref().map(|_| PointerAction::Handled)
            }
            MouseEventKind::Drag(MouseButton::Left) if self.pressed.is_some() => {
                self.cancel();
                Some(PointerAction::Handled)
            }
            MouseEventKind::Up(MouseButton::Left) => {
                let previous = self.pressed.take()?;
                Some(if target.as_ref() == Some(&previous) {
                    PointerAction::Activate(previous)
                } else {
                    PointerAction::Handled
                })
            }
            MouseEventKind::ScrollUp if target.is_some() => Some(PointerAction::Up),
            MouseEventKind::ScrollDown if target.is_some() => Some(PointerAction::Down),
            _ => None,
        }
    }
}
