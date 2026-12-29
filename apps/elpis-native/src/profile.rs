use crate::chat_state::Chat;
use crate::session::{Message, Mode};
use serde::{Deserialize, Serialize};
use std::cell::Cell;
use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io::{self, ErrorKind, Write};
use std::os::fd::AsRawFd;
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};

pub struct Profile {
    directory: File,
    snapshot: Cell<Option<(u64, i64, i64)>>,
    project: PathBuf,
    mode: Mode,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Workspace<T> {
    version: u32,
    project: PathBuf,
    demo: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    fx: bool,
    selected: usize,
    chats: Vec<T>,
}

#[derive(Serialize)]
struct SavedChat<'a> {
    id: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pair: Option<&'a crate::chat_state::Pair>,
    title: &'a str,
    draft: &'a str,
    busy: bool,
    thread: Option<&'a str>,
    pending: Option<&'a str>,
    messages: &'a [Message],
}

fn invalid(message: &'static str) -> io::Error {
    io::Error::new(ErrorKind::InvalidData, message)
}

fn validate(chats: &[Chat], selected: usize, demo: bool) -> io::Result<()> {
    if selected >= chats.len() {
        return Err(invalid("Invalid selected chat"));
    }
    let mut ids = HashSet::new();
    let mut threads = HashSet::new();
    for chat in chats {
        if chat.id.trim().is_empty() || !ids.insert(&chat.id) {
            return Err(invalid("Missing or repeated chat identifier"));
        }
        if let Some(thread) = &chat.thread
            && (demo || thread.trim().is_empty() || !threads.insert(thread))
        {
            return Err(invalid("Invalid or repeated engine thread"));
        }
    }
    Ok(())
}

// Old clients discard unknown chat fields. They must refuse a paired
// workspace rather than erase peer identities on the next draft save.
fn workspace_version(chats: &[Chat]) -> u32 {
    if chats.iter().any(|chat| chat.pair.is_some()) {
        2
    } else {
        1
    }
}

fn validate_pairs(chats: &[Chat], mode: Mode) -> io::Result<()> {
    if workspace_version(chats) == 1 {
        return Ok(());
    }
    let by_id: std::collections::HashMap<_, _> = chats
        .iter()
        .enumerate()
        .map(|(i, c)| (c.id.as_str(), (i, c)))
        .collect();
    for (i, c) in chats.iter().enumerate() {
        let Some(link) = &c.pair else { continue };
        let valid = mode == Mode::Fx
            && link.peer != c.id
            && by_id
                .get(link.parent.as_str())
                .is_some_and(|(parent, _)| *parent < i)
            && by_id
                .get(link.peer.as_str())
                .and_then(|(_, other)| other.pair.as_ref())
                .is_some_and(|reverse| reverse.parent == link.parent && reverse.peer == c.id);
        if !valid {
            return Err(invalid(
                "Broken agent pairing. Open the original workspace.",
            ));
        }
    }
    Ok(())
}

impl Profile {
    pub fn open(dir: &Path, project: &Path, mode: Mode) -> io::Result<Self> {
        let project = project.canonicalize()?;
        if !project.is_dir() {
            return Err(invalid("Expected a project directory"));
        }
        let dir: PathBuf = std::path::absolute(dir)?.components().collect();
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&dir)?;
        if let Some(parent) = dir.parent() {
            let mode = parent.metadata()?.mode();
            if mode & 0o022 != 0 && mode & 0o1000 == 0 {
                return Err(invalid("Profile parent directory permits other writers"));
            }
        }
        let metadata = dir.symlink_metadata()?;
        if !metadata.is_dir() || metadata.mode() & 0o077 != 0 {
            return Err(invalid(
                "Use a private profile directory with permissions 0700",
            ));
        }
        let directory = File::open(&dir)?;
        let opened = directory.metadata()?;
        if (opened.dev(), opened.ino()) != (metadata.dev(), metadata.ino()) {
            return Err(invalid("Profile directory changed while opening"));
        }
        // Renaming workspace.json must never release the single-writer lock.
        directory
            .try_lock()
            .map_err(|error| io::Error::other(format!("Cannot lock profile directory: {error}")))?;
        Ok(Self {
            directory,
            project,
            mode,
            snapshot: Cell::new(None),
        })
    }

    pub fn directory_path(&self) -> PathBuf {
        PathBuf::from(format!("/proc/self/fd/{}", self.directory.as_raw_fd()))
    }

    fn path(&self) -> PathBuf {
        self.directory_path().join("workspace.json")
    }

    fn revision(&self) -> io::Result<Option<(u64, i64, i64)>> {
        match self.path().symlink_metadata() {
            Ok(meta) if meta.is_file() && meta.nlink() == 1 && meta.mode() & 0o077 == 0 => {
                Ok(Some((meta.ino(), meta.ctime(), meta.ctime_nsec())))
            }
            Ok(_) => Err(invalid("Expected a private regular workspace file")),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }

    pub fn load(&self) -> io::Result<(Vec<Chat>, usize)> {
        let revision = self.revision()?;
        if revision.is_none() {
            self.snapshot.set(None);
            return Ok((Vec::new(), 0));
        }
        let workspace: Workspace<Chat> = serde_json::from_slice(&fs::read(self.path())?)?;
        if workspace.version != workspace_version(&workspace.chats) {
            return Err(invalid("Unsupported workspace version"));
        }
        if workspace.project != self.project
            || workspace.demo != (self.mode == Mode::Demo)
            || workspace.fx != (self.mode == Mode::Fx)
        {
            return Err(invalid("Profile belongs to another project or mode"));
        }
        validate(
            &workspace.chats,
            workspace.selected,
            self.mode == Mode::Demo,
        )?;
        validate_pairs(&workspace.chats, self.mode)?;
        if self.mode != Mode::Demo && workspace.chats.iter().any(|chat| !chat.messages.is_empty()) {
            return Err(invalid("Engine messages must come from the engine"));
        }
        self.snapshot.set(revision);
        Ok((workspace.chats, workspace.selected))
    }

    pub fn save(&self, chats: &[Chat], selected: usize) -> io::Result<()> {
        validate(chats, selected, self.mode == Mode::Demo)?;
        validate_pairs(chats, self.mode)?;
        let workspace = Workspace {
            version: workspace_version(chats),
            project: self.project.clone(),
            demo: self.mode == Mode::Demo,
            fx: self.mode == Mode::Fx,
            selected,
            chats: chats
                .iter()
                .map(|chat| SavedChat {
                    id: &chat.id,
                    pair: chat.pair.as_ref(),
                    title: &chat.title,
                    draft: &chat.draft,
                    busy: chat.busy,
                    thread: chat.thread.as_deref(),
                    pending: chat.pending.as_deref(),
                    messages: if self.mode == Mode::Demo {
                        &chat.messages
                    } else {
                        &[]
                    },
                })
                .collect(),
        };
        let bytes = serde_json::to_vec(&workspace)?;
        if self.revision()? != self.snapshot.get() {
            return Err(invalid(
                "Workspace changed on disk. Reopen the profile before saving",
            ));
        }
        let path = self.path();
        let temp = path.with_extension(format!("{}.partial", std::process::id()));
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&temp)?;
        let result = (|| {
            file.write_all(&bytes)?;
            file.sync_all()?;
            fs::rename(&temp, path)?;
            self.snapshot.set(self.revision()?);
            self.directory.sync_all()
        })();
        if result.is_err() {
            let _ = fs::remove_file(temp);
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct Fixture(PathBuf);

    impl Fixture {
        fn new() -> Self {
            static NEXT: AtomicUsize = AtomicUsize::new(0);
            let dir = std::env::temp_dir().join(format!(
                "elpis-profile-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::DirBuilder::new().mode(0o700).create(&dir).unwrap();
            Self(dir)
        }

        fn open(&self, demo: bool) -> io::Result<Profile> {
            Profile::open(
                &self.0.join("profile"),
                &self.0,
                if demo { Mode::Demo } else { Mode::Server },
            )
        }

        fn file(&self) -> PathBuf {
            self.0.join("profile/workspace.json")
        }
    }

    #[test]
    fn provider_profiles_cannot_reuse_another_engines_threads() {
        let fixture = Fixture::new();
        let dir = fixture.0.join("profile");
        let store = Profile::open(&dir, &fixture.0, Mode::Fx).unwrap();
        let chat = Chat {
            id: "one".into(),
            thread: Some("saved-session".into()),
            draft: "unsent".into(),
            ..Chat::default()
        };
        store.save(&[chat], 0).unwrap();
        drop(store);
        for demo in [false, true] {
            assert!(fixture.open(demo).unwrap().load().is_err());
        }
        let restored = Profile::open(&dir, &fixture.0, Mode::Fx).unwrap();
        assert_eq!(restored.load().unwrap().0[0].draft, "unsent");
    }

    #[test]
    fn a_pair_survives_restart_and_a_forged_recipient_cannot_replace_it() {
        let fixture = Fixture::new();
        let dir = fixture.0.join("profile");
        let store = Profile::open(&dir, &fixture.0, Mode::Fx).unwrap();
        let mut state = crate::chat_state::ChatState::new(Mode::Fx, vec![], 0);
        state.new_pair();
        assert_eq!(state.selected, 1);
        assert!(state.chats[0].pair.is_none());
        store.save(&state.chats, 1).unwrap();
        let original = state.chats[1].pair.clone();
        state.chats[1].pair.as_mut().unwrap().peer = "chat-1".into();
        assert!(store.save(&state.chats, 1).is_err());
        drop(store);
        let reopened = Profile::open(&dir, &fixture.0, Mode::Fx).unwrap();
        assert_eq!(reopened.load().unwrap().0[1].pair, original);
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }

    fn chats() -> Vec<Chat> {
        vec![
            Chat {
                id: "a".into(),
                title: "First".into(),
                ..Chat::default()
            },
            Chat {
                id: "b".into(),
                title: "Second".into(),
                draft: "  سلام\n".into(),
                busy: true,
                pending: Some("outgoing".into()),
                messages: vec![Message {
                    role: "assistant".into(),
                    text: "partial reply".into(),
                }],
                ..Chat::default()
            },
        ]
    }

    #[test]
    fn demo_reopens_privately_and_holds_lock_across_replacements() {
        let fixture = Fixture::new();
        let profile = fixture.open(true).unwrap();
        assert!(profile.load().unwrap().0.is_empty());
        profile.save(&chats(), 0).unwrap();
        profile.save(&chats(), 1).unwrap();
        assert!(fixture.open(true).is_err());
        drop(profile);

        let file = fixture.file();
        assert_eq!(
            file.parent().unwrap().metadata().unwrap().mode() & 0o777,
            0o700
        );
        assert_eq!(file.metadata().unwrap().mode() & 0o777, 0o600);
        let (restored, selected) = fixture.open(true).unwrap().load().unwrap();
        assert_eq!(selected, 1);
        assert_eq!(restored[1].draft, "  سلام\n");
        assert!(restored[1].busy);
        assert_eq!(restored[1].messages[0].text, "partial reply");
        assert!(fixture.open(false).and_then(|p| p.load()).is_err());
        let dir = file.parent().unwrap();
        assert!(
            Profile::open(dir, dir, Mode::Demo)
                .and_then(|p| p.load())
                .is_err()
        );
    }

    #[test]
    fn engine_keeps_outgoing_text_and_thread_without_copying_history() {
        let fixture = Fixture::new();
        let mut chats = chats();
        chats[1].thread = Some("thread-b".into());
        chats[1].progress = Some("private progress".into());
        fixture.open(false).unwrap().save(&chats, 1).unwrap();
        let bytes = fs::read_to_string(fixture.file()).unwrap();
        assert!(!bytes.contains("partial reply"));
        assert!(!bytes.contains("private progress"));
        let (restored, _) = fixture.open(false).unwrap().load().unwrap();
        assert_eq!(restored[1].thread.as_deref(), Some("thread-b"));
        assert_eq!(restored[1].pending.as_deref(), Some("outgoing"));
        assert_eq!(restored[1].draft, chats[1].draft);
        assert!(restored[1].messages.is_empty());
    }

    #[test]
    fn linked_directory_and_preexisting_temporary_file_are_left_alone() {
        let fixture = Fixture::new();
        let link = fixture.0.join("alias");
        symlink(&fixture.0, &link).unwrap();
        assert!(Profile::open(&link.join(""), &fixture.0, Mode::Demo).is_err());
        let profile = fixture.open(true).unwrap();
        profile.save(&chats(), 1).unwrap();
        let file = fixture.file();
        let temp = file.with_extension(format!("{}.partial", std::process::id()));
        symlink(&file, &temp).unwrap();
        assert!(profile.save(&chats(), 0).is_err());
        assert!(temp.is_symlink());
        assert_eq!(profile.load().unwrap().1, 1);
    }

    #[test]
    fn malformed_or_replaced_workspaces_are_never_overwritten() {
        let fixture = Fixture::new();
        let profile = fixture.open(true).unwrap();
        profile.save(&chats(), 0).unwrap();
        let file = fixture.file();
        let original = fs::read(&file).unwrap();
        let mut duplicate = chats();
        duplicate[1].id = "a".into();
        assert!(profile.save(&duplicate, 0).is_err());
        assert!(profile.save(&chats(), 2).is_err());
        assert_eq!(fs::read(&file).unwrap(), original);
        drop(profile);
        fs::write(&file, "{").unwrap();
        let profile = fixture.open(true).unwrap();
        assert!(profile.load().is_err());
        assert!(profile.save(&chats(), 0).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), "{");
        let target = fixture.0.join("other");
        fs::rename(&file, &target).unwrap();
        symlink(&target, &file).unwrap();
        assert!(profile.load().is_err());
        assert!(profile.save(&chats(), 0).is_err());
        assert!(file.is_symlink());
        assert_eq!(fs::read_to_string(target).unwrap(), "{");
    }
}
