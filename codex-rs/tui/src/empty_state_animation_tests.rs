use super::*;

fn has_mark(buffer: &Buffer) -> bool {
    buffer.content.iter().any(|cell| {
        cell.symbol()
            .chars()
            .any(|c| ('\u{2801}'..='\u{28ff}').contains(&c))
    })
}

#[test]
fn static_mark_is_stable_and_uses_the_terminal_foreground() {
    let area = Rect::new(0, 0, WIDTH, HEIGHT);
    let mut buffer = Buffer::empty(area);
    render_mark(area, &mut buffer);
    assert!(has_mark(&buffer));
    assert!(buffer.content.iter().all(|cell| cell.fg == Color::Reset));
    let first = buffer.clone();
    render_mark(area, &mut buffer);
    assert_eq!(buffer, first);
}

#[test]
fn mark_is_not_drawn_in_clipped_or_wrong_size_stages() {
    let area = Rect::new(0, 0, WIDTH, HEIGHT);
    for stage in [
        Rect::new(0, 0, WIDTH - 1, HEIGHT),
        Rect::new(0, 0, WIDTH, HEIGHT - 1),
        Rect::new(1, 0, WIDTH, HEIGHT),
    ] {
        let mut buffer = Buffer::empty(area);
        render_mark(stage, &mut buffer);
        assert!(!has_mark(&buffer));
    }
}

#[test]
fn focus_resize_and_handoff_preserve_fresh_session_state_without_replay() {
    let mut source = EmptyStateAnimation::default();
    assert!(!source.is_eligible());
    source.start_fresh();
    source.pause_clock();
    source.invalidate_window_size();
    assert!(!source.cancel_replay());
    let mut target = EmptyStateAnimation::default();
    target.continue_from(&mut source);
    assert!(target.is_eligible());
    assert!(!source.is_eligible());
}
