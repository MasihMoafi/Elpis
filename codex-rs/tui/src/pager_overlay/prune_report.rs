//! Actions for the read-only Smart Prune report. HTML uses the same bounded evidence as the pager.
use super::*;
use crossterm::event::{KeyEventKind, MouseButton, MouseEventKind};
use ratatui::layout::Position;
use ratatui::style::Color;
use sha2::{Digest, Sha256};
use std::io::Write;
use std::path::{Path, PathBuf};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum ReportAction {
    Press,
    Close,
    OpenHtml,
}

#[derive(Default)]
pub(super) struct ReportControls {
    close: Rect,
    open: Rect,
    pressed: Option<ReportAction>,
    opening: Option<tokio::sync::oneshot::Receiver<String>>,
}

impl ReportControls {
    pub(super) fn render(&mut self, area: Rect, buf: &mut Buffer) {
        Clear.render(area, buf);
        let close = " Close [esc] ";
        let open = " Open HTML [o] ";
        self.close = Rect::new(
            area.right().saturating_sub(close.len() as u16).max(area.x),
            area.y,
            close.len() as u16,
            1,
        )
        .intersection(area);
        let available = self.close.x - area.x;
        self.open = if available >= open.len() as u16 {
            Rect::new(
                self.close.x - open.len() as u16,
                area.y,
                open.len() as u16,
                area.height,
            )
        } else {
            Rect::default()
        };
        " Smart Prune".bold().render(area, buf);
        open.underlined().render(self.open, buf);
        close.reversed().render(self.close, buf);
    }

    pub(super) fn action(&mut self, event: &TuiEvent, editing: bool) -> Option<ReportAction> {
        match event {
            TuiEvent::Key(key) if key.kind == KeyEventKind::Press && key.modifiers.is_empty() => {
                match key.code {
                    KeyCode::Esc => Some(ReportAction::Close),
                    KeyCode::Char('o') if !editing => Some(ReportAction::OpenHtml),
                    _ => None,
                }
            }
            TuiEvent::Mouse(mouse) => {
                let point = Position::new(mouse.column, mouse.row);
                let target = if self.close.contains(point) {
                    Some(ReportAction::Close)
                } else if self.open.contains(point) {
                    Some(ReportAction::OpenHtml)
                } else {
                    None
                };
                match mouse.kind {
                    MouseEventKind::Down(MouseButton::Left) => {
                        self.pressed = target;
                        target.map(|_| ReportAction::Press)
                    }
                    MouseEventKind::Up(MouseButton::Left) => {
                        let pressed = self.pressed.take()?;
                        Some(if target == Some(pressed) {
                            pressed
                        } else {
                            ReportAction::Press
                        })
                    }
                    MouseEventKind::Drag(MouseButton::Left) if self.pressed.is_some() => {
                        Some(ReportAction::Press)
                    }
                    _ => None,
                }
            }
            TuiEvent::FocusLost | TuiEvent::Resize(_) => {
                self.pressed = None;
                None
            }
            _ => None,
        }
    }

    pub(super) fn open_html(
        &mut self,
        cells: &[Arc<dyn HistoryCell>],
        frames: crate::tui::FrameRequester,
    ) {
        if self.opening.is_some() {
            return;
        }
        let cells = cells.to_vec();
        let (sender, receiver) = tokio::sync::oneshot::channel();
        self.opening = Some(receiver);
        tokio::task::spawn_blocking(move || {
            let _ = sender.send(open_report(&cells));
            frames.schedule_frame();
        });
    }

    pub(super) fn take_notice(&mut self) -> Option<String> {
        use tokio::sync::oneshot::error::TryRecvError;
        let notice = match self.opening.as_mut()?.try_recv() {
            Ok(notice) => notice,
            Err(TryRecvError::Closed) => "Could not finish opening the report".to_string(),
            Err(TryRecvError::Empty) => return None,
        };
        self.opening = None;
        Some(notice)
    }
}

fn open_report(cells: &[Arc<dyn HistoryCell>]) -> String {
    // Confined desktop browsers can read downloads, but may reject files under the app's hidden home.
    let Some(downloads) =
        dirs::download_dir().or_else(|| dirs::home_dir().map(|home| home.join("Downloads")))
    else {
        return "Could not locate your Downloads folder".to_string();
    };
    let directory = downloads.join("Elpis").join("Smart Prune");
    let path = match save_html(&directory, &report_html(cells)) {
        Ok(path) => path,
        Err(error) => return format!("Could not save HTML: {error}"),
    };
    let Ok(url) = url::Url::from_file_path(&path) else {
        return format!("Saved {}", path.display());
    };
    match webbrowser::open(url.as_str()) {
        Ok(()) => format!("Opened {}", path.display()),
        Err(error) => format!("Saved {} · Browser could not open: {error}", path.display()),
    }
}

fn save_html(directory: &Path, html: &str) -> Result<PathBuf> {
    std::fs::create_dir_all(directory)?;
    let digest = Sha256::digest(html.as_bytes());
    let path = directory.join(format!("smart-prune-{digest:x}.html"));
    let mut file = tempfile::NamedTempFile::new_in(directory)?;
    file.write_all(html.as_bytes())?;
    file.persist(&path)?;
    Ok(path)
}

fn escaped(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

pub(super) fn report_html(cells: &[Arc<dyn HistoryCell>]) -> String {
    let mut html = String::from(include_str!("prune_report_header.html"));
    for (index, cell) in cells.iter().enumerate() {
        let lines = cell.transcript_lines(u16::MAX);
        if index == 0 || index + 1 == cells.len() {
            if index > 0 {
                html.push_str("<footer>");
            }
            for line in lines {
                html.push_str(&format!("<p>{}</p>", escaped(&line.to_string())));
            }
            if index > 0 {
                html.push_str("</footer>");
            }
        } else if let Some((heading, body)) = lines.split_first() {
            html.push_str(if index == 1 {
                "<details open>"
            } else {
                "<details>"
            });
            html.push_str(&format!(
                "<summary>{}</summary>",
                escaped(&heading.to_string())
            ));
            for line in body {
                let class = match line.style.fg {
                    Some(Color::Red) => " class=\"removed\"",
                    Some(Color::Green) => " class=\"admitted\"",
                    _ => "",
                };
                html.push_str(&format!("<pre{class}>{}</pre>", escaped(&line.to_string())));
            }
            html.push_str("</details>");
        }
    }
    html.push_str("</main></body></html>");
    html
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::history_cell::PlainHistoryCell;

    #[test]
    fn html_folds_tools_escapes_their_text_and_preserves_diff_signs() {
        let cell = |lines| Arc::new(PlainHistoryCell::new(lines)) as Arc<dyn HistoryCell>;
        let cells = vec![
            cell(vec!["Saved 8 tokens".into()]),
            cell(vec![
                "shell: <img>".into(),
                Line::from("-<script>").red(),
                Line::from("+ok & safe").green(),
            ]),
            cell(vec!["Second tool".into()]),
            cell(vec!["Attempt 1".into()]),
        ];
        let html = report_html(&cells);
        assert!(html.contains("<details open><summary>shell: &lt;img&gt;</summary>"));
        assert!(html.contains("<details><summary>Second tool</summary>"));
        assert!(html.contains("class=\"removed\">-&lt;script&gt;"));
        assert!(html.contains("class=\"admitted\">+ok &amp; safe"));
        let directory = tempfile::tempdir().unwrap();
        let path = save_html(directory.path(), &html).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), html);
        assert_eq!(save_html(directory.path(), &html).unwrap(), path);
    }
}
