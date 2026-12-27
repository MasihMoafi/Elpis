use std::fs::{self, File};
use std::io::{self, ErrorKind, Write};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

pub const NAME: &str = "board.excalidraw";
const EMPTY: &str = r#"{"type":"excalidraw","version":2,"elements":[],"appState":{},"files":{}}"#;

#[derive(Clone, Copy, PartialEq)]
struct Revision(u64, i64, i64);

fn revision(path: &Path) -> io::Result<Option<Revision>> {
    match path.symlink_metadata() {
        Ok(meta) if meta.is_file() && meta.nlink() == 1 && meta.mode() & 0o077 == 0 => {
            if meta.len() > super::protocol::MAX_PACKET as u64 {
                return Err(io::Error::other("This drawing is too large to open."));
            }
            Ok(Some(Revision(meta.ino(), meta.ctime(), meta.ctime_nsec())))
        }
        Ok(_) => Err(io::Error::other(
            "Expected a private, regular drawing file.",
        )),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

pub struct Document {
    profile: PathBuf,
    saved: Option<Revision>,
    pub text: String,
    pub dirty: bool,
}

fn validate(text: &str) -> io::Result<()> {
    let data: serde_json::Value = serde_json::from_str(text)?;
    if data["type"] != "excalidraw" || !data["elements"].is_array() {
        return Err(io::Error::other(
            "The board file is not an Excalidraw drawing.",
        ));
    }
    Ok(())
}

impl Document {
    pub fn open(profile: &Path) -> io::Result<Self> {
        let path = profile.join(NAME);
        let saved = revision(&path)?;
        let text = if saved.is_some() {
            let text = fs::read_to_string(&path)?;
            validate(&text)?;
            if saved != revision(&path)? {
                return Err(io::Error::other(
                    "The drawing changed while opening. Retry.",
                ));
            }
            text
        } else {
            EMPTY.to_owned()
        };
        Ok(Self {
            profile: profile.to_owned(),
            saved,
            text,
            dirty: false,
        })
    }

    pub fn update(&mut self, text: String) -> io::Result<()> {
        if self.text != text {
            validate(&text)?;
            self.text = text;
            self.dirty = true;
        }
        Ok(())
    }

    fn staged(&self) -> io::Result<tempfile::NamedTempFile> {
        let mut file = tempfile::Builder::new()
            .prefix("board-recovered-")
            .suffix(".partial")
            .tempfile_in(&self.profile)?;
        file.write_all(self.text.as_bytes())?;
        file.as_file().sync_all()?;
        Ok(file)
    }

    pub fn save(&mut self) -> io::Result<()> {
        if !self.dirty {
            return Ok(());
        }
        let path = self.profile.join(NAME);
        let file = self.staged()?;
        if self.saved != revision(&path)? {
            return Err(io::Error::other("The drawing changed outside Elpis."));
        }
        let saved = if self.saved.is_none() {
            file.persist_noclobber(&path)
        } else {
            file.persist(&path)
        }
        .map_err(|error| error.error)?;
        // Read the inode we wrote, even if another editor replaces the path.
        let meta = saved.metadata()?;
        self.saved = Some(Revision(meta.ino(), meta.ctime(), meta.ctime_nsec()));
        File::open(&self.profile)?.sync_all()?;
        self.dirty = false;
        Ok(())
    }

    pub fn save_copy(&self) -> io::Result<PathBuf> {
        let file = self.staged()?;
        let path = file.path().with_extension("excalidraw");
        file.persist_noclobber(&path).map_err(|error| error.error)?;
        File::open(&self.profile)?.sync_all()?;
        Ok(path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drawing_reopens_and_preserves_a_competing_edit() {
        let profile = tempfile::tempdir().unwrap();
        let mut board = Document::open(profile.path()).unwrap();
        board
            .update(EMPTY.replace("[]", r#"[{"text":"سلام"}]"#))
            .unwrap();
        board.save().unwrap();
        let mut reopened = Document::open(profile.path()).unwrap();
        assert_eq!(reopened.text, board.text);
        let mut replacement = Document::open(profile.path()).unwrap();
        replacement.update(EMPTY.into()).unwrap();
        replacement.save().unwrap();
        reopened.update(format!("{}\n", board.text)).unwrap();
        assert!(reopened.save().is_err());
        assert!(reopened.dirty);
        let copy = reopened.save_copy().unwrap();
        assert_eq!(fs::read_to_string(copy).unwrap(), reopened.text);
        assert_eq!(Document::open(profile.path()).unwrap().text, EMPTY);
    }

    #[test]
    fn refuses_redirected_or_damaged_drawing() {
        let profile = tempfile::tempdir().unwrap();
        let mut board = Document::open(profile.path()).unwrap();
        let path = profile.path().join(NAME);
        let target = profile.path().join("unrelated");
        fs::write(&target, b"private").unwrap();
        std::os::unix::fs::symlink(&target, &path).unwrap();
        board.update(format!("{EMPTY}\n")).unwrap();
        assert!(board.update("{}".into()).is_err());
        assert_eq!(board.text, format!("{EMPTY}\n"));
        assert!(board.save().is_err());
        assert!(Document::open(profile.path()).is_err());
        assert_eq!(fs::read(target).unwrap(), b"private");
        fs::remove_file(&path).unwrap();
        let mut damaged = tempfile::NamedTempFile::new_in(profile.path()).unwrap();
        damaged.write_all(b"{}").unwrap();
        damaged.persist(&path).unwrap();
        assert!(Document::open(profile.path()).is_err());
    }
}
