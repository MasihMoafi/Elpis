//! Drawboard package discovery and transport, adapted from Rustidian.
//! See RUSTIDIAN-LICENSE.
use super::protocol::{self, Frame, Painted, VERSION};
use super::wake::Wake;
use eframe::egui;
use std::fs;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, SyncSender};
use std::time::Duration;

#[derive(serde::Deserialize)]
struct Manifest {
    id: String,
    version: String,
    protocol: u32,
    platform: String,
    executable: String,
}

fn regular(path: &Path) -> Option<fs::Metadata> {
    let meta = path.symlink_metadata().ok()?;
    (meta.is_file() && meta.mode() & 0o002 == 0 && path.canonicalize().ok()? == path)
        .then_some(meta)
}

fn package(root: &Path, active: Option<&str>) -> Option<PathBuf> {
    let path = root.join("plugin.json");
    if regular(&path)?.len() > 16384 {
        return None;
    }
    let manifest: Manifest = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
    if manifest.id != "drawing"
        || active.is_some_and(|version| version != manifest.version)
        || manifest.protocol != VERSION
        || manifest.platform != format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH)
        || manifest.executable != "rustidian-drawing-plugin"
    {
        return None;
    }
    let executable = root.join(manifest.executable);
    (regular(&executable)?.mode() & 0o111 != 0).then_some(executable)
}

fn installed(home: &Path) -> Option<PathBuf> {
    let root = home.join(".local/share/rustidian/plugins/drawing");
    let active = root.join("active");
    if regular(&active)?.len() > 128 {
        return None;
    }
    let version = fs::read_to_string(active).ok()?;
    let version = version.trim();
    if version.is_empty()
        || matches!(version, "." | "..")
        || !version
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
    {
        return None;
    }
    package(&root.join("versions").join(version), Some(version))
}

fn locate(home: &Path) -> Result<PathBuf, String> {
    if !home.is_absolute() {
        return Err("The home directory must be an absolute path.".into());
    }
    let home = home.canonicalize().map_err(|error| error.to_string())?;
    installed(&home)
        .or_else(|| package(&home.join(".local/lib/rustidian/plugins/drawing"), None))
        .ok_or_else(|| "Install Drawboard in Rustidian’s plugin settings, then retry.".to_owned())
}

pub struct Plugin {
    _wake: Wake,
    child: Child,
    requests: SyncSender<Frame>,
    replies: Receiver<Result<Painted, String>>,
}

impl Plugin {
    pub fn start(ctx: &egui::Context, vault: &Path) -> Result<Self, String> {
        let home = std::env::home_dir().ok_or("Cannot find the home directory.")?;
        let executable = locate(&home)?;
        let wake = Wake::new(ctx)?;
        let mut command = Command::new(executable);
        command.env_clear();
        for key in [
            "DISPLAY",
            "WAYLAND_DISPLAY",
            "XAUTHORITY",
            "XDG_RUNTIME_DIR",
            "DBUS_SESSION_BUS_ADDRESS",
            "LANG",
            "LC_ALL",
        ] {
            if let Some(value) = std::env::var_os(key) {
                command.env(key, value);
            }
        }
        wake.configure(&mut command);
        let mut child = command
            .current_dir(vault)
            .env("HOME", vault)
            .env("PATH", "/usr/bin:/bin")
            .env("XDG_DATA_HOME", vault)
            .env("XDG_CONFIG_HOME", vault)
            .env("XDG_CACHE_HOME", vault)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .map_err(|error| format!("Cannot start Drawboard. {error}"))?;
        let mut input = child.stdin.take().ok_or("Missing Drawboard input pipe.")?;
        let mut output = child
            .stdout
            .take()
            .ok_or("Missing Drawboard output pipe.")?;
        let (requests, incoming) = mpsc::sync_channel::<Frame>(1);
        let (outgoing, replies) = mpsc::sync_channel(1);
        std::thread::spawn(move || {
            while let Ok(request) = incoming.recv() {
                let reply = protocol::write(&mut input, &request)
                    .and_then(|()| protocol::read::<Painted>(&mut output))
                    .and_then(|reply| {
                        if reply.protocol == VERSION && reply.sequence == request.sequence {
                            Ok(reply)
                        } else {
                            Err("Incompatible Drawboard reply.".into())
                        }
                    });
                let failed = reply.is_err();
                if outgoing.send(reply).is_err() || failed {
                    break;
                }
            }
        });
        Ok(Self {
            _wake: wake,
            child,
            requests,
            replies,
        })
    }

    pub fn send(&self, frame: Frame) -> Result<(), String> {
        self.requests
            .try_send(frame)
            .map_err(|_| "Drawboard stopped responding.".into())
    }

    pub fn receive(&self, wait: Duration) -> Result<Option<Painted>, String> {
        match self.replies.recv_timeout(wait) {
            Ok(reply) => reply.map(Some),
            Err(RecvTimeoutError::Timeout) => Ok(None),
            Err(RecvTimeoutError::Disconnected) => Err("Drawboard stopped responding.".into()),
        }
    }
}

impl Drop for Plugin {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::{PermissionsExt, symlink};

    fn fixture(directory: &Path) -> PathBuf {
        fs::create_dir_all(directory).unwrap();
        let executable = directory.join("rustidian-drawing-plugin");
        fs::write(&executable, b"fixture").unwrap();
        fs::set_permissions(&executable, fs::Permissions::from_mode(0o700)).unwrap();
        let manifest = serde_json::json!({
            "id": "drawing",
            "version": "v1",
            "protocol": VERSION,
            "platform": format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH),
            "executable": "rustidian-drawing-plugin"
        });
        fs::write(directory.join("plugin.json"), manifest.to_string()).unwrap();
        executable
    }

    #[test]
    fn only_a_valid_installed_package_can_override_the_bundle() {
        let home = tempfile::tempdir().unwrap();
        let root = home.path().join(".local/share/rustidian/plugins/drawing");
        let active = root.join("active");
        assert!(locate(home.path()).is_err());
        let fallback = fixture(&home.path().join(".local/lib/rustidian/plugins/drawing"));
        let selected = fixture(&root.join("versions/v1"));
        fs::write(&active, "v1\n").unwrap();
        assert_eq!(locate(home.path()).unwrap(), selected);
        fs::write(&active, "../v1").unwrap();
        assert_eq!(locate(home.path()).unwrap(), fallback);
        fs::write(&active, "v1\n").unwrap();
        let project_file = fixture(&home.path().join("project"));
        fs::remove_file(&selected).unwrap();
        symlink(project_file, selected).unwrap();
        assert_eq!(locate(home.path()).unwrap(), fallback);
    }
}
