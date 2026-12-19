use super::*;
use pretty_assertions::assert_eq;

#[test]
fn oversized_destinations_remain_plain_text() {
    let prefix = "https://example.com/";
    let destination = format!(
        "{prefix}{}",
        "a".repeat(MAX_HYPERLINK_DESTINATION_BYTES - prefix.len())
    );
    assert_eq!(web_destination(&destination), Some(destination.clone()));
    let oversized = format!("{destination}é");
    assert_eq!(web_destination(&oversized), None);
    assert_eq!(osc8_hyperlink(&oversized, "visible"), "visible");

    // Explicit Markdown links can reach the cell marker without bare-URL detection.
    let line = HyperlinkLine {
        source: None,
        line: Line::from("visible"),
        hyperlinks: vec![TerminalHyperlink::web(/*columns*/ 0..7, oversized)],
    };
    let mut buf = Buffer::with_lines(["visible"]);
    let expected = buf.clone();
    let area = buf.area;
    mark_buffer_hyperlinks(&mut buf, area, &[line], /*scroll_rows*/ 0);
    assert_eq!(buf, expected);
}

#[test]
fn discovers_many_web_urls_with_incremental_columns() {
    let destination = "https://x.io";
    let token = format!("👩‍💻 ({destination}).\u{2003}");
    let text = token.repeat(/*n*/ 50_000);
    let expected = (0..50_000)
        .map(|index| {
            let start = index * display_width(&token) + 4;
            TerminalHyperlink::web(start..start + destination.len(), destination.to_string())
        })
        .collect::<Vec<_>>();
    assert_eq!(web_links_in_text(&text), expected);
}

#[test]
fn trims_long_runs_of_unmatched_closing_delimiters() {
    let destination = "https://example.com/a_(b)[c]{d}<e>";
    let text = format!("{destination}{}", ")]}>".repeat(/*n*/ 50_000));
    assert_eq!(
        web_links_in_text(&text),
        vec![TerminalHyperlink::web(
            /*columns*/ 0..destination.len(),
            destination.to_string(),
        )]
    );
}

#[test]
fn decorated_hyperlinks_preserve_joined_emoji_columns() {
    let destination = "https://example.test/👩‍💻/path";
    let line = annotate_web_urls_in_line(Line::from(format!("👩‍💻 {destination} tail")));
    assert_eq!(
        decorate_spans(&line),
        vec![Span::from(format!(
            "👩‍💻 {} tail",
            osc8_hyperlink(destination, destination)
        ))]
    );
}

#[test]
fn app_actions_remain_hit_testable_without_terminal_browser_links() {
    let action = "https://elpis.invalid/smart-prune/attempt/call";
    let external = "https://example.test/docs";
    let mut line = HyperlinkLine::new(Line::default());
    line.push_action_span("view record".into(), action);
    line.push_span(" ".into(), None);
    line.push_span("docs".into(), Some(external));

    assert_eq!(
        line.hyperlinks[0].action_destination().as_deref(),
        Some(action)
    );
    assert_eq!(
        line.hyperlinks[0].interaction_destination().as_deref(),
        Some(action)
    );
    assert_eq!(line.hyperlinks[0].terminal_destination(), None);
    assert_eq!(
        line.hyperlinks[1].terminal_destination().as_deref(),
        Some(external)
    );
    let emitted = decorate_spans(&line)
        .into_iter()
        .map(|span| span.content.into_owned())
        .collect::<String>();
    assert!(!emitted.contains(action), "{emitted:?}");
    let external_link = osc8_hyperlink(external, "docs");
    assert!(emitted.contains(external_link.as_str()), "{emitted:?}");

    let wrapped = adaptive_wrap_hyperlink_lines(&[line], RtOptions::new(8));
    assert!(wrapped.iter().flat_map(|row| &row.hyperlinks).any(|link| {
        link.action_destination().as_deref() == Some(action)
            && link.terminal_destination().is_none()
    }));
}

#[test]
fn document_previews_keep_source_ranges_and_never_emit_terminal_links() {
    for (destination, fallback) in [
        ("notes.md", Some("elpis-document:notes.md")),
        ("report.HTML", Some("elpis-document:report.HTML")),
        ("notes.md#L3-L6", None),
        ("source.rs", None),
    ] {
        let file = crate::markdown_render::sidebar_file_link(destination).unwrap();
        let link = TerminalHyperlink::document(0..5, file.clone());
        assert_eq!(
            link.reader_destination(/*documents*/ true),
            Some(ReaderLink::Document(file))
        );
        assert_eq!(link.interaction_destination().as_deref(), fallback);
        assert_eq!(link.terminal_destination(), None);
    }
}

#[test]
fn source_wrapping_clips_a_cursor_sentinel_at_the_input_boundary() {
    let destination = "https://example.test/pull/9410";
    let text = format!("› [configuration editor]({destination})");
    let source = annotate_web_urls_in_line(Line::from(text.clone()));
    let mut wrapped = crate::wrapping::word_wrap_line_with_source(&source.line, text.len());
    wrapped.last_mut().expect("wrapped line").range.end += 1;
    let actual = remap_source_wrapped_line(&source, wrapped);
    let mut expected = source;
    expected.source = Some(LogicalLineSource::from_line(&expected.line));

    assert!(lines_with_sources_eq(&actual, &[expected]));
}
