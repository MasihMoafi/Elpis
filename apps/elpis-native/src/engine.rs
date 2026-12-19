use crate::protocol::Protocol;
use crate::session::{Command, Event};
use eframe::egui;
use serde_json::Value;
use std::fs;
use std::io::{self, BufRead, BufReader, Write};
use std::os::unix::fs::DirBuilderExt;
use std::path::Path;
use std::process::{Child, Stdio};
use std::sync::mpsc::{self, Receiver, Sender};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

pub struct Engine {
    inbox: Sender<Input>,
    worker: Option<JoinHandle<()>>,
    pub events: Receiver<Event>,
}

enum Input {
    Command(Command),
    Message(Value),
    Failed(&'static str),
    Shutdown,
}

struct Server(Child);

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

impl Engine {
    pub fn open(
        binary: &Path,
        profile: &Path,
        project: &Path,
        ctx: egui::Context,
    ) -> io::Result<Self> {
        let profile = fs::canonicalize(profile)?;
        let home = profile.join("home");
        let engine = profile.join("engine");
        let tmp = profile.join("tmp");
        for dir in [&home, &engine, &tmp] {
            fs::DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(dir)?;
            if !dir.symlink_metadata()?.is_dir() {
                return Err(io::Error::other("Expected a real engine profile directory"));
            }
        }
        let mut server = Server(
            std::process::Command::new(binary)
                .args(["app-server", "--listen", "stdio://"])
                .current_dir(project)
                .env_clear()
                .env("PATH", "/usr/bin:/bin")
                .env("HOME", home)
                .env("ELPIS_HOME", &engine)
                .env("CODEX_HOME", engine)
                .env("TMPDIR", tmp)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()?,
        );
        let output = server.0.stdout.take().unwrap();
        let mut input = io::BufWriter::new(server.0.stdin.take().unwrap());
        let (inbox, incoming) = mpsc::channel();
        let (writes, outgoing) = mpsc::channel::<Value>();
        let (publish, events) = mpsc::channel();
        let reader = inbox.clone();
        thread::Builder::new().spawn(move || {
            for line in BufReader::new(output).lines() {
                let Ok(line) = line else { break };
                let Ok(value) = serde_json::from_str(&line) else {
                    let _ = reader.send(Input::Failed("Invalid engine response."));
                    return;
                };
                if reader.send(Input::Message(value)).is_err() {
                    return;
                }
            }
            let _ = reader.send(Input::Failed("Engine disconnected."));
        })?;
        let writer = inbox.clone();
        thread::Builder::new().spawn(move || {
            for message in outgoing {
                if writeln!(input, "{message}")
                    .and_then(|_| input.flush())
                    .is_err()
                {
                    let _ = writer.send(Input::Failed("Could not write to the engine."));
                    return;
                }
            }
        })?;
        let project = project.to_owned();
        let worker = thread::Builder::new().spawn(move || {
            let result = run(Protocol::new(project), incoming, writes, &publish, &ctx);
            drop(server);
            if let Err(reason) = result {
                let _ = publish.send(Event::Disconnect {
                    text: format!("{reason} Check the chat before retrying."),
                });
                ctx.request_repaint();
            }
        })?;
        Ok(Self {
            inbox,
            worker: Some(worker),
            events,
        })
    }

    pub fn send(&self, command: Command) -> io::Result<()> {
        self.inbox
            .send(Input::Command(command))
            .map_err(|_| io::Error::new(io::ErrorKind::BrokenPipe, "Engine disconnected"))
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        let _ = self.inbox.send(Input::Shutdown);
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

fn run(
    mut protocol: Protocol,
    incoming: Receiver<Input>,
    writes: Sender<Value>,
    publish: &Sender<Event>,
    ctx: &egui::Context,
) -> Result<(), &'static str> {
    let mut pending = Vec::<(Value, Instant)>::new();
    let mut batch = (vec![protocol.initialize()], Vec::new());
    loop {
        for request in batch.0 {
            if let (Some(id), Some(method)) = (request.get("id"), request.get("method")) {
                let seconds = if method == "initialize" { 30 } else { 90 };
                pending.push((id.clone(), Instant::now() + Duration::from_secs(seconds)));
            }
            writes.send(request).map_err(|_| "Engine disconnected.")?;
        }
        let mut disconnected = false;
        for event in batch.1 {
            disconnected |= matches!(event, Event::Disconnect { .. });
            if publish.send(event).is_err() {
                return Ok(());
            }
            ctx.request_repaint();
        }
        if disconnected {
            return Ok(());
        }
        // Only requests have deadlines. A streaming turn can run indefinitely.
        let input = match pending.iter().map(|(_, deadline)| *deadline).min() {
            Some(deadline) => {
                let wait = deadline
                    .checked_duration_since(Instant::now())
                    .ok_or("Engine timed out.")?;
                incoming
                    .recv_timeout(wait)
                    .map_err(|_| "Engine timed out.")?
            }
            None => incoming.recv().map_err(|_| "Engine disconnected.")?,
        };
        batch = match input {
            Input::Command(command) => protocol.command(command),
            Input::Message(message) => {
                if message.get("method").is_none()
                    && let Some(id) = message.get("id")
                {
                    pending.retain(|(request, _)| request != id);
                }
                protocol.receive(message)
            }
            Input::Failed(reason) => return Err(reason),
            Input::Shutdown => return Ok(()),
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::{PermissionsExt, symlink};
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct Fixture(PathBuf);

    impl Fixture {
        fn new(script: &str) -> Self {
            static NEXT: AtomicUsize = AtomicUsize::new(0);
            let dir = std::env::temp_dir().join(format!(
                "elpis-native-engine-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::DirBuilder::new().mode(0o700).create(&dir).unwrap();
            let fixture = Self(dir);
            let binary = fixture.0.join("server");
            fs::write(&binary, format!("#!/bin/sh\nset -eu\n{script}\n")).unwrap();
            fs::set_permissions(binary, fs::Permissions::from_mode(0o700)).unwrap();
            fixture
        }

        fn open(&self) -> io::Result<Engine> {
            Engine::open(
                &self.0.join("server"),
                &self.0,
                &self.0,
                egui::Context::default(),
            )
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn handshake_uses_only_the_disposable_profile() {
        let fixture = Fixture::new(
            r#"
            test "$*" = "app-server --listen stdio://"
            test "$HOME" = "$PWD/home"
            test "$ELPIS_HOME" = "$PWD/engine"
            test "$CODEX_HOME" = "$ELPIS_HOME"
            test "$TMPDIR" = "$PWD/tmp"
            test "$PATH" = "/usr/bin:/bin"
            IFS= read -r line
            id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
            printf '{"id":%s,"result":{}}\n' "$id"
            IFS= read -r line
            exec sleep 10
        "#,
        );
        let engine = fixture.open().unwrap();
        assert_eq!(
            engine.events.recv_timeout(Duration::from_secs(3)).unwrap(),
            Event::Ready
        );
    }

    #[test]
    fn disconnect_reaps_a_server_that_keeps_stdin_open() {
        let fixture = Fixture::new("echo $$ > pid\nexec 1>&-\nexec sleep 10");
        let engine = fixture.open().unwrap();
        let event = engine.events.recv_timeout(Duration::from_secs(3)).unwrap();
        assert!(matches!(event, Event::Disconnect { .. }));
        let pid = fs::read_to_string(fixture.0.join("pid")).unwrap();
        assert!(!Path::new("/proc").join(pid.trim()).exists());
        assert!(engine.send(Command::Stop { id: "a".into() }).is_err());
    }

    #[test]
    fn refuses_redirected_engine_directories_before_launch() {
        let fixture = Fixture::new("touch launched");
        symlink(&fixture.0, fixture.0.join("engine")).unwrap();
        assert!(fixture.open().is_err());
        assert!(!fixture.0.join("launched").exists());
    }
}
