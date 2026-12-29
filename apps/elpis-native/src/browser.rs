use std::ffi::OsString;
use std::fs::{self, File};
use std::io;
use std::os::unix::fs::{DirBuilderExt, MetadataExt};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

const SNAP: &str = "/snap/bin/chromium";

pub struct Browser {
    profile: PathBuf,
    session: Option<Session>,
    children: Vec<Child>,
}

impl Browser {
    pub fn new(profile: PathBuf) -> Self {
        Self {
            profile,
            session: None,
            children: Vec::new(),
        }
    }

    pub fn is_running(&self) -> bool {
        !self.children.is_empty()
    }

    pub fn open(&mut self, url: &str) -> Result<(), String> {
        let url = destination(url)?;
        if self.session.is_none() {
            let binary = [
                "/usr/bin/chromium",
                "/usr/bin/google-chrome-stable",
                "/usr/bin/google-chrome",
                SNAP,
                "/usr/bin/chromium-browser",
            ]
            .into_iter()
            .map(Path::new)
            .find(|path| path.is_file())
            .ok_or("Install Chromium or Google Chrome to open a browser window.")?;
            self.session =
                Some(Session::new(binary, &self.profile).map_err(|error| {
                    format!("Cannot create a temporary browser profile. {error}")
                })?);
        }
        let session = self.session.as_ref().unwrap();
        if !session.owns_directory() {
            return Err("The browser profile changed. Restart Elpis before browsing.".into());
        }
        let child = session
            .command(url)
            .spawn()
            .map_err(|error| format!("Cannot launch the browser. {error}"))?;
        // Later invocations can forward a window to the first process and exit.
        self.children.push(child);
        Ok(())
    }

    pub fn poll(&mut self) -> Option<String> {
        let running = self.is_running();
        let mut failure = None;
        self.children.retain_mut(|child| match child.try_wait() {
            Ok(None) => true,
            Ok(Some(status)) => {
                if !status.success() {
                    failure = Some(format!("Browser stopped ({status}). Check your install."));
                }
                false
            }
            Err(error) => {
                failure = Some(format!("Cannot check the browser. {error}"));
                true
            }
        });
        if failure.is_none() && running && !self.is_running() {
            return Some("Browser closed · temporary data clears when Elpis quits".into());
        }
        failure
    }
}

fn destination(input: &str) -> Result<&str, &'static str> {
    let url = input.trim();
    if url.is_empty() {
        return Ok("about:blank");
    }
    let invalid = "Enter an http:// or https:// address, or leave it blank.";
    let (scheme, rest) = url.split_once("://").ok_or(invalid)?;
    let host = rest.split(['/', '?', '#']).next().unwrap_or_default();
    if !(scheme.eq_ignore_ascii_case("https") || scheme.eq_ignore_ascii_case("http"))
        || host.is_empty()
        || host.starts_with(':')
        || host.contains('@')
        || url.contains('\\')
        || url.contains(char::is_whitespace)
        || url.contains(char::is_control)
    {
        return Err(invalid);
    }
    Ok(url)
}

struct Session {
    binary: &'static Path,
    path: PathBuf,
    directory: File,
}

impl Session {
    fn new(binary: &'static Path, profile: &Path) -> io::Result<Self> {
        let parent = if binary == Path::new(SNAP) {
            // Snap has a private /tmp and cannot read ordinary hidden home directories.
            let home = std::env::home_dir().ok_or_else(|| io::Error::other("Missing home"))?;
            if home.starts_with("/tmp") {
                return Err(io::Error::other(
                    "Chromium Snap cannot share a home in /tmp",
                ));
            }
            snap_parent(&home)?
        } else {
            profile.canonicalize()?
        };
        // Exclusive creation prevents Chromium handing this window to an old profile.
        let id = fs::read_to_string("/proc/sys/kernel/random/uuid")?;
        let path = parent.join(format!("elpis-browser-{}", id.trim()));
        fs::DirBuilder::new().mode(0o700).create(&path)?;
        let directory = File::open(&path).inspect_err(|_| {
            let _ = fs::remove_dir(&path);
        })?;
        Ok(Self {
            binary,
            path,
            directory,
        })
    }

    fn owns_directory(&self) -> bool {
        let Ok(current) = self.path.symlink_metadata() else {
            return false;
        };
        current.is_dir()
            && current.mode() & 0o077 == 0
            && self
                .directory
                .metadata()
                .is_ok_and(|opened| (opened.dev(), opened.ino()) == (current.dev(), current.ino()))
    }

    fn command(&self, url: &str) -> Command {
        let mut data = OsString::from("--user-data-dir=");
        data.push(&self.path);
        let mut command = Command::new(self.binary);
        command
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .current_dir(&self.path)
            .process_group(0)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .arg(data)
            .args([
                "--no-first-run",
                "--no-default-browser-check",
                "--disable-background-mode",
                "--disable-background-networking",
                "--new-window",
                url,
            ]);
        for key in [
            "HOME",
            "USER",
            "LOGNAME",
            "LANG",
            "LC_ALL",
            "DISPLAY",
            "XAUTHORITY",
            "WAYLAND_DISPLAY",
            "XDG_CURRENT_DESKTOP",
            "XDG_RUNTIME_DIR",
            "XDG_SESSION_TYPE",
            "DBUS_SESSION_BUS_ADDRESS",
            "LIBGL_ALWAYS_SOFTWARE",
        ] {
            if let Some(value) = std::env::var_os(key) {
                command.env(key, value);
            }
        }
        if self.binary != Path::new(SNAP) {
            // Keep downloads in the user's home even when browser state expires.
            command.env("XDG_CONFIG_HOME", self.path.join("config"));
            command.env("XDG_CACHE_HOME", self.path.join("cache"));
        }
        command
    }
}

fn snap_parent(home: &Path) -> io::Result<PathBuf> {
    let mut path = home.canonicalize()?;
    let owner = fs::metadata("/proc/self")?.uid();
    let check = |path: &Path| -> io::Result<()> {
        let meta = path.symlink_metadata()?;
        if !meta.is_dir() || meta.uid() != owner || meta.mode() & 0o022 != 0 {
            return Err(io::Error::other("Unsafe Chromium Snap directory"));
        }
        Ok(())
    };
    check(&path)?;
    for part in ["snap", "chromium", "common"] {
        path.push(part);
        match fs::DirBuilder::new().mode(0o700).create(&path) {
            Err(error) if error.kind() != io::ErrorKind::AlreadyExists => return Err(error),
            _ => {}
        }
        check(&path)?;
    }
    Ok(path)
}

impl Drop for Browser {
    fn drop(&mut self) {
        // Signal only unreaped children we started. Give Chromium time to flush and
        // close its windows before falling back to killing its own process group.
        let _ = self.poll();
        for child in &self.children {
            let _ = Command::new("/bin/kill")
                .args(["-TERM", &child.id().to_string()])
                .stderr(Stdio::null())
                .status();
        }
        let deadline = Instant::now() + Duration::from_secs(2);
        while self.is_running() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
            let _ = self.poll();
        }
        for child in &mut self.children {
            let _ = Command::new("/bin/kill")
                .args(["-KILL", "--", &format!("-{}", child.id())])
                .stderr(Stdio::null())
                .status();
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        if self.owns_directory() {
            let _ = fs::remove_dir_all(&self.path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    #[test]
    fn only_blank_or_web_addresses_reach_the_browser() {
        assert_eq!(destination("  "), Ok("about:blank"));
        assert_eq!(
            destination(" http://[::1]:8080/ "),
            Ok("http://[::1]:8080/")
        );
        for invalid in [
            "--new-window",
            "javascript:alert(1)",
            "file:///etc/hosts",
            "https:///empty",
            "https://:443",
            "https://user:pass@example.org",
            "https://example.org/\n--flag",
        ] {
            assert!(destination(invalid).is_err());
        }
    }

    #[test]
    fn arguments_keep_the_web_address_and_temporary_profile_separate() {
        let session = Session::new(Path::new("/bin/true"), &std::env::temp_dir()).unwrap();
        let path = session.path.clone();
        let url = "https://example.org/?q=a&next=$(ignored)";
        let command = session.command(url);
        let args: Vec<_> = command.get_args().collect();
        let data = format!("--user-data-dir={}", path.display());
        assert_eq!(args[0], data.as_str());
        assert_eq!(args[args.len() - 2..], ["--new-window", url]);
        assert!(command.get_envs().all(|(key, _)| key != "CHROMIUM_FLAGS"));
        drop(session);
        assert!(!path.exists());
    }

    #[test]
    fn redirected_snap_and_session_directories_are_never_followed() {
        let root = Session::new(Path::new("/bin/true"), &std::env::temp_dir()).unwrap();
        symlink(&root.path, root.path.join("snap")).unwrap();
        assert!(snap_parent(&root.path).is_err());
        let session = Session::new(Path::new("/bin/true"), &root.path).unwrap();
        let path = session.path.clone();
        fs::remove_dir(&path).unwrap();
        symlink(&root.path, &path).unwrap();
        assert!(!session.owns_directory());
        drop(session);
        assert!(path.is_symlink());
    }

    #[test]
    fn launcher_exit_does_not_lose_the_running_browser() {
        let mut browser = Browser::new(PathBuf::new());
        assert!(browser.open("file:///private").is_err());
        assert!(browser.session.is_none());
        let mut sleep = Command::new("/bin/sleep");
        let child = sleep.arg("20").process_group(0).spawn().unwrap();
        let pid = child.id();
        browser.children.push(child);
        let launcher = Command::new("/bin/true").spawn().unwrap();
        browser.children.push(launcher);
        let deadline = Instant::now() + Duration::from_secs(3);
        while browser.children.len() > 1 {
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(10));
            assert_eq!(browser.poll(), None);
        }
        assert!(browser.is_running());
        drop(browser);
        assert!(!Path::new("/proc").join(pid.to_string()).exists());
    }

    #[test]
    fn failed_launch_is_reported_once() {
        let mut browser = Browser::new(PathBuf::new());
        let session = Session::new(Path::new("/bin/false"), &std::env::temp_dir()).unwrap();
        browser.session = Some(session);
        browser.open("").unwrap();
        let deadline = Instant::now() + Duration::from_secs(3);
        let status = loop {
            if let Some(message) = browser.poll() {
                break message;
            }
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(10));
        };
        assert!(status.contains("Browser stopped"));
        assert!(!browser.is_running());
        assert_eq!(browser.poll(), None);
    }
}
