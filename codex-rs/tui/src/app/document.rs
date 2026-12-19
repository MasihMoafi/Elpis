//! A click may preview a workspace document. Rendering a reply never reads a file.

use super::App;
use crate::app_event::AppEvent;
use ratatui::text::Line;
use std::io::Read;
use std::path::Path;

impl App {
    pub(super) fn preview_document(&mut self, path: &str, width: u16) {
        let Some(thread_id) = self.active_thread_id() else {
            return;
        };
        if crate::uses_remote_workspace_or_environment(
            &self.app_server_target,
            self.environment_manager.as_ref(),
        ) {
            self.chat_widget
                .add_error_message("Local previews are unavailable in remote workspaces.".into());
            return;
        }
        let cwd = self.chat_widget.config_ref().cwd.to_path_buf();
        let path = Path::new(path).to_owned();
        let tx = self.app_event_tx.clone();
        tokio::task::spawn_blocking(move || {
            let name = path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned();
            let result = match load(&cwd, &path, width) {
                Ok(Some(lines)) => Ok(lines),
                Ok(None) => return,
                Err(error) => Err(format!("Could not open {name}: {error}")),
            };
            tx.send(AppEvent::DocumentLoaded {
                thread_id,
                name,
                result,
            });
        });
    }
}

fn load(cwd: &Path, path: &Path, width: u16) -> color_eyre::Result<Option<Vec<Line<'static>>>> {
    use color_eyre::eyre::ensure;

    let root = cwd.canonicalize()?;
    let target = root.join(path).canonicalize()?;
    let relative = target.strip_prefix(&root)?;
    ensure!(
        !relative
            .iter()
            .any(|part| part.to_string_lossy().starts_with('.'))
            && target.extension() == path.extension()
            && target.is_file(),
        "choose a regular, visible file inside this workspace"
    );
    let extension = target
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default();
    if extension.eq_ignore_ascii_case("html") || extension.eq_ignore_ascii_case("htm") {
        let url = url::Url::from_file_path(target)
            .map_err(|()| color_eyre::eyre::eyre!("invalid browser path"))?;
        webbrowser::open(url.as_str())?;
        return Ok(None);
    }

    // The static pager materializes every styled line. Bound both input and layout work.
    const LIMIT: u64 = 512 * 1024;
    let mut options = std::fs::File::options();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW);
    }
    let file = options.open(&target)?;
    let metadata = file.metadata()?;
    ensure!(
        metadata.is_file() && metadata.len() <= LIMIT,
        "preview limit is 512 KiB"
    );
    let mut text = String::new();
    file.take(LIMIT + 1).read_to_string(&mut text)?;
    ensure!(
        text.len() as u64 <= LIMIT && text.lines().count() <= 16_384 && !text.contains('\0'),
        "file is too large or contains binary data"
    );
    text.retain(|c| !c.is_control() || matches!(c, '\n' | '\t'));
    let mut lines = Vec::new();
    if extension.eq_ignore_ascii_case("txt") {
        lines.extend(text.lines().map(|line| Line::from(line.to_owned())));
    } else {
        crate::markdown::append_markdown(
            &text,
            Some(usize::from(width.saturating_sub(4).max(1))),
            target.parent(),
            &mut lines,
        );
    }
    Ok(Some(lines))
}
