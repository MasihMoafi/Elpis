//! Verify provisional composer geometry while startup owns the terminal.

use super::*;

#[test]
fn owned_startup_keeps_the_live_bottom_geometry() {
    let mut pump = crate::startup_draft::tests::quiet_startup_test_pump();
    pump.bottom_pane.set_status_line_enabled(/*enabled*/ true);
    pump.bottom_pane
        .set_composer_text("first line\nsecond line".into(), Vec::new(), Vec::new());
    pump.bottom_pane.set_footer_hint_override(Some(vec![
        ("Waiting for startup".into(), String::new()),
        ("esc".into(), "cancel".into()),
    ]));
    let layout = OwnedStartupLayout::new(&pump);
    let area = Rect::new(
        /*x*/ 0, /*y*/ 0, /*width*/ 48, /*height*/ 16,
    );
    let mut buffer = Buffer::empty(area);
    layout.render(area, &mut buffer);
    let frame = (area.y..area.bottom())
        .map(|y| {
            (area.x..area.right())
                .map(|x| buffer[(x, y)].symbol())
                .collect::<String>()
        })
        .collect::<Vec<_>>()
        .join("\n");
    insta::assert_snapshot!(
        "owned_startup_layout",
        format!("cursor={:?}\n{frame}", layout.cursor_pos(area))
            .replace(crate::version::CODEX_CLI_VERSION, "<VERSION>")
            // Elpis: the header shows the Elpis release.
            .replace(crate::branding::ELPIS_VERSION, "<VERSION>")
    );
}

fn rendered(layout: &OwnedStartupLayout<'_>, area: Rect) -> Buffer {
    let mut buffer = Buffer::empty(area);
    layout.render(area, &mut buffer);
    buffer
}

fn row(buffer: &Buffer, y: u16, columns: std::ops::Range<u16>) -> String {
    columns.map(|x| buffer[(x, y)].symbol()).collect()
}

/// A slow start holds the same top-right Ledger column as the live screen, beside the composer.
#[test]
fn owned_startup_shows_the_ledger_column_beside_the_composer() {
    let pump = crate::startup_draft::tests::quiet_startup_test_pump();
    let layout = OwnedStartupLayout::new(&pump);
    let area = Rect::new(
        /*x*/ 0, /*y*/ 0, /*width*/ 120, /*height*/ 30,
    );
    let buffer = rendered(&layout, area);
    let ledger_width = crate::chatwidget::ledger_column_width(area.width);
    assert!(ledger_width > 0, "a 120-column terminal has the Ledger");
    let rule_x = area.width - ledger_width;
    let title_row = (0..area.height)
        .find(|&y| row(&buffer, y, rule_x + 1..area.width).contains("CONTEXT LEDGER"))
        .expect("the startup screen names the Ledger");
    let header_row = (0..area.height)
        .find(|&y| row(&buffer, y, 0..rule_x).contains(">_ Elpis"))
        .expect("the header stays");
    assert_eq!(title_row, 1, "the Ledger title stays below its switch");
    assert_eq!(
        header_row, 1,
        "the conversation header keeps its own margin"
    );
    for y in 0..area.height {
        assert_eq!(buffer[(rule_x, y)].symbol(), "│", "row {y}");
    }
    let composer_rows = |columns: std::ops::Range<u16>| {
        (0..area.height)
            .filter(|&y| row(&buffer, y, columns.clone()).contains("Ask Elpis"))
            .count()
    };
    assert_eq!(composer_rows(0..rule_x), 1);
    assert_eq!(composer_rows(rule_x..area.width), 0);
}

#[test]
fn owned_startup_ledger_keeps_the_switch_on_the_title_row_at_each_size() {
    let pump = crate::startup_draft::tests::quiet_startup_test_pump();
    let layout = OwnedStartupLayout::new(&pump);
    for width in [80, 120, 200] {
        for height in [0, 1, 2, 3, 6, 24, 40, 60] {
            let buffer = rendered(&layout, Rect::new(0, 0, width, height));
            let rule_x = width - crate::chatwidget::ledger_column_width(width);
            if height > 0 {
                assert_eq!(row(&buffer, 0, rule_x + 1..width).trim(), "");
            }
            if height > 1 {
                let title = row(&buffer, 1, rule_x + 1..width);
                assert!(title.contains("CONTEXT LEDGER  co"), "{title}");
                assert!(title.trim_end().ends_with("[━━━●] ON"), "{title}");
            }
            assert!((0..height).all(|y| !row(&buffer, y, rule_x..width).contains(['×', '╳'])));
        }
    }
}

#[test]
fn owned_startup_has_no_ledger_column_on_a_narrow_terminal() {
    let pump = crate::startup_draft::tests::quiet_startup_test_pump();
    let layout = OwnedStartupLayout::new(&pump);
    let area = Rect::new(
        /*x*/ 0, /*y*/ 0, /*width*/ 79, /*height*/ 30,
    );
    let buffer = rendered(&layout, area);
    assert!(
        (0..area.height).all(|y| !row(&buffer, y, 0..area.width).contains("CONTEXT LEDGER")),
        "below 80 columns the live Ledger is hidden too"
    );
}

#[tokio::test]
async fn owned_startup_ledger_uses_the_saved_width() -> anyhow::Result<()> {
    let home = tempfile::tempdir()?;
    std::fs::write(
        home.path().join("config.toml"),
        "[tui]\ncontext_ledger_width = 65\n",
    )?;
    let config = crate::legacy_core::config::ConfigBuilder::default()
        .codex_home(home.path().to_path_buf())
        .loader_overrides(
            crate::legacy_core::config::LoaderOverrides::without_managed_config_for_tests(),
        )
        .build()
        .await?;
    let settings = crate::test_support::client_settings(&config);
    let mut pump = crate::startup_draft::tests::quiet_startup_test_pump();
    pump.apply_settings(&settings, config.cwd.as_path());
    let layout = OwnedStartupLayout::new(&pump);
    let area = Rect::new(0, 0, 125, 40);
    let buffer = rendered(&layout, area);
    let title_row = (0..area.height)
        .find(|&y| row(&buffer, y, 60..125).contains("CONTEXT LEDGER"))
        .expect("the startup Ledger title");
    assert_eq!(buffer[(60, title_row)].symbol(), "│");
    Ok(())
}

#[test]
fn new_startup_decoration_tracks_draft_and_session_action() {
    let mut pump = crate::startup_draft::tests::quiet_startup_test_pump();
    pump.motion = crate::motion::MotionMode::Animated;
    let area = Rect::new(
        /*x*/ 0, /*y*/ 0, /*width*/ 140, /*height*/ 44,
    );
    let mut blossom_visible = Vec::new();
    for (draft, action, pending) in [
        ("", StartupDraftSessionAction::New, false),
        (" ", StartupDraftSessionAction::New, false),
        ("", StartupDraftSessionAction::New, false),
        ("", StartupDraftSessionAction::New, true),
        ("", StartupDraftSessionAction::Resume, false),
        ("", StartupDraftSessionAction::Fork, false),
        ("", StartupDraftSessionAction::NewWhileRunning, false),
    ] {
        pump.session_action = action;
        pump.submission_pending = pending;
        pump.bottom_pane
            .set_composer_text(draft.into(), Vec::new(), Vec::new());
        let layout = OwnedStartupLayout::new(&pump);
        let mut buffer = Buffer::empty(area);
        layout.render(area, &mut buffer);
        blossom_visible.push(buffer.content.iter().any(|cell| {
            cell.symbol()
                .chars()
                .any(|ch| ('\u{2801}'..='\u{28ff}').contains(&ch))
        }));
    }
    assert_eq!(
        blossom_visible,
        [true, true, true, false, false, false, true]
    );
}

#[tokio::test]
async fn configured_welcome_opt_out_disables_blossom_and_clicks() -> anyhow::Result<()> {
    use clap::Parser;
    use codex_config::LoaderOverrides;
    use crossterm::event::KeyModifiers;
    use crossterm::event::MouseButton;
    use crossterm::event::MouseEvent;
    use crossterm::event::MouseEventKind;
    let codex_home = tempfile::tempdir()?;
    let cli = crate::Cli::try_parse_from(["codex"])?;
    let area = Rect::new(
        /*x*/ 0, /*y*/ 0, /*width*/ 140, /*height*/ 44,
    );
    let click = MouseEvent {
        kind: MouseEventKind::Down(MouseButton::Left),
        column: (area.width - crate::chatwidget::ledger_column_width(area.width)) / 2,
        row: 22,
        modifiers: KeyModifiers::NONE,
    };
    for (settings, enabled) in [
        ("", false),
        ("[tui.effects]\nwelcome = true\n", true),
        (
            "[tui]\nanimations = false\n[tui.effects]\nwelcome = true\n",
            false,
        ),
        ("[tui]\nanimations = false\n", false),
        ("[tui.effects]\nwelcome = false\n", false),
        (
            "[tui]\nanimations = false\n[tui.effects]\nwelcome = false\n",
            false,
        ),
    ] {
        std::fs::write(codex_home.path().join("config.toml"), settings)?;
        let presentation = crate::startup_presentation::load(
            &cli,
            codex_home.path(),
            LoaderOverrides {
                ignore_project_config: true,
                ..LoaderOverrides::without_managed_config_for_tests()
            },
            Vec::new(),
            /*config_cwd*/ None,
            std::future::ready(Ok(crate::motion::MotionMode::Animated)),
        )
        .await?;
        let mut pump = crate::startup_draft::tests::quiet_startup_test_pump();
        // The provisional frame uses the bootstrap value; subsequent frames use effective config.
        pump.motion = presentation.screen.welcome_motion;
        for effective in [false, true] {
            if effective {
                pump.apply_settings(&presentation.local_settings, codex_home.path());
            }
            let mut buffer = Buffer::empty(area);
            OwnedStartupLayout::new(&pump).render(area, &mut buffer);
            let visible = buffer.content.iter().any(|cell| {
                cell.symbol()
                    .chars()
                    .any(|ch| ('\u{2801}'..='\u{28ff}').contains(&ch))
            });
            assert_eq!(
                visible, enabled,
                "settings: {settings}, effective: {effective}"
            );
            assert_eq!(pump.blossom.borrow_mut().handle_mouse(click), enabled);
        }
    }
    Ok(())
}
