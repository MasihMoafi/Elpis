use super::*;
use pretty_assertions::assert_eq;

#[test]
fn policy_preserves_explicit_modes_and_terminal_ownership() {
    use VscodeDetection::Other;
    use VscodeDetection::Unknown;
    use VscodeDetection::VsCode;
    for (platform_default, ssh, wsl, vscode, expected) in [
        (true, false, false, Other, [false, true, true]),
        (false, false, false, Other, [false, true, false]),
        (true, true, false, Other, [false, false, false]),
        (true, false, false, VsCode, [false, false, false]),
        (true, false, true, Unknown, [false, true, false]),
        (true, false, true, Other, [false, true, true]),
    ] {
        let env = PasteEnvironment {
            primary: false,
            platform_default,
            ssh,
            wsl,
            vscode,
        };
        assert_eq!(
            [
                RightClickPaste::Off,
                RightClickPaste::On,
                RightClickPaste::Auto
            ]
            .map(|mode| env.allows(mode)),
            expected
        );
    }
}

#[tokio::test]
async fn pending_primary_paste_survives_release_but_not_other_input() {
    let mut app = crate::app::test_support::make_test_app().await;
    for (kind, keep) in [
        (MouseEventKind::Up(MouseButton::Middle), true),
        (MouseEventKind::Moved, true),
        (MouseEventKind::Down(MouseButton::Middle), true),
        (MouseEventKind::Down(MouseButton::Left), false),
        (MouseEventKind::Up(MouseButton::Right), false),
        (MouseEventKind::ScrollDown, false),
    ] {
        app.pending_right_click_paste = Some(PendingPaste {
            thread: None,
            draft: (String::new(), 0),
            source: PasteSource::Primary,
            by_key: false,
            _request: Arc::new(()),
        });
        app.invalidate_right_click_paste(&TuiEvent::Mouse(MouseEvent {
            kind,
            column: 0,
            row: 0,
            modifiers: crossterm::event::KeyModifiers::NONE,
        }));
        assert_eq!(app.pending_right_click_paste.is_some(), keep);
    }
}

#[tokio::test]
async fn inline_key_paste_keeps_terminal_mouse_policy_and_rejects_stale_input() -> Result<()> {
    let mut app = crate::app::test_support::make_test_app().await;
    let mut tui = crate::tui::test_support::make_test_tui()?;
    app.local_settings.tui.right_click_paste = RightClickPaste::Off;
    app.right_click_paste_environment = PasteEnvironment {
        primary: false,
        platform_default: true,
        ssh: false,
        wsl: false,
        vscode: VscodeDetection::Other,
    };
    assert!(!tui.is_owned_screen());
    assert!(
        app.right_click_paste_target(&tui, PasteSource::Clipboard, true)
            .is_some()
    );
    assert!(
        app.right_click_paste_target(&tui, PasteSource::Clipboard, false)
            .is_none()
    );
    app.right_click_paste_environment.ssh = true;
    assert!(
        app.right_click_paste_target(&tui, PasteSource::Clipboard, true)
            .is_none()
    );
    app.right_click_paste_environment.ssh = false;
    app.local_settings.tui.right_click_paste = RightClickPaste::On;
    tui.set_owned_screen(true)?;
    app.chat_widget.apply_external_edit("replace me".into());
    app.chat_widget
        .handle_key_event(crossterm::event::KeyEvent::new(
            crossterm::event::KeyCode::Char('a'),
            crossterm::event::KeyModifiers::CONTROL,
        ));
    assert!(
        app.right_click_paste_target(&tui, PasteSource::Clipboard, true)
            .is_some()
    );
    assert!(
        app.right_click_paste_target(&tui, PasteSource::Clipboard, false)
            .is_none()
    );
    tui.set_owned_screen(false)?;

    app.pending_right_click_paste = Some(PendingPaste {
        thread: None,
        draft: (String::new(), 0),
        source: PasteSource::Clipboard,
        by_key: true,
        _request: Arc::new(()),
    });
    let key = crossterm::event::KeyEvent::new_with_kind(
        crossterm::event::KeyCode::Char('v'),
        crossterm::event::KeyModifiers::CONTROL,
        crossterm::event::KeyEventKind::Release,
    );
    app.invalidate_right_click_paste(&TuiEvent::Key(key));
    assert!(app.pending_right_click_paste.is_some());
    app.invalidate_right_click_paste(&TuiEvent::Key(crossterm::event::KeyEvent::new(
        crossterm::event::KeyCode::Char('x'),
        crossterm::event::KeyModifiers::NONE,
    )));
    assert!(app.pending_right_click_paste.is_none());
    Ok(())
}
