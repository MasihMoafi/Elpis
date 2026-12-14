//! Chat-scoped Smart Prune history, using the shared picker and pager.

use ratatui::style::Stylize;
use ratatui::text::Line;

use super::ChatWidget;
use crate::app_event::AppEvent;
use crate::bottom_pane::SelectionItem;
use crate::bottom_pane::SelectionViewParams;
use crate::bottom_pane::popup_consts::standard_popup_hint_line;
use crate::elpis_app_event::ElpisAppEvent;
use crate::history_cell::HistoryCell;
use crate::legacy_core::smart_prune_log::PruneLogRecord;
use crate::pager_overlay::Overlay;
use crate::pager_overlay::escape_first_pager_keymap;

pub(crate) const LOG_VIEW_ID: &str = "smart-prune-log";
pub(crate) const GLOBAL_LOG_VIEW_ID: &str = "smart-prune-global-log";

pub(crate) fn record_overlay(
    record: &PruneLogRecord,
    diffs: Vec<Option<String>>,
    keymap: &crate::keymap::PagerKeymap,
    copy_on_select: bool,
    mouse_scroll_speed: f64,
) -> Overlay {
    let (cells, activities) = record_cells(record, &diffs);
    let mut pager = Overlay::transcript_pager(
        cells,
        escape_first_pager_keymap(keymap),
        copy_on_select,
        mouse_scroll_speed,
    );
    pager.show_collapsible_record(activities);
    Overlay::PruneReport(pager)
}

#[cfg(test)]
pub(crate) fn record_lines(record: &PruneLogRecord) -> Vec<Line<'static>> {
    let diffs = record
        .items
        .iter()
        .map(crate::legacy_core::smart_prune_log::PruneLogItem::diff)
        .collect::<Vec<_>>();
    record_lines_with_diffs(record, &diffs)
}

fn record_header_lines(record: &PruneLogRecord) -> Vec<Line<'static>> {
    let summary = crate::legacy_core::smart_prune_log::PruneLogSummary::from(record);
    let total: Line<'static> = match (
        summary.estimated_source_tokens,
        summary.estimated_saved_tokens,
    ) {
        (Some(before), Some(saved)) => {
            let share = if before == 0 {
                0.0
            } else {
                saved as f64 * 100.0 / before as f64
            };
            format!("Estimated: saved {saved} of {before} tokens ({share:.1}%)")
                .bold()
                .into()
        }
        _ => "Estimated savings unavailable".dim().into(),
    };
    let mut lines = vec![
        safe_text(&record.heading()).bold().into(),
        total,
        Line::default(),
    ];
    if let Some(note) = &record.note {
        lines.push(safe_text(note).dim().into());
        lines.push(Line::default());
    }
    lines
}

fn record_item_lines(
    record: &PruneLogRecord,
    item: &crate::legacy_core::smart_prune_log::PruneLogItem,
    diff: Option<&str>,
) -> Vec<Line<'static>> {
    let summary = crate::legacy_core::smart_prune_log::PruneLogSummary::from(record);
    let mut lines = Vec::new();
    lines.push(safe_text(&item.description).bold().into());
    if summary.estimated_saved_tokens.is_some() {
        lines.push(
            format!(
                "~{} → ~{} tokens · {}",
                item.source_tokens,
                item.admitted_tokens,
                safe_text(&item.decision)
            )
            .dim()
            .into(),
        );
    } else {
        lines.push(safe_text(&item.decision).into());
    }
    let comparison = diff
        .map(diff_display_lines)
        .filter(|diff_lines| !diff_lines.is_empty());
    if summary.estimated_saved_tokens.is_none() {
        lines.push(
            "Committed admission evidence is unavailable; what the main model received is unknown."
                .dim()
                .into(),
        );
    } else if let Some(diff_lines) = comparison {
        lines.push(Line::styled(
            "Removed in red (-) · admitted or retained in green (+)",
            crate::style::section_style(),
        ));
        lines.extend(diff_lines);
    } else if let Some(compact) = &item.compact {
        lines.push(Line::styled(
            "Admitted output received by the main model",
            crate::style::section_style(),
        ));
        append_output_preview(&mut lines, compact);
        let comparison_notice =
            if item.original.len().saturating_add(compact.len()) > 16 * 1024 * 1024 {
                "Line-level comparison unavailable: original and admitted output exceed 16 MiB."
            } else {
                "A line-level comparison is unavailable for this record."
            };
        lines.push(comparison_notice.dim().into());
    } else {
        lines.push(Line::styled(
            "Original kept unchanged; Smart Prune removed nothing",
            crate::style::section_style(),
        ));
        append_output_preview(&mut lines, &item.original);
    }
    lines.push(Line::default());
    lines
}

#[cfg(test)]
pub(super) fn record_lines_with_diffs(
    record: &PruneLogRecord,
    diffs: &[Option<String>],
) -> Vec<Line<'static>> {
    let mut lines = record_header_lines(record);
    for (index, item) in record.items.iter().enumerate() {
        lines.extend(record_item_lines(
            record,
            item,
            diffs.get(index).and_then(Option::as_deref),
        ));
    }
    lines.push(safe_text(&record.identifiers()).dim().into());
    lines
}

// Keep interactive layout bounded even when retained tool output contains huge lines or many rows.
const MAX_PREVIEW_BYTES: usize = 256 * 1024;
const MAX_PREVIEW_LINES: usize = 2_000;

fn preview_lines(text: &str) -> (Vec<&str>, bool) {
    let mut end = text.len().min(MAX_PREVIEW_BYTES);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let mut source = text[..end].split('\n');
    let lines = source.by_ref().take(MAX_PREVIEW_LINES).collect();
    (lines, end < text.len() || source.next().is_some())
}

fn append_output_preview(lines: &mut Vec<Line<'static>>, text: &str) {
    let (preview, truncated) = preview_lines(text);
    lines.extend(preview.into_iter().map(admitted_display_line));
    if truncated {
        lines.push(
            "Output preview limited; full evidence remains in the audit log."
                .dim()
                .into(),
        );
    }
}

fn diff_display_lines(diff: &str) -> Vec<Line<'static>> {
    let mut in_hunk = false;
    let (preview, truncated) = preview_lines(diff);
    let mut lines: Vec<Line<'static>> = preview
        .into_iter()
        .filter_map(|line| {
            if line.starts_with("@@") {
                in_hunk = true;
                return Some(Line::from(safe_text(line)).dim());
            }
            if line.is_empty()
                || line.starts_with('\\')
                || line.starts_with("diff --git")
                || line.starts_with("index ")
                || (!in_hunk && (line.starts_with("---") || line.starts_with("+++")))
            {
                return None;
            }
            if let Some(removed) = line.strip_prefix('-') {
                return Some(Line::from(format!("-{}", safe_text(removed))).red());
            }
            if let Some(admitted) = line.strip_prefix('+') {
                return Some(admitted_display_line(admitted));
            }
            Some(admitted_display_line(
                line.strip_prefix(' ').unwrap_or(line),
            ))
        })
        .collect();
    if truncated {
        lines.push(
            "Comparison preview limited; full evidence remains in the audit log."
                .dim()
                .into(),
        );
    }
    lines
}

fn admitted_display_line(line: &str) -> Line<'static> {
    Line::from(format!("+{}", safe_text(line))).green()
}

fn safe_text(text: &str) -> String {
    text.chars()
        .map(|ch| {
            if ch.is_control() && ch != '\t' {
                '�'
            } else {
                ch
            }
        })
        .collect()
}

impl ChatWidget {
    pub(crate) fn open_smart_prune_log(&mut self) {
        let Some(thread_id) = self.thread_id() else {
            self.add_info_message(
                "Smart Prune log is available after this chat starts.".to_string(),
                None,
            );
            return;
        };
        let request_id = uuid::Uuid::new_v4();
        self.smart_prune_log_request = Some(request_id);
        self.smart_prune_detail_request = None;
        self.bottom_pane.show_selection_view(SelectionViewParams {
            view_id: Some(LOG_VIEW_ID),
            title: Some("Smart Prune log".to_string()),
            subtitle: Some("Loading this chat's attempts…".to_string()),
            footer_hint: Some(standard_popup_hint_line()),
            ..Default::default()
        });
        self.app_event_tx
            .send(AppEvent::Elpis(ElpisAppEvent::LoadSmartPruneLog(
                thread_id, request_id,
            )));
    }

    pub(crate) fn smart_prune_log_params(
        request_id: uuid::Uuid,
        mut records: Vec<PruneLogRecord>,
        unreadable: usize,
    ) -> SelectionViewParams {
        records.retain(PruneLogRecord::reduced_tokens);
        let initial_selected_idx = records.len().checked_sub(1).map(|index| index + 1);
        let empty = records.is_empty();
        let mut items: Vec<SelectionItem> = records
            .into_iter()
            .map(|record| {
                let summary = crate::legacy_core::smart_prune_log::PruneLogSummary::from(&record);
                let savings = summary.estimated_saved_tokens.map_or_else(
                    || "Savings unavailable".to_string(),
                    |saved| format!("~{saved} tokens saved"),
                );
                SelectionItem {
                    name: format!("{} · {}", record.timestamp, record.turn_label()),
                    search_value: Some(format!(
                        "{} {}",
                        record.heading(),
                        record
                            .items
                            .iter()
                            .map(|item| item.description.as_str())
                            .collect::<Vec<_>>()
                            .join(" ")
                    )),
                    description: Some(format!(
                        "{} · {} ({}) · {}",
                        savings,
                        record.model,
                        record.reasoning_effort,
                        record
                            .items
                            .first()
                            .map(|item| item.description.as_str())
                            .unwrap_or("Details unavailable")
                    )),
                    actions: vec![Box::new(move |tx| {
                        tx.send(AppEvent::Elpis(ElpisAppEvent::OpenSmartPruneRecord(
                            Box::new(record.clone()),
                        )));
                    })],
                    // Leave the history picker underneath the pager so Escape returns here.
                    dismiss_on_select: false,
                    ..Default::default()
                }
            })
            .collect();
        items.insert(
            0,
            SelectionItem {
                name: "All chats…".to_string(),
                description: Some("Browse Smart Prune evidence across chats".to_string()),
                actions: vec![Box::new(move |tx| {
                    tx.send(AppEvent::Elpis(ElpisAppEvent::OpenGlobalSmartPruneLog(
                        request_id, None,
                    )));
                })],
                dismiss_on_select: false,
                ..Default::default()
            },
        );
        SelectionViewParams {
            view_id: Some(LOG_VIEW_ID),
            title: Some("Smart Prune log".to_string()),
            subtitle: Some(
                if empty {
                    "No token savings recorded in this chat yet."
                } else {
                    "This chat · oldest first · Enter shows what was snipped"
                }
                .to_string(),
            ),
            items,
            initial_selected_idx,
            is_searchable: true,
            max_visible_rows: 12,
            footer_note: (unreadable > 0)
                .then(|| format!("{unreadable} unreadable audit record(s) skipped.").into()),
            footer_hint: Some(standard_popup_hint_line()),
            ..Default::default()
        }
    }

    pub(crate) fn finish_smart_prune_log(
        &mut self,
        request_id: uuid::Uuid,
        records: Result<(Vec<PruneLogRecord>, usize), String>,
    ) {
        if self.smart_prune_log_request != Some(request_id) {
            return;
        }
        let params = match records {
            Ok((records, unreadable)) => {
                Self::smart_prune_log_params(request_id, records, unreadable)
            }
            Err(error) => SelectionViewParams {
                view_id: Some(LOG_VIEW_ID),
                title: Some("Smart Prune log".to_string()),
                subtitle: Some(format!("Cannot read pruning evidence: {error}")),
                ..Default::default()
            },
        };
        // A late disk read must not reopen a picker the user already dismissed.
        self.bottom_pane
            .replace_selection_view_if_present(LOG_VIEW_ID, params);
    }

    pub(crate) fn open_global_smart_prune_log(&mut self, cursor: Option<String>) {
        let request_id = uuid::Uuid::new_v4();
        self.smart_prune_log_request = Some(request_id);
        self.smart_prune_detail_request = None;
        let params = SelectionViewParams {
            view_id: Some(GLOBAL_LOG_VIEW_ID),
            title: Some("Smart Prune log · All chats".to_string()),
            subtitle: Some("Loading attempts…".to_string()),
            footer_hint: Some(standard_popup_hint_line()),
            ..Default::default()
        };
        match self.bottom_pane.active_view_id() {
            Some(LOG_VIEW_ID) => {
                self.bottom_pane
                    .replace_selection_view_if_active(LOG_VIEW_ID, params);
            }
            Some(GLOBAL_LOG_VIEW_ID) => {
                self.bottom_pane
                    .replace_selection_view_if_active(GLOBAL_LOG_VIEW_ID, params);
            }
            _ => self.bottom_pane.show_selection_view(params),
        }
        self.app_event_tx
            .send(AppEvent::Elpis(ElpisAppEvent::LoadGlobalSmartPruneLog(
                request_id, cursor,
            )));
    }

    pub(crate) fn global_smart_prune_log_is_current(&self, request_id: uuid::Uuid) -> bool {
        self.smart_prune_log_request == Some(request_id)
            && self.bottom_pane.active_view_id() == Some(GLOBAL_LOG_VIEW_ID)
    }

    pub(crate) fn smart_prune_picker_is_current(&self, request_id: uuid::Uuid) -> bool {
        self.smart_prune_log_request == Some(request_id)
            && matches!(
                self.bottom_pane.active_view_id(),
                Some(LOG_VIEW_ID | GLOBAL_LOG_VIEW_ID)
            )
    }

    pub(crate) fn begin_global_smart_prune_detail(
        &mut self,
        request_id: uuid::Uuid,
    ) -> Option<uuid::Uuid> {
        if !self.global_smart_prune_log_is_current(request_id) {
            return None;
        }
        let detail_id = uuid::Uuid::new_v4();
        self.smart_prune_detail_request = Some(detail_id);
        Some(detail_id)
    }

    pub(crate) fn begin_local_smart_prune_detail(&mut self) -> (uuid::Uuid, Option<uuid::Uuid>) {
        let detail_id = uuid::Uuid::new_v4();
        self.smart_prune_detail_request = Some(detail_id);
        let picker = (self.bottom_pane.active_view_id() == Some(LOG_VIEW_ID))
            .then_some(self.smart_prune_log_request)
            .flatten();
        (detail_id, picker)
    }

    pub(crate) fn local_smart_prune_detail_is_current(
        &self,
        detail_id: uuid::Uuid,
        picker: Option<uuid::Uuid>,
    ) -> bool {
        self.smart_prune_detail_request == Some(detail_id)
            && picker.is_none_or(|request_id| {
                self.smart_prune_log_request == Some(request_id)
                    && self.bottom_pane.active_view_id() == Some(LOG_VIEW_ID)
            })
    }

    pub(crate) fn global_smart_prune_detail_is_current(
        &self,
        request_id: uuid::Uuid,
        detail_id: uuid::Uuid,
    ) -> bool {
        self.global_smart_prune_log_is_current(request_id)
            && self.smart_prune_detail_request == Some(detail_id)
    }

    pub(crate) fn finish_global_smart_prune_log(
        &mut self,
        request_id: uuid::Uuid,
        result: Result<crate::legacy_core::smart_prune_log::PruneLogPage, String>,
    ) {
        if !self.global_smart_prune_log_is_current(request_id) {
            return;
        }
        let params = match result {
            Ok(page) => {
                let empty = page.data.is_empty();
                let mut items: Vec<SelectionItem> = page
                    .data
                    .into_iter()
                    .map(|record| {
                        let saved = record.estimated_saved_tokens.map_or_else(
                            || "Savings unavailable".to_string(),
                            |n| format!("~{n} tokens saved"),
                        );
                        let attempt_id = record.attempt_id.clone();
                        let thread_id = record.thread_id.clone();
                        SelectionItem {
                            name: format!(
                                "{} · {}",
                                safe_text(&record.timestamp),
                                safe_text(&record.chat_title)
                            ),
                            description: Some(format!("{} · {}", saved, safe_text(&record.model))),
                            search_value: Some(format!(
                                "{} {} {}",
                                record.chat_title, record.thread_id, record.model
                            )),
                            actions: vec![Box::new(move |tx| {
                                tx.send(AppEvent::Elpis(
                                    ElpisAppEvent::ReadGlobalSmartPruneRecord(
                                        request_id,
                                        attempt_id.clone(),
                                        thread_id.clone(),
                                    ),
                                ));
                            })],
                            dismiss_on_select: false,
                            ..Default::default()
                        }
                    })
                    .collect();
                if let Some(cursor) = page.next_cursor {
                    items.push(SelectionItem {
                        name: "Next page…".to_string(),
                        actions: vec![Box::new(move |tx| {
                            tx.send(AppEvent::Elpis(ElpisAppEvent::OpenGlobalSmartPruneLog(
                                request_id,
                                Some(cursor.clone()),
                            )));
                        })],
                        dismiss_on_select: false,
                        ..Default::default()
                    });
                }
                SelectionViewParams {
                    view_id: Some(GLOBAL_LOG_VIEW_ID),
                    title: Some("Smart Prune log · All chats".to_string()),
                    subtitle: Some(
                        if empty {
                            "No token savings recorded yet."
                        } else {
                            "All chats · newest first · Enter opens the evidence"
                        }
                        .to_string(),
                    ),
                    items,
                    is_searchable: true,
                    max_visible_rows: 12,
                    footer_note: (page.unreadable > 0).then(|| {
                        format!("{} unreadable audit record(s) skipped.", page.unreadable).into()
                    }),
                    footer_hint: Some(standard_popup_hint_line()),
                    ..Default::default()
                }
            }
            Err(error) => SelectionViewParams {
                view_id: Some(GLOBAL_LOG_VIEW_ID),
                title: Some("Smart Prune log · All chats".to_string()),
                subtitle: Some(format!("Cannot read pruning evidence: {error}")),
                ..Default::default()
            },
        };
        self.bottom_pane
            .replace_selection_view_if_active(GLOBAL_LOG_VIEW_ID, params);
    }
}

pub(crate) const INLINE_LINK_PREFIX: &str = "https://elpis.invalid/smart-prune/";
pub(crate) const INLINE_LOG_LINK: &str = "https://elpis.invalid/smart-prune/log";

/// Keep the original destination even as later notifications arrive.
#[derive(Debug)]
pub(crate) struct SmartPruneSummaryCell(pub(crate) Line<'static>, pub(crate) Option<String>);

impl crate::history_cell::HistoryCell for SmartPruneSummaryCell {
    fn display_lines(&self, _width: u16) -> Vec<Line<'static>> {
        vec![self.0.clone()]
    }

    fn raw_lines(&self) -> Vec<Line<'static>> {
        self.display_lines(u16::MAX)
    }

    fn display_hyperlink_lines(
        &self,
        _width: u16,
    ) -> Vec<crate::terminal_hyperlinks::HyperlinkLine> {
        let mut line = crate::terminal_hyperlinks::HyperlinkLine::new(Line::default());
        let target = self
            .1
            .as_deref()
            .map(|id| format!("{INLINE_LINK_PREFIX}{}/", urlencoding::encode(id)));
        for span in &self.0.spans {
            line.push_action_span(span.clone(), target.as_deref().unwrap_or(INLINE_LOG_LINK));
        }
        vec![line]
    }
    fn transcript_hyperlink_lines(
        &self,
        width: u16,
    ) -> Vec<crate::terminal_hyperlinks::HyperlinkLine> {
        self.display_hyperlink_lines(width)
    }
}

#[derive(Debug)]
pub(crate) struct SmartPruneCell(pub(crate) codex_protocol::elpis_smart_prune::SmartPruneEvent);

impl crate::history_cell::HistoryCell for SmartPruneCell {
    fn display_lines(&self, _width: u16) -> Vec<Line<'static>> {
        vec![Line::from(
            format!(
                "{} · open transcript to view record",
                safe_text(&self.0.summary())
            )
            .dim(),
        )]
    }
    fn raw_lines(&self) -> Vec<Line<'static>> {
        self.display_lines(u16::MAX)
    }
    fn display_hyperlink_lines(
        &self,
        _width: u16,
    ) -> Vec<crate::terminal_hyperlinks::HyperlinkLine> {
        let mut line = crate::terminal_hyperlinks::HyperlinkLine::new(Line::default());
        let url = format!(
            "{INLINE_LINK_PREFIX}{}/{}",
            urlencoding::encode(&self.0.attempt_id),
            urlencoding::encode(&self.0.call_id)
        );
        line.push_action_span(
            format!(
                "{} · open transcript to view record",
                safe_text(&self.0.summary())
            )
            .dim(),
            &url,
        );
        vec![line]
    }
    fn transcript_hyperlink_lines(
        &self,
        width: u16,
    ) -> Vec<crate::terminal_hyperlinks::HyperlinkLine> {
        self.display_hyperlink_lines(width)
    }
}

#[derive(Debug)]
struct RecordItemCell {
    id: String,
    lines: Vec<Line<'static>>,
}

impl HistoryCell for RecordItemCell {
    fn disclosure_after_first_line(&self) -> bool {
        true
    }

    fn activity_ids(&self) -> Vec<String> {
        vec![self.id.clone()]
    }

    fn display_lines(&self, _width: u16) -> Vec<Line<'static>> {
        self.lines.first().cloned().into_iter().collect()
    }

    fn transcript_lines(&self, _width: u16) -> Vec<Line<'static>> {
        self.lines.clone()
    }

    fn raw_lines(&self) -> Vec<Line<'static>> {
        self.lines.clone()
    }
}

pub(super) fn record_cells(
    record: &PruneLogRecord,
    diffs: &[Option<String>],
) -> (Vec<std::sync::Arc<dyn HistoryCell>>, Vec<String>) {
    use std::sync::Arc;
    let mut cells: Vec<Arc<dyn HistoryCell>> = vec![Arc::new(
        crate::history_cell::PlainHistoryCell::new(record_header_lines(record)),
    )];
    let mut activities = Vec::new();
    for (index, item) in record.items.iter().enumerate() {
        let id = format!("smart-prune-record:{}:{index}", record.attempt_id);
        activities.push(id.clone());
        cells.push(Arc::new(RecordItemCell {
            id,
            lines: record_item_lines(record, item, diffs.get(index).and_then(Option::as_deref)),
        }));
    }
    cells.push(Arc::new(crate::history_cell::PlainHistoryCell::new(vec![
        safe_text(&record.identifiers()).dim().into(),
    ])));
    (cells, activities)
}

impl ChatWidget {
    pub(crate) fn on_smart_prune(
        &mut self,
        prune: codex_protocol::elpis_smart_prune::SmartPruneEvent,
    ) {
        self.flush_active_cell();
        self.add_to_history(SmartPruneCell(prune));
    }
}

/// Attach a late batch decision to the retained call rather than the newest sibling.
pub(crate) fn attach_to_tool(
    cells: &mut [std::sync::Arc<dyn crate::history_cell::HistoryCell>],
    prune: &codex_protocol::elpis_smart_prune::SmartPruneEvent,
) -> bool {
    let Some(cell) = cells.iter_mut().rev().find(|cell| {
        cell.activity_ids().iter().any(|id| {
            id.split_once(':')
                .is_some_and(|(_, call)| call == prune.call_id)
        })
    }) else {
        return false;
    };
    let (inner, mut rows) = if let Some(attached) = cell.as_any().downcast_ref::<PrunedToolCell>() {
        (attached.inner.clone(), attached.rows.clone())
    } else {
        (cell.clone(), Vec::new())
    };
    if !rows.iter().any(|row| row.item_id() == prune.item_id()) {
        rows.push(prune.clone());
    }
    *cell = std::sync::Arc::new(PrunedToolCell { inner, rows });
    true
}

#[derive(Debug)]
struct PrunedToolCell {
    inner: std::sync::Arc<dyn crate::history_cell::HistoryCell>,
    rows: Vec<codex_protocol::elpis_smart_prune::SmartPruneEvent>,
}
impl PrunedToolCell {
    fn rows(&self, width: u16) -> Vec<crate::terminal_hyperlinks::HyperlinkLine> {
        self.rows
            .iter()
            .flat_map(|prune| SmartPruneCell(prune.clone()).display_hyperlink_lines(width))
            .collect()
    }

    fn exec_lines(
        &self,
        width: u16,
        mode: crate::history_cell::HistoryRenderMode,
    ) -> Option<Vec<crate::terminal_hyperlinks::HyperlinkLine>> {
        let exec = self
            .inner
            .as_any()
            .downcast_ref::<crate::exec_cell::ExecCell>()?;
        let rows = self
            .rows
            .iter()
            .map(|prune| {
                (
                    prune.call_id.clone(),
                    SmartPruneCell(prune.clone()).display_hyperlink_lines(width),
                )
            })
            .collect::<Vec<_>>();
        Some(exec.detailed_lines_with_prunes(width, mode, &rows))
    }
}
impl crate::history_cell::HistoryCell for PrunedToolCell {
    fn activity_ids(&self) -> Vec<String> {
        self.inner.activity_ids()
    }
    fn activity_disclosure(&self, width: u16) -> Option<crate::history_cell::ActivityDisclosure> {
        self.inner.activity_disclosure(width)
    }
    fn has_stable_transcript_height(&self) -> bool {
        self.inner.has_stable_transcript_height()
    }
    fn transcript_animation_tick(&self) -> Option<u64> {
        self.inner.transcript_animation_tick()
    }
    fn is_stream_continuation(&self) -> bool {
        self.inner.is_stream_continuation()
    }
    fn compact_hyperlink_lines(
        &self,
        width: u16,
    ) -> Vec<crate::terminal_hyperlinks::HyperlinkLine> {
        let mut lines = self.inner.compact_hyperlink_lines(width);
        lines.extend(self.rows(width));
        lines
    }
    fn display_lines(&self, width: u16) -> Vec<Line<'static>> {
        crate::terminal_hyperlinks::visible_lines(self.display_hyperlink_lines(width))
    }
    fn display_hyperlink_lines(
        &self,
        width: u16,
    ) -> Vec<crate::terminal_hyperlinks::HyperlinkLine> {
        let mut lines = self.inner.display_hyperlink_lines(width);
        lines.extend(self.rows(width));
        lines
    }
    fn transcript_hyperlink_lines(
        &self,
        width: u16,
    ) -> Vec<crate::terminal_hyperlinks::HyperlinkLine> {
        if let Some(lines) = self.exec_lines(width, crate::history_cell::HistoryRenderMode::Rich) {
            return lines;
        }
        let mut lines = self.inner.transcript_hyperlink_lines(width);
        lines.extend(self.rows(width));
        lines
    }
    fn expanded_hyperlink_lines(
        &self,
        width: u16,
    ) -> Vec<crate::terminal_hyperlinks::HyperlinkLine> {
        if let Some(lines) = self.exec_lines(width, crate::history_cell::HistoryRenderMode::Rich) {
            return lines;
        }
        let mut lines = self.inner.expanded_hyperlink_lines(width);
        lines.extend(self.rows(width));
        lines
    }
    fn raw_lines(&self) -> Vec<Line<'static>> {
        if let Some(lines) = self.exec_lines(u16::MAX, crate::history_cell::HistoryRenderMode::Raw)
        {
            return crate::history_cell::plain_lines(crate::terminal_hyperlinks::visible_lines(
                lines,
            ));
        }
        let mut lines = self.inner.raw_lines();
        lines.extend(
            self.rows
                .iter()
                .flat_map(|prune| SmartPruneCell(prune.clone()).raw_lines()),
        );
        lines
    }
}
