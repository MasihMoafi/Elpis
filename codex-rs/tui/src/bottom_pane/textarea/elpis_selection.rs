//! Keyboard selection shares the composer's mouse-selection anchor and replacement behavior.
//! Ctrl+A selects the draft; Shift with movement selects characters, words, or line boundaries.

use super::*;

impl TextArea {
    pub(super) fn elpis_select(&mut self, event: KeyEvent) -> bool {
        if !matches!(event.kind, KeyEventKind::Press | KeyEventKind::Repeat) {
            return false;
        }
        let (code, modifiers) = crate::key_hint::normalize_key_parts(event.code, event.modifiers);
        if code == KeyCode::Char('a')
            && (modifiers == KeyModifiers::CONTROL
                || modifiers == (KeyModifiers::CONTROL | KeyModifiers::SHIFT))
        {
            self.mouse_selection = None;
            if !self.text.is_empty() {
                self.selection_jump(0);
                self.extend_selection(|textarea| textarea.selection_jump(textarea.text.len()));
            }
            return true;
        }
        if !modifiers.contains(KeyModifiers::SHIFT)
            || modifiers.intersects(KeyModifiers::SUPER | KeyModifiers::HYPER | KeyModifiers::META)
        {
            return false;
        }
        let by_word = modifiers.intersects(KeyModifiers::CONTROL | KeyModifiers::ALT);
        let whole_draft = modifiers.contains(KeyModifiers::CONTROL);
        match code {
            KeyCode::Left if by_word => self.extend_selection(|textarea| {
                textarea.selection_jump(textarea.beginning_of_previous_word());
            }),
            KeyCode::Right if by_word => self.extend_selection(|textarea| {
                textarea.selection_jump(textarea.end_of_next_word());
            }),
            KeyCode::Left => self.extend_selection(Self::move_cursor_left),
            KeyCode::Right => self.extend_selection(Self::move_cursor_right),
            KeyCode::Up => self.extend_selection(Self::move_cursor_up),
            KeyCode::Down => self.extend_selection(Self::move_cursor_down),
            KeyCode::Home if whole_draft => {
                self.extend_selection(|textarea| textarea.selection_jump(0))
            }
            KeyCode::End if whole_draft => {
                self.extend_selection(|textarea| textarea.selection_jump(textarea.text.len()))
            }
            KeyCode::Home => self.extend_selection(|textarea| {
                textarea.move_cursor_to_beginning_of_line(/*move_up_at_bol*/ false);
            }),
            KeyCode::End => self.extend_selection(|textarea| {
                textarea.move_cursor_to_end_of_line(/*move_down_at_eol*/ false);
            }),
            _ => return false,
        }
        true
    }

    fn selection_jump(&mut self, pos: usize) {
        self.cursor_pos = self.clamp_pos_to_nearest_boundary(pos);
        self.preferred_col = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;

    fn selected(textarea: &TextArea) -> Option<&str> {
        textarea
            .mouse_selection_range()
            .map(|range| &textarea.text()[range])
    }

    #[test]
    fn select_all_copies_complete_draft_and_typing_replaces_it() {
        for (code, modifiers) in [
            (KeyCode::Char('a'), KeyModifiers::CONTROL),
            (
                KeyCode::Char('A'),
                KeyModifiers::CONTROL | KeyModifiers::SHIFT,
            ),
            (KeyCode::Char('\u{1}'), KeyModifiers::NONE),
        ] {
            let mut textarea = TextArea::new();
            textarea.insert_str("first line\nsecond");
            textarea.input(KeyEvent::new(code, modifiers));
            assert_eq!(selected(&textarea), Some("first line\nsecond"));
            textarea.input(KeyEvent::new(KeyCode::Char('x'), KeyModifiers::NONE));
            assert_eq!(textarea.text(), "x");
            assert_eq!(selected(&textarea), None);
        }
    }

    #[test]
    fn configured_ctrl_a_binding_takes_precedence_over_select_all() {
        let mut textarea = TextArea::new();
        textarea.insert_str("hello");
        let mut keymap = (*RuntimeKeymap::defaults().editor).clone();
        keymap.move_line_start = vec![crate::key_hint::ctrl(KeyCode::Char('a'))];
        textarea.input_with_keymap(
            KeyEvent::new(KeyCode::Char('a'), KeyModifiers::CONTROL),
            &keymap,
        );
        assert_eq!(textarea.cursor(), 0);
        assert_eq!(selected(&textarea), None);
    }

    #[test]
    fn configured_shift_movement_takes_precedence_over_selection() {
        let mut textarea = TextArea::new();
        textarea.insert_str("hello world");
        let mut keymap = (*RuntimeKeymap::defaults().editor).clone();
        keymap.move_line_start = vec![crate::key_hint::KeyBinding::new(
            KeyCode::Left,
            KeyModifiers::CONTROL | KeyModifiers::SHIFT,
        )];
        textarea.input_with_keymap(
            KeyEvent::new(KeyCode::Left, KeyModifiers::CONTROL | KeyModifiers::SHIFT),
            &keymap,
        );
        assert_eq!(textarea.cursor(), 0);
        assert_eq!(selected(&textarea), None);
    }

    #[test]
    fn shift_arrows_keep_composer_elements_atomic() {
        let mut textarea = TextArea::new();
        textarea.insert_str("before ");
        textarea.insert_element("[pending]");
        textarea.input(KeyEvent::new(KeyCode::Left, KeyModifiers::SHIFT));
        assert_eq!(selected(&textarea), Some("[pending]"));
        textarea.input(KeyEvent::new(KeyCode::Delete, KeyModifiers::NONE));
        assert_eq!(textarea.text(), "before ");
        assert!(textarea.element_payloads().is_empty());
    }

    #[test]
    fn shift_arrows_extend_and_shrink_at_grapheme_boundaries() {
        let mut textarea = TextArea::new();
        textarea.insert_str("a👩‍💻b");
        textarea.input(KeyEvent::new(KeyCode::Left, KeyModifiers::SHIFT));
        assert_eq!(selected(&textarea), Some("b"));
        textarea.input(KeyEvent::new(KeyCode::Left, KeyModifiers::SHIFT));
        assert_eq!(selected(&textarea), Some("👩‍💻b"));
        textarea.input(KeyEvent::new(KeyCode::Right, KeyModifiers::SHIFT));
        assert_eq!(selected(&textarea), Some("b"));
        textarea.input(KeyEvent::new(KeyCode::Backspace, KeyModifiers::NONE));
        assert_eq!(textarea.text(), "a👩‍💻");
        assert_eq!(selected(&textarea), None);
    }

    #[test]
    fn word_and_line_selection_leave_unshifted_navigation_unchanged() {
        for modifier in [KeyModifiers::CONTROL, KeyModifiers::ALT] {
            let mut textarea = TextArea::new();
            textarea.insert_str("one two three");
            textarea.input(KeyEvent::new(KeyCode::Left, modifier | KeyModifiers::SHIFT));
            textarea.input(KeyEvent::new(KeyCode::Left, modifier | KeyModifiers::SHIFT));
            assert_eq!(selected(&textarea), Some("two three"));
            textarea.input(KeyEvent::new(KeyCode::Delete, KeyModifiers::NONE));
            assert_eq!(textarea.text(), "one ");
            textarea.input(KeyEvent::new(KeyCode::Left, modifier));
            assert_eq!(selected(&textarea), None);
        }
        let mut textarea = TextArea::new();
        textarea.insert_str("first\nsecond");
        textarea.input(KeyEvent::new(KeyCode::Home, KeyModifiers::SHIFT));
        assert_eq!(selected(&textarea), Some("second"));
        textarea.input(KeyEvent::new(
            KeyCode::Home,
            KeyModifiers::CONTROL | KeyModifiers::SHIFT,
        ));
        assert_eq!(selected(&textarea), Some("first\nsecond"));
        textarea.input(KeyEvent::new(KeyCode::Left, KeyModifiers::NONE));
        assert_eq!(selected(&textarea), None);
    }

    #[test]
    fn release_and_unrelated_super_shortcuts_do_not_select() {
        let mut textarea = TextArea::new();
        textarea.insert_str("draft");
        textarea.input(KeyEvent::new_with_kind(
            KeyCode::Char('a'),
            KeyModifiers::CONTROL,
            KeyEventKind::Release,
        ));
        textarea.input(KeyEvent::new(
            KeyCode::Left,
            KeyModifiers::SHIFT | KeyModifiers::SUPER,
        ));
        assert_eq!(selected(&textarea), None);
        assert_eq!(textarea.text(), "draft");
    }
}
