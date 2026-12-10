//! Dispatch clipboard key actions in order and apply completions to their selection owner.

use super::*;
use crate::chatwidget::KeyEventAction;
use crate::clipboard_copy::CopyFormat;

impl App {
    pub(super) fn handle_clipboard_key_action(
        &mut self,
        tui: &mut tui::Tui,
        action: KeyEventAction,
    ) {
        match action {
            KeyEventAction::None => {}
            KeyEventAction::CopyLastResponse(text) => {
                let result = tui
                    .clipboard
                    .copy(text, CopyFormat::Markdown, tui.frame_requester());
                self.chat_widget.show_copy_result("last message", result);
            }
            KeyEventAction::PasteImage => {
                // Finish paste before the next key, but never wait on the copy worker's lock.
                if tui.clipboard.is_busy() {
                    self.chat_widget.add_info_message(
                        "Clipboard busy; try image paste after it finishes".into(),
                        /*hint*/ None,
                    );
                } else if !self.chat_widget.paste_image() {
                    self.start_key_paste(tui);
                }
            }
        }
    }

    pub(super) fn finish_clipboard(&mut self, tui: &mut tui::Tui, event: &TuiEvent) {
        let current = tui.is_owned_screen() && self.overlay.is_none();
        let composer_current = self.overlay.is_none()
            && self.chat_widget.no_modal_or_popup_active()
            && !matches!(event, TuiEvent::FocusLost | TuiEvent::Resume);
        if let Some(completion) = tui.clipboard.poll() {
            if let Some(characters) = self
                .chat_widget
                .finish_clipboard(completion, composer_current)
            {
                if current {
                    self.transcript_view
                        .show_copy_feedback(&completion.1, characters);
                } else {
                    self.chat_widget.show_clipboard_flash(&completion.1);
                }
            }
            let follow =
                self.transcript_view
                    .finish_copy(&self.transcript_cells, completion, current);
            if follow == Some(true) {
                if self.backtrack.overlay_preview_active {
                    self.close_transcript_overlay(tui);
                }
                self.transcript_view.jump_to_latest();
            }
        }
        if !current || matches!(event, TuiEvent::FocusLost | TuiEvent::Resume) {
            self.transcript_view.cancel_primary();
        }
    }
}
