use super::*;
use crate::elpis_app_event::ElpisAppEvent;
use crate::legacy_core::smart_prune_log::PruneLogItem;
use crate::legacy_core::smart_prune_log::PruneLogRecord;

fn record(id: &str, turn: &str) -> PruneLogRecord {
    PruneLogRecord {
        attempt_id: id.to_string(),
        thread_id: "this-chat".to_string(),
        timestamp: "2026-10-17 19:20:00 +03:30".to_string(),
        chat_title: "Readable pruning log".to_string(),
        turn_id: format!("turn-uuid-{turn}"),
        turn_number: turn.parse().ok(),
        model: "gpt-6-luna".to_string(),
        reasoning_effort: "low".to_string(),
        items: vec![PruneLogItem {
            call_id: "test-call".into(), kept: None,
            description: "shell: cargo test -p core".to_string(),
            source_tokens: 1200,
            admitted_tokens: 200,
            decision: "compacted: Removed 4 source lines, including “test append_log ... ok”; “test keep_original ... ok”. Kept 0 source lines verbatim; results were reworded in the compact text.".to_string(),
            original: "running 2 tests\ntest append_log ... ok\ntest keep_original ... ok\ntest result: ok. 2 passed; 0 failed".to_string(),
            compact: Some("2 tests passed: append_log, keep_original. No failures.".to_string()),
        }, PruneLogItem {
            call_id: "test-call".into(), kept: None,
            description: "read_file: src/app.rs".to_string(),
            source_tokens: 800,
            admitted_tokens: 800,
            decision: "kept: Pruner's reason: This is the exact entry point for the next edit. Retained the line “fn main() { run_app(); }”.".to_string(),
            original: "fn main() { run_app(); }".to_string(),
            compact: None,
        }],
        note: None,
        admission_evidence_missing: false,
    }
}

fn finish_current(chat: &mut ChatWidget, records: Result<(Vec<PruneLogRecord>, usize), String>) {
    let request_id = chat.smart_prune_log_request.expect("open log request");
    chat.finish_smart_prune_log(request_id, records);
}

#[tokio::test]
async fn picker_navigation_keeps_active_view_until_global_and_next_page_events_are_handled() {
    use crate::legacy_core::smart_prune_log::PruneLogPage;
    let (mut chat, mut rx, _ops) = make_chatwidget_manual(None).await;
    chat.thread_id = Some(ThreadId::new());
    chat.dispatch_command_with_args(SlashCommand::SmartPrune, "log".to_string(), Vec::new());
    finish_current(&mut chat, Ok((Vec::new(), 0)));
    chat.handle_key_event(KeyEvent::from(KeyCode::Enter));
    let (source, cursor) = std::iter::from_fn(|| rx.try_recv().ok())
        .find_map(|event| match event {
            AppEvent::Elpis(ElpisAppEvent::OpenGlobalSmartPruneLog(id, cursor)) => {
                Some((id, cursor))
            }
            _ => None,
        })
        .expect("All chats requests the global log");
    assert_eq!(cursor, None);
    assert!(chat.smart_prune_picker_is_current(source));
    chat.open_global_smart_prune_log(cursor);
    let page_request = chat.smart_prune_log_request.unwrap();
    chat.finish_global_smart_prune_log(
        page_request,
        Ok(PruneLogPage {
            data: vec![(&record("newest", "2")).into()],
            next_cursor: Some("older".to_string()),
            unreadable: 0,
        }),
    );
    chat.handle_key_event(KeyEvent::from(KeyCode::Down));
    chat.handle_key_event(KeyEvent::from(KeyCode::Enter));
    let (source, cursor) = std::iter::from_fn(|| rx.try_recv().ok())
        .find_map(|event| match event {
            AppEvent::Elpis(ElpisAppEvent::OpenGlobalSmartPruneLog(id, cursor)) => {
                Some((id, cursor))
            }
            _ => None,
        })
        .expect("Next page requests older records");
    assert_eq!(source, page_request);
    assert_eq!(cursor.as_deref(), Some("older"));
    assert!(chat.smart_prune_picker_is_current(source));
    chat.open_global_smart_prune_log(cursor);
    assert_ne!(chat.smart_prune_log_request, Some(page_request));
    assert!(render_bottom_popup(&chat, 100).contains("Loading"));
}

#[tokio::test]
async fn global_log_opens_other_chat_and_rejects_stale_detail_requests() {
    use crate::legacy_core::smart_prune_log::PruneLogPage;
    let (mut chat, mut rx, _ops) = make_chatwidget_manual(None).await;
    chat.thread_id = Some(ThreadId::new());
    chat.dispatch_command_with_args(SlashCommand::SmartPrune, "log".to_string(), Vec::new());
    finish_current(&mut chat, Ok((Vec::new(), 0)));
    assert!(render_bottom_popup(&chat, 100).contains("All chats"));
    chat.dispatch_command_with_args(SlashCommand::SmartPrune, "log all".to_string(), Vec::new());
    let request = chat.smart_prune_log_request.unwrap();
    let mut other = record("other-attempt", "6");
    other.thread_id = "other-chat".to_string();
    chat.finish_global_smart_prune_log(
        request,
        Ok(PruneLogPage {
            data: vec![(&other).into()],
            next_cursor: Some("next".to_string()),
            unreadable: 1,
        }),
    );
    let screen = render_bottom_popup(&chat, 100);
    assert!(screen.contains("All chats"));
    assert!(screen.contains("Readable pruning log"));
    assert!(screen.contains("unreadable"));
    chat.handle_key_event(KeyEvent::from(KeyCode::Enter));
    let requested = std::iter::from_fn(|| rx.try_recv().ok())
        .find_map(|event| match event {
            AppEvent::Elpis(ElpisAppEvent::ReadGlobalSmartPruneRecord(id, attempt, thread)) => {
                Some((id, attempt, thread))
            }
            _ => None,
        })
        .expect("global selection requests its record");
    assert_eq!(
        requested,
        (
            request,
            "other-attempt".to_string(),
            "other-chat".to_string()
        )
    );
    let detail = chat.begin_global_smart_prune_detail(request).unwrap();
    assert!(chat.global_smart_prune_detail_is_current(request, detail));
    let newer = chat.begin_global_smart_prune_detail(request).unwrap();
    assert!(!chat.global_smart_prune_detail_is_current(request, detail));
    chat.handle_key_event(KeyEvent::from(KeyCode::Esc));
    assert!(!chat.global_smart_prune_detail_is_current(request, newer));
    chat.finish_global_smart_prune_log(
        request,
        Ok(PruneLogPage {
            data: vec![(&other).into()],
            next_cursor: None,
            unreadable: 0,
        }),
    );
    assert!(!chat.global_smart_prune_log_is_current(request));
}

#[tokio::test]
async fn global_log_displays_unknown_savings_and_ignores_old_page() {
    use crate::legacy_core::smart_prune_log::PruneLogPage;
    let (mut chat, _rx, _ops) = make_chatwidget_manual(None).await;
    chat.dispatch_command_with_args(SlashCommand::SmartPrune, "log all".to_string(), Vec::new());
    let old = chat.smart_prune_log_request.unwrap();
    chat.dispatch_command_with_args(SlashCommand::SmartPrune, "log all".to_string(), Vec::new());
    let current = chat.smart_prune_log_request.unwrap();
    let mut unknown: crate::legacy_core::smart_prune_log::PruneLogSummary =
        (&record("unknown", "1")).into();
    unknown.estimated_saved_tokens = None;
    chat.finish_global_smart_prune_log(
        old,
        Ok(PruneLogPage {
            data: vec![unknown.clone()],
            next_cursor: None,
            unreadable: 0,
        }),
    );
    assert!(render_bottom_popup(&chat, 100).contains("Loading"));
    chat.finish_global_smart_prune_log(
        current,
        Ok(PruneLogPage {
            data: vec![unknown],
            next_cursor: None,
            unreadable: 0,
        }),
    );
    let screen = render_bottom_popup(&chat, 100);
    assert!(screen.contains("Savings unavailable"));
    assert!(!screen.contains("~0 tokens saved"));
}

#[tokio::test]
async fn smart_prune_log_ignores_an_old_read_after_reopening() {
    let (mut chat, _rx, _ops) = make_chatwidget_manual(None).await;
    chat.thread_id = Some(ThreadId::new());
    chat.dispatch_command_with_args(SlashCommand::SmartPrune, "log".to_string(), Vec::new());
    let old_request = chat.smart_prune_log_request.unwrap();
    chat.handle_key_event(KeyEvent::from(KeyCode::Esc));
    chat.dispatch_command_with_args(SlashCommand::SmartPrune, "log".to_string(), Vec::new());
    let new_request = chat.smart_prune_log_request.unwrap();
    assert_ne!(old_request, new_request);
    chat.finish_smart_prune_log(old_request, Ok((vec![record("old", "6")], 0)));
    assert!(render_bottom_popup(&chat, 80).contains("Loading"));
    chat.finish_smart_prune_log(new_request, Ok((vec![record("new", "9")], 0)));
    let screen = render_bottom_popup(&chat, 80);
    assert!(screen.contains("Turn 9"));
    assert!(!screen.contains("Turn 6"));
}

#[tokio::test]
async fn smart_prune_log_list_and_open_record_snapshots() {
    for width in [80, 120] {
        let (mut chat, mut rx, _ops) = make_chatwidget_manual(None).await;
        chat.thread_id = Some(ThreadId::new());
        chat.dispatch_command_with_args(SlashCommand::SmartPrune, "log".to_string(), Vec::new());
        finish_current(
            &mut chat,
            Ok((vec![record("attempt-1", "6"), record("attempt-2", "7")], 0)),
        );
        let screen = render_bottom_popup(&chat, width);
        assert!(screen.find("Turn 6").unwrap() < screen.find("Turn 7").unwrap());
        assert_chatwidget_snapshot!(format!("smart_prune_log_list_{width}"), screen);

        // Keyboard navigation really selects the older record; Enter opens its evidence.
        chat.handle_key_event(KeyEvent::from(KeyCode::Up));
        chat.handle_key_event(KeyEvent::from(KeyCode::Enter));
        let opened = std::iter::from_fn(|| rx.try_recv().ok())
            .find_map(|event| match event {
                AppEvent::Elpis(ElpisAppEvent::OpenSmartPruneRecord(record)) => Some(record),
                _ => None,
            })
            .expect("Enter opens an attempt");
        assert_eq!(opened.attempt_id, "attempt-1");
        let crate::pager_overlay::Overlay::PruneReport(mut pager) =
            super::super::smart_prune_log::record_overlay(
                &opened,
                opened.items.iter().map(PruneLogItem::diff).collect(),
                &crate::keymap::RuntimeKeymap::defaults().pager,
                /*copy_on_select*/ false,
                crate::transcript_view::DEFAULT_MOUSE_SCROLL_SPEED,
            )
        else {
            panic!("collapsible evidence pager");
        };
        let area = Rect::new(0, 0, width, 35);
        let mut buffer = Buffer::empty(area);
        pager.render(area, &mut buffer);
        let detail = (0..area.height)
            .map(|y| {
                (0..area.width)
                    .map(|x| buffer[(x, y)].symbol())
                    .collect::<String>()
                    .trim_end()
                    .to_string()
            })
            .collect::<Vec<_>>()
            .join("\n");
        assert!(detail.contains("Removed in red (-)"));
        assert!(detail.contains("-test append_log ... ok"));
        assert!(detail.contains("+2 tests passed"));
        assert!(!detail.contains("Original output"));
        assert!(!detail.contains("--- Original"));
        assert!(detail.contains("@@ -1,4 +1 @@"));
        assert!(detail.contains("50.0%"));
    }
}

#[tokio::test]
async fn smart_prune_log_scrolls_to_older_attempts_with_real_keys() {
    let (mut chat, mut rx, _ops) = make_chatwidget_manual(None).await;
    chat.thread_id = Some(ThreadId::new());
    chat.dispatch_command_with_args(SlashCommand::SmartPrune, "log".to_string(), Vec::new());
    let records = (0..20)
        .map(|i| record(&format!("attempt-{i}"), &format!("{i:02}")))
        .collect();
    finish_current(&mut chat, Ok((records, 0)));
    assert!(render_bottom_popup(&chat, 80).contains("Turn 19"));
    for _ in 0..19 {
        chat.handle_key_event(KeyEvent::from(KeyCode::Up));
    }
    let screen = render_bottom_popup(&chat, 80);
    assert!(screen.contains("Turn 0"));
    assert!(!screen.contains("Turn 19"));
    chat.handle_key_event(KeyEvent::from(KeyCode::Enter));
    let opened = std::iter::from_fn(|| rx.try_recv().ok())
        .find_map(|event| match event {
            AppEvent::Elpis(ElpisAppEvent::OpenSmartPruneRecord(record)) => Some(record),
            _ => None,
        })
        .unwrap();
    assert_eq!(opened.attempt_id, "attempt-0");
}

#[tokio::test]
async fn smart_prune_log_selects_only_confirmed_net_savings() {
    let (mut chat, _rx, _ops) = make_chatwidget_manual(None).await;
    chat.thread_id = Some(ThreadId::new());
    chat.dispatch_command_with_args(SlashCommand::SmartPrune, "log".to_string(), Vec::new());
    let mut unchanged = record("unchanged", "2");
    unchanged.items[0].admitted_tokens = 1200;
    let mut missing = record("missing", "3");
    missing.admission_evidence_missing = true;
    let mut larger = record("larger", "4");
    larger.items[1].admitted_tokens = 1900;
    let rows = vec![record("saved", "1"), unchanged, missing, larger];
    finish_current(&mut chat, Ok((rows, 0)));
    let screen = render_bottom_popup(&chat, 100);
    assert!(screen.contains("Turn 1"), "{screen}");
    for turn in ["Turn 2", "Turn 3", "Turn 4"] {
        assert!(!screen.contains(turn), "{screen}");
    }
}

#[tokio::test]
async fn smart_prune_log_empty_failed_and_late_reads() {
    let (mut chat, _rx, _ops) = make_chatwidget_manual(None).await;
    chat.thread_id = Some(ThreadId::new());
    chat.dispatch_command_with_args(SlashCommand::SmartPrune, "log".to_string(), Vec::new());
    finish_current(&mut chat, Ok((Vec::new(), 0)));
    assert!(render_bottom_popup(&chat, 80).contains("No token savings recorded in this chat yet."));
    chat.handle_key_event(KeyEvent::from(KeyCode::Esc));
    finish_current(&mut chat, Ok((vec![record("late", "8")], 0)));
    assert!(!render_bottom_popup(&chat, 80).contains("Smart Prune log"));

    chat.dispatch_command_with_args(SlashCommand::SmartPrune, "log".to_string(), Vec::new());
    finish_current(&mut chat, Err("permission denied".to_string()));
    assert!(render_bottom_popup(&chat, 80).contains("Cannot read pruning evidence"));
}

#[test]
fn smart_prune_log_record_puts_turn_ids_last_and_explains_removed_text() {
    let mut attempt = record("attempt-useful", "3");
    attempt.turn_id = "6f1d2e3a-0000-7000-8000-000000000001".to_string();
    attempt.items[0].decision =
        "compacted: Removed 480 repeated test lines; kept 3 failures and the summary.".to_string();
    let lines = super::super::smart_prune_log::record_lines(&attempt)
        .iter()
        .map(ToString::to_string)
        .collect::<Vec<_>>();
    assert!(lines[0].contains("Turn 3"));
    assert!(!lines[0].contains(&attempt.turn_id));
    assert!(
        lines
            .iter()
            .any(|line| line.contains("Removed 480 repeated test lines"))
    );
    assert!(lines.last().unwrap().contains(&attempt.turn_id));
}

#[test]
fn smart_prune_diff_rows_keep_signs_and_colors_without_diff_noise() {
    let mut attempt = record("attempt-colors", "4");
    attempt.items.truncate(1);
    attempt.items[0].original = "shared start\nold wording\nshared end".to_string();
    attempt.items[0].compact = Some("shared start\nnew wording\nshared end".to_string());
    let diff = "--- Original\n+++ Compact\n@@ -1,3 +1,3 @@\n shared start\n-old wording\n+new wording\n shared end\n@@ -30,1 +30,1 @@\n--- kept dashes\n+++ kept plus\n\\ No newline at end of file";
    let lines =
        super::super::smart_prune_log::record_lines_with_diffs(&attempt, &[Some(diff.to_string())]);
    let line = |expected: &str| {
        lines
            .iter()
            .find(|line| line.to_string() == expected)
            .unwrap_or_else(|| panic!("missing evidence line {expected:?}"))
    };
    assert_eq!(
        line("-old wording").style.fg,
        Some(ratatui::style::Color::Red)
    );
    assert_eq!(
        line("--- kept dashes").style.fg,
        Some(ratatui::style::Color::Red)
    );
    for admitted in [
        "+new wording",
        "+shared start",
        "+shared end",
        "+++ kept plus",
    ] {
        assert_eq!(line(admitted).style.fg, Some(ratatui::style::Color::Green));
    }
    let text = lines
        .iter()
        .map(ToString::to_string)
        .collect::<Vec<_>>()
        .join("\n");
    assert!(!text.contains("--- Original"));
    assert!(!text.contains("+++ Compact"));
    assert!(text.contains("@@ -1,3 +1,3 @@"));
    assert!(text.contains("@@ -30,1 +30,1 @@"));
    assert!(
        line("@@ -1,3 +1,3 @@")
            .style
            .add_modifier
            .contains(ratatui::style::Modifier::DIM)
    );
    assert!(!text.contains("No newline at end of file"));
}

#[test]
fn missing_admission_never_claims_savings_and_notes_are_safe() {
    let mut attempt = record("missing", "3");
    attempt.admission_evidence_missing = true;
    attempt.note = Some(
        "Committed admission evidence unavailable; savings are unknown.\u{1b}[31m".to_string(),
    );
    for item in &mut attempt.items {
        item.compact = None;
    }
    let lines = super::super::smart_prune_log::record_lines(&attempt)
        .iter()
        .map(ToString::to_string)
        .collect::<Vec<_>>();
    assert!(
        lines
            .iter()
            .any(|line| line.contains("savings unavailable"))
    );
    assert!(
        lines
            .iter()
            .any(|line| line.contains("what the main model received is unknown"))
    );
    assert!(
        !lines
            .iter()
            .any(|line| line.contains("received by the main model"))
    );
    assert!(lines.iter().all(|line| !line.contains('\u{1b}')));
}

#[test]
fn smart_prune_inline_rows_follow_their_tool_and_activate_with_mouse_and_enter() {
    use crate::exec_cell::{CommandOutput, ExecCall, ExecCell};
    use crate::history_cell::{HistoryCell, HistoryRenderMode};
    use crate::transcript_view::{TranscriptView, ViewAction};
    use codex_protocol::elpis_smart_prune::SmartPruneEvent;
    use crossterm::event::{MouseButton, MouseEvent, MouseEventKind};
    let completed = |call: &str, command: &str| ExecCall {
        call_id: call.into(),
        command: vec![command.into()],
        parsed: vec![],
        output: Some(CommandOutput::new(0, "Full tool output".into())),
        source: codex_app_server_protocol::CommandExecutionSource::UnifiedExecStartup,
        start_time: None,
        duration: Some(std::time::Duration::from_millis(5)),
        interaction_input: None,
    };
    let mut group = ExecCell::new(completed("first", "cargo test -p core"), false);
    group.group.calls.push(completed("second", "git status"));
    let mut cells: Vec<Arc<dyn HistoryCell>> = vec![Arc::new(group)];
    let prune = SmartPruneEvent {
        attempt_id: "attempt-1".into(),
        call_id: "first".into(),
        tool: "cargo test -p core".into(),
        occurred_at_ms: 1_790_000_000_000,
        source_tokens: 6300,
        admitted_tokens: 182,
        kept: Some("the 2 failing tests".into()),
        failure_reason: None,
    };
    assert!(super::super::smart_prune_log::attach_to_tool(
        &mut cells, &prune
    ));
    let failed = SmartPruneEvent {
        call_id: "second".into(),
        failure_reason: Some("The pruner timed out.".into()),
        ..prune.clone()
    };
    assert!(super::super::smart_prune_log::attach_to_tool(
        &mut cells, &failed
    ));
    // Delivery can repeat after reconnect; an attempt is still displayed only once.
    assert!(super::super::smart_prune_log::attach_to_tool(
        &mut cells, &prune
    ));
    let raw = cells[0]
        .raw_lines()
        .iter()
        .map(ToString::to_string)
        .collect::<Vec<_>>()
        .join("\n");
    assert!(raw.find("Smart Prune ·").unwrap() < raw.find("git status").unwrap());
    for width in [80, 120] {
        let mut view = TranscriptView::default();
        view.set_presentation(true, HistoryRenderMode::Rich);
        let area = Rect::new(0, 0, width, 30);
        let mut buffer = Buffer::empty(area);
        view.render(area, &mut buffer, &cells);
        let lines = (0..area.height)
            .map(|y| {
                (0..area.width)
                    .map(|x| crate::terminal_hyperlinks::strip_osc8(buffer[(x, y)].symbol()))
                    .collect::<String>()
                    .trim_end()
                    .to_string()
            })
            .collect::<Vec<_>>();
        let screen = lines.join("\n");
        assert!(
            screen.find("Smart Prune ·").unwrap() < screen.find("git status").unwrap(),
            "the first audit follows its tool before the second command: {screen}"
        );
        assert_eq!(screen.matches("Smart Prune ·").count(), 1);
        assert_eq!(screen.matches("Smart Prune failed ·").count(), 1);
        assert!(screen.contains("6.3k → 182 tokens"));
        assert!(screen.contains("The pruner timed out."));
        assert!(
            screen.find("git status").unwrap() < screen.find("Smart Prune failed ·").unwrap(),
            "the failed audit follows the second command: {screen}"
        );
        let row = lines
            .iter()
            .position(|line| line.contains("Smart Prune ·"))
            .unwrap() as u16;
        let down = MouseEvent {
            kind: MouseEventKind::Down(MouseButton::Left),
            column: 1,
            row,
            modifiers: KeyModifiers::NONE,
        };
        view.handle_mouse(down, &cells);
        view.render(area, &mut buffer, &cells);
        let Some(ViewAction::OpenLink(clicked)) = view.handle_mouse(
            MouseEvent {
                kind: MouseEventKind::Up(MouseButton::Left),
                ..down
            },
            &cells,
        ) else {
            panic!("prune click must open its audit");
        };
        view.handle_key(KeyEvent::from(KeyCode::Tab), &cells);
        let Some(ViewAction::OpenLink(entered)) =
            view.handle_key(KeyEvent::from(KeyCode::Enter), &cells)
        else {
            panic!("Enter must open the focused prune");
        };
        assert_eq!(clicked, entered);
        assert!(clicked.ends_with("attempt-1/first"));
    }
}

#[test]
fn smart_prune_record_opens_at_the_start_of_a_long_original() {
    let mut evidence = record("long", "1");
    evidence.items.truncate(1);
    evidence.items[0].original = format!(
        "FIRST_ORIGINAL_LINE\n{}LAST_ORIGINAL_LINE",
        "repeated line\n".repeat(120)
    );
    for width in [80, 120] {
        let crate::pager_overlay::Overlay::PruneReport(mut pager) =
            super::super::smart_prune_log::record_overlay(
                &evidence,
                evidence.items.iter().map(PruneLogItem::diff).collect(),
                &crate::keymap::RuntimeKeymap::defaults().pager,
                /*copy_on_select*/ false,
                crate::transcript_view::DEFAULT_MOUSE_SCROLL_SPEED,
            )
        else {
            panic!("collapsible evidence pager");
        };
        let area = Rect::new(0, 0, width, 18);
        let mut buffer = Buffer::empty(area);
        pager.render(area, &mut buffer);
        let screen = (0..area.height)
            .map(|y| {
                (0..area.width)
                    .map(|x| buffer[(x, y)].symbol())
                    .collect::<String>()
            })
            .collect::<Vec<_>>()
            .join("\n");
        assert!(screen.contains("Removed in red (-)"));
        assert!(screen.contains("FIRST_ORIGINAL_LINE"));
        assert!(!screen.contains("LAST_ORIGINAL_LINE"));
    }
}

#[test]
fn aggregate_and_per_call_notices_open_their_own_targets_and_allow_drag_selection() {
    use crate::chatwidget::smart_prune_log::{
        INLINE_LOG_LINK, SmartPruneCell, SmartPruneSummaryCell,
    };
    use crate::history_cell::{HistoryCell, HistoryRenderMode};
    use crate::transcript_view::{TranscriptView, ViewAction};
    use codex_protocol::elpis_smart_prune::SmartPruneEvent;
    use crossterm::event::{MouseButton, MouseEvent, MouseEventKind};
    use std::sync::Arc;

    let prune = SmartPruneEvent {
        attempt_id: "attempt-1".into(),
        call_id: "first".into(),
        tool: "shell".into(),
        occurred_at_ms: 1_790_000_000_000,
        source_tokens: 6_300,
        admitted_tokens: 182,
        kept: Some("the failures".into()),
        failure_reason: None,
    };
    let notices: Vec<(Arc<dyn HistoryCell>, &str)> = vec![
        (
            Arc::new(SmartPruneSummaryCell(
                Line::from("Smart Prune saved 6k tokens · snip!"),
                None,
            )),
            INLINE_LOG_LINK,
        ),
        (
            Arc::new(SmartPruneSummaryCell(
                Line::from("Smart Prune saved 6k tokens · snip!"),
                Some("attempt-1".into()),
            )),
            "https://elpis.invalid/smart-prune/attempt-1/",
        ),
        (
            Arc::new(SmartPruneCell(prune.clone())),
            "https://elpis.invalid/smart-prune/attempt-1/first",
        ),
        (
            Arc::new(SmartPruneCell(SmartPruneEvent {
                call_id: "second".into(),
                ..prune
            })),
            "https://elpis.invalid/smart-prune/attempt-1/second",
        ),
    ];
    for detailed in [false, true] {
        for (cell, target) in &notices {
            let cells = vec![cell.clone()];
            let mut view = TranscriptView::default();
            view.set_presentation(detailed, HistoryRenderMode::Rich);
            let area = Rect::new(0, 0, 120, 10);
            let mut buffer = Buffer::empty(area);
            view.render(area, &mut buffer, &cells);
            let row = (0..area.height)
                .find(|&y| {
                    (0..area.width)
                        .map(|x| buffer[(x, y)].symbol())
                        .collect::<String>()
                        .contains("Smart Prune")
                })
                .expect("visible notice");
            let down = MouseEvent {
                kind: MouseEventKind::Down(MouseButton::Left),
                column: 2,
                row,
                modifiers: KeyModifiers::NONE,
            };
            view.handle_mouse(down, &cells);
            let clicked = view.handle_mouse(
                MouseEvent {
                    kind: MouseEventKind::Up(MouseButton::Left),
                    ..down
                },
                &cells,
            );
            assert!(matches!(clicked, Some(ViewAction::OpenLink(url)) if url == *target));

            // Starting on the link and moving the pointer must select text, not open it.
            let mut drag_view = TranscriptView::default();
            drag_view.set_presentation(detailed, HistoryRenderMode::Rich);
            drag_view.render(area, &mut buffer, &cells);
            drag_view.handle_mouse(down, &cells);
            drag_view.handle_mouse(
                MouseEvent {
                    kind: MouseEventKind::Drag(MouseButton::Left),
                    column: 16,
                    ..down
                },
                &cells,
            );
            let released = drag_view.handle_mouse(
                MouseEvent {
                    kind: MouseEventKind::Up(MouseButton::Left),
                    column: 16,
                    ..down
                },
                &cells,
            );
            assert!(!matches!(released, Some(ViewAction::OpenLink(_))));
            assert!(
                drag_view
                    .selected_text(&cells)
                    .is_some_and(|text| !text.is_empty())
            );
            drag_view.end_selection(&cells);
            drag_view.handle_key(KeyEvent::new(KeyCode::Char('p'), KeyModifiers::ALT), &cells);
            let entered = drag_view.handle_key(KeyEvent::from(KeyCode::Enter), &cells);
            assert!(matches!(entered, Some(ViewAction::OpenLink(url)) if url == *target));
        }
    }
}

#[test]
fn pruning_record_tool_result_can_collapse_by_mouse_and_expand_by_keyboard() {
    use crate::history_cell::HistoryRenderMode;
    use crate::transcript_view::TranscriptView;
    use crossterm::event::{MouseButton, MouseEvent, MouseEventKind};

    let mut evidence = record("attempt-1", "1");
    evidence.items.truncate(1);
    evidence.items[0].original = "shared\nold wording".into();
    evidence.items[0].compact = Some("shared\nnew wording".into());
    let diffs = evidence
        .items
        .iter()
        .map(PruneLogItem::diff)
        .collect::<Vec<_>>();
    let (cells, activities) = super::super::smart_prune_log::record_cells(&evidence, &diffs);
    let mut view = TranscriptView::default();
    view.set_presentation(false, HistoryRenderMode::Rich);
    view.expand_activities(activities);
    view.jump_to_beginning(&cells);
    let area = Rect::new(0, 0, 100, 25);
    let mut buffer = Buffer::empty(area);
    view.render(area, &mut buffer, &cells);
    let text = |buffer: &Buffer| {
        (0..area.height)
            .map(|y| {
                (0..area.width)
                    .map(|x| buffer[(x, y)].symbol())
                    .collect::<String>()
            })
            .collect::<Vec<_>>()
            .join("\n")
    };
    let expanded = text(&buffer);
    assert!(expanded.contains("-old wording"), "{expanded}");
    assert!(expanded.contains("+new wording"), "{expanded}");
    let (column, row) = (0..area.height)
        .find_map(|y| {
            (0..area.width)
                .find(|&x| buffer[(x, y)].symbol() == "−")
                .map(|x| (x, y))
        })
        .expect("visible collapse control");
    let diff_row = expanded
        .lines()
        .position(|line| line.contains("-old wording"))
        .expect("visible diff");
    assert!(
        usize::from(row) < diff_row,
        "control precedes the tool output"
    );
    view.handle_mouse(
        MouseEvent {
            kind: MouseEventKind::Down(MouseButton::Left),
            column,
            row,
            modifiers: KeyModifiers::NONE,
        },
        &cells,
    );
    buffer.reset();
    view.render(area, &mut buffer, &cells);
    let collapsed = text(&buffer);
    assert!(
        collapsed.contains("shell: cargo test -p core"),
        "{collapsed}"
    );
    assert!(!collapsed.contains("old wording"), "{collapsed}");
    assert!(!collapsed.contains("new wording"), "{collapsed}");

    view.handle_key(KeyEvent::from(KeyCode::Esc), &cells);
    view.handle_key(KeyEvent::from(KeyCode::F(4)), &cells);
    view.handle_key(KeyEvent::from(KeyCode::Enter), &cells);
    buffer.reset();
    view.render(area, &mut buffer, &cells);
    let reopened = text(&buffer);
    assert!(reopened.contains("-old wording"), "{reopened}");
    assert!(reopened.contains("+new wording"), "{reopened}");
}

#[test]
fn narrow_wrapped_record_selection_crosses_disclosure_without_copying_control() {
    use crate::history_cell::HistoryRenderMode;
    use crate::transcript_view::TranscriptView;
    use crossterm::event::{MouseButton, MouseEvent, MouseEventKind};

    let mut evidence = record("attempt-1", "1");
    evidence.items.truncate(1);
    evidence.items[0].description = "shell: a long tool heading that must wrap".into();
    evidence.items[0].original = "shared\nold wording".into();
    evidence.items[0].compact = Some("shared\nnew wording".into());
    let diffs = evidence
        .items
        .iter()
        .map(PruneLogItem::diff)
        .collect::<Vec<_>>();
    let (cells, activities) = super::super::smart_prune_log::record_cells(&evidence, &diffs);
    let mut view = TranscriptView::default();
    view.set_presentation(false, HistoryRenderMode::Rich);
    view.expand_activities(activities);
    view.jump_to_beginning(&cells);
    let area = Rect::new(0, 0, 24, 35);
    let mut buffer = Buffer::empty(area);
    view.render(area, &mut buffer, &cells);
    let rows = (0..area.height)
        .map(|y| {
            (0..area.width)
                .map(|x| buffer[(x, y)].symbol())
                .collect::<String>()
        })
        .collect::<Vec<_>>();
    let heading = rows
        .iter()
        .position(|row| row.contains("shell: a long"))
        .unwrap_or_else(|| panic!("missing row in {rows:?}")) as u16;
    let disclosure = "Hide details";
    let control = rows
        .iter()
        .position(|row| row.contains(disclosure))
        .unwrap_or_else(|| panic!("missing row in {rows:?}")) as u16;
    let diff = rows
        .iter()
        .position(|row| row.contains("-old wording"))
        .unwrap_or_else(|| panic!("missing row in {rows:?}")) as u16;
    assert!(heading < control && control < diff, "{rows:?}");
    let down = MouseEvent {
        kind: MouseEventKind::Down(MouseButton::Left),
        column: 0,
        row: heading,
        modifiers: KeyModifiers::NONE,
    };
    view.handle_mouse(down, &cells);
    view.handle_mouse(
        MouseEvent {
            kind: MouseEventKind::Drag(MouseButton::Left),
            column: 12,
            row: diff,
            ..down
        },
        &cells,
    );
    view.handle_mouse(
        MouseEvent {
            kind: MouseEventKind::Up(MouseButton::Left),
            column: 12,
            row: diff,
            ..down
        },
        &cells,
    );
    let selected = view.selected_text(&cells).expect("selected record text");
    assert!(selected.contains("long tool heading"), "{selected}");
    assert!(selected.contains("-old wording"), "{selected}");
    assert!(!selected.contains(disclosure), "{selected}");
}

#[test]
fn oversized_comparison_explains_limit_and_bounds_output_preview() {
    let mut evidence = record("large", "1");
    evidence.items.truncate(1);
    evidence.items[0].original = "x".repeat(16 * 1024 * 1024);
    evidence.items[0].compact = Some(format!("{}END_OF_OUTPUT", "é".repeat(200_000)));
    let lines = super::super::smart_prune_log::record_lines(&evidence);
    let text = lines
        .iter()
        .map(ToString::to_string)
        .collect::<Vec<_>>()
        .join("\n");
    assert!(text.contains("exceed 16 MiB"), "{text}");
    assert!(text.contains("Output preview limited"), "{text}");
    assert!(!text.contains("END_OF_OUTPUT"));
    assert!(text.len() < 300_000);
}

#[test]
fn large_diff_preview_discloses_truncation() {
    let mut evidence = record("large-diff", "1");
    evidence.items.truncate(1);
    let diff = format!("@@ -1 +1 @@\n-{}\n+new", "x".repeat(300_000));
    let lines = super::super::smart_prune_log::record_lines_with_diffs(&evidence, &[Some(diff)]);
    let text = lines
        .iter()
        .map(ToString::to_string)
        .collect::<Vec<_>>()
        .join("\n");
    assert!(text.contains("@@ -1 +1 @@"));
    assert!(text.contains("Comparison preview limited"));
    assert!(text.len() < 300_000);
}
