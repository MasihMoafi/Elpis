use crate::protocol::Protocol;
use crate::session::{Command, Event, Mode};
use eframe::egui;
use serde_json::Value;
use std::fs;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::Shutdown;
use std::os::fd::OwnedFd;
use std::os::unix::fs::DirBuilderExt;
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::process::{Child, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, SyncSender, TryRecvError, TrySendError};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

const MAX_COMMAND_BYTES: usize = 1024 * 1024;
const MAX_FRAME_BYTES: usize = 8 * 1024 * 1024;
const COMMAND_CAPACITY: usize = 32;
const EVENT_CAPACITY: usize = 8;
const MAX_PENDING: usize = 32;
// Include room for the notification that completes initialization.
const WRITE_CAPACITY: usize = MAX_PENDING + 1;

enum Request {
    Chat(Command, Option<String>),
    Permission(u64, bool),
}

pub struct Engine {
    pub mail: crate::mail::Mail,
    commands: SyncSender<Request>,
    wake: SyncSender<()>,
    stopping: Arc<AtomicBool>,
    worker: Option<JoinHandle<()>>,
    pub events: Receiver<Event>,
}

type Response = Result<Value, &'static str>;

struct Inbox {
    commands: Receiver<Request>,
    responses: Receiver<Response>,
    wake: Receiver<()>,
    stopping: Arc<AtomicBool>,
}

// Shut down the local endpoints even if a descendant inherited a server descriptor.
struct Server {
    child: Child,
    input: UnixStream,
    output: UnixStream,
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.input.shutdown(Shutdown::Both);
        // Give the engine a bounded chance to see EOF and reap its own helpers.
        // Keep the kill fallback for a wedged engine or inherited descriptors.
        let deadline = Instant::now() + Duration::from_millis(500);
        while Instant::now() < deadline {
            match self.child.try_wait() {
                Ok(Some(_)) | Err(_) => break,
                Ok(None) => thread::sleep(Duration::from_millis(5)),
            }
        }
        let _ = self.output.shutdown(Shutdown::Both);
        if !matches!(self.child.try_wait(), Ok(Some(_))) {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

fn read_response(reader: &mut impl BufRead) -> Response {
    let mut line = Vec::new();
    let size = reader
        .take(MAX_FRAME_BYTES as u64 + 1)
        .read_until(b'\n', &mut line)
        .map_err(|_| "Could not read from the engine.")?;
    if size == 0 {
        return Err("Engine disconnected.");
    }
    if size > MAX_FRAME_BYTES {
        return Err("Engine response too large.");
    }
    serde_json::from_slice::<Value>(&line)
        .ok()
        .filter(Value::is_object)
        .ok_or("Invalid engine response.")
}

impl Engine {
    pub fn open(
        binary: &Path,
        profile: &Path,
        project: &Path,
        mode: Mode,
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
        let (input, stdin) = UnixStream::pair()?;
        let (output, stdout) = UnixStream::pair()?;
        let mut child = std::process::Command::new(binary);
        child.env_clear();
        let mut mail = crate::mail::Mail::default();
        let protocol = match mode {
            Mode::Server => {
                child.args(["app-server", "--listen", "stdio://"]);
                Wire::Server(Protocol::new(project.to_owned()))
            }
            Mode::Fx => {
                child
                    .arg("acp")
                    .env("FX_PERMISSION_MODE", "ask")
                    .env("FX_SOUND", "0")
                    .env("FX_AUTO_UPGRADE", "0");
                mail = crate::mail::Mail::open(&profile, ctx.clone())?;
                Wire::Fx(crate::fx::Protocol::new(project.to_owned(), mail.clone()))
            }
            Mode::Demo => return Err(io::Error::other("The demo does not use a process.")),
        };
        let child = child
            .current_dir(project)
            .env("PATH", "/usr/bin:/bin")
            .env("HOME", home)
            .env("ELPIS_HOME", &engine)
            .env("CODEX_HOME", engine)
            .env("TMPDIR", tmp)
            .stdin(OwnedFd::from(stdin))
            .stdout(OwnedFd::from(stdout))
            .stderr(Stdio::null())
            .spawn()?;
        let server = Server {
            child,
            input,
            output,
        };
        let mut input = server.input.try_clone()?;
        let mut output = BufReader::new(server.output.try_clone()?);
        let (commands, incoming) = mpsc::sync_channel(COMMAND_CAPACITY);
        let (publish, events) = mpsc::sync_channel(EVENT_CAPACITY);
        // A single outstanding wake suffices. The worker checks both queues before sleeping.
        let (wake, awake) = mpsc::sync_channel(1);
        let signal = wake.clone();
        let stopping = Arc::new(AtomicBool::new(false));
        let shutdown = stopping.clone();
        let worker = thread::Builder::new().spawn(move || {
            let result = thread::scope(|scope| {
                // Reap the server before joining either potentially blocked socket thread.
                let _server = server;
                let (responses, messages) = mpsc::sync_channel(1);
                let (writes, outgoing) = mpsc::sync_channel::<Vec<u8>>(WRITE_CAPACITY);
                let respond = move |message| {
                    if responses.send(message).is_err() {
                        return false;
                    }
                    let _ = signal.try_send(());
                    true
                };
                let report = respond.clone();
                thread::Builder::new()
                    .spawn_scoped(scope, move || {
                        loop {
                            let message = read_response(&mut output);
                            let failed = message.is_err();
                            if !respond(message) || failed {
                                return;
                            }
                        }
                    })
                    .map_err(|_| "Cannot start the engine reader.")?;
                thread::Builder::new()
                    .spawn_scoped(scope, move || {
                        for message in outgoing {
                            if input.write_all(&message).is_err() {
                                report(Err("Could not write to the engine."));
                                return;
                            }
                        }
                    })
                    .map_err(|_| "Cannot start the engine writer.")?;
                let inbox = Inbox {
                    commands: incoming,
                    responses: messages,
                    wake: awake,
                    stopping: shutdown,
                };
                run(protocol, inbox, writes, &publish, &ctx)
            });
            let event = match result {
                Ok(None) => return,
                Ok(Some(event)) => event,
                Err(reason) => Event::Disconnect {
                    text: format!("{reason} Check the chat before retrying."),
                },
            };
            if publish.send(event).is_ok() {
                ctx.request_repaint();
            }
        })?;
        Ok(Self {
            mail,
            commands,
            wake,
            stopping,
            worker: Some(worker),
            events,
        })
    }

    #[cfg(test)]
    fn send(&self, command: Command) -> io::Result<()> {
        self.dispatch(command, None)
    }

    pub fn dispatch(&self, command: Command, peer: Option<String>) -> io::Result<()> {
        let size = match &command {
            Command::Send { id, text } => id.len() + text.len(),
            Command::Resume { id, thread } => id.len() + thread.len(),
            Command::Stop { id } => id.len(),
        };
        if size > MAX_COMMAND_BYTES {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "This chat request is too large.",
            ));
        }
        self.queue(Request::Chat(command, peer))
    }

    pub fn permit(&self, key: u64, allow: bool) -> io::Result<()> {
        self.queue(Request::Permission(key, allow))
    }

    fn queue(&self, request: Request) -> io::Result<()> {
        self.commands.try_send(request).map_err(|err| match err {
            TrySendError::Full(_) => io::Error::new(io::ErrorKind::WouldBlock, "Engine busy"),
            TrySendError::Disconnected(_) => {
                io::Error::new(io::ErrorKind::BrokenPipe, "Engine disconnected")
            }
        })?;
        let _ = self.wake.try_send(());
        Ok(())
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        // Release a blocked publisher and signal shutdown without needing a free command slot.
        self.stopping.store(true, Ordering::Release);
        self.events = mpsc::sync_channel(0).1;
        let _ = self.wake.try_send(());
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

// Both engines use the same bounded transport and shutdown path.
enum Wire {
    Server(Protocol),
    Fx(crate::fx::Protocol),
}

fn run(
    mut protocol: Wire,
    inbox: Inbox,
    writes: SyncSender<Vec<u8>>,
    publish: &SyncSender<Event>,
    ctx: &egui::Context,
) -> Result<Option<Event>, &'static str> {
    let mut ready = false;
    let mut pending = Vec::<(Value, Instant)>::new();
    let init = match &mut protocol {
        Wire::Server(server) => server.initialize(),
        Wire::Fx(fx) => fx.initialize(),
    };
    let mut batch = (vec![init], Vec::new());
    loop {
        for request in batch.0 {
            if let (Some(id), Some(method)) = (request.get("id"), request.get("method"))
                && method != "session/prompt"
            {
                if pending.len() >= MAX_PENDING {
                    return Err("Too many unanswered engine requests.");
                }
                let seconds = if method == "initialize" { 30 } else { 90 };
                pending.push((id.clone(), Instant::now() + Duration::from_secs(seconds)));
            }
            let mut line = serde_json::to_vec(&request).map_err(|_| "Invalid engine request.")?;
            if line.len() >= MAX_FRAME_BYTES {
                return Err("Engine request too large.");
            }
            line.push(b'\n');
            writes.try_send(line).map_err(|err| match err {
                TrySendError::Full(_) => "The engine stopped accepting requests.",
                TrySendError::Disconnected(_) => "Engine disconnected.",
            })?;
        }
        for event in batch.1 {
            if matches!(event, Event::Disconnect { .. }) {
                // A replacement session may start as soon as the window sees this event.
                return Ok(Some(event));
            }
            ready |= matches!(event, Event::Ready);
            if publish.send(event).is_err() {
                return Ok(None);
            }
            ctx.request_repaint();
        }
        // A streaming turn has no deadline. Keep checking requests even during a flood.
        let deadline = pending.iter().map(|(_, deadline)| *deadline).min();
        batch = loop {
            if inbox.stopping.load(Ordering::Acquire) {
                return Ok(None);
            }
            let wait = deadline
                .map(|end| {
                    end.checked_duration_since(Instant::now())
                        .ok_or("Engine timed out.")
                })
                .transpose()?;
            if ready
                && pending.len() < MAX_PENDING
                && let Ok(request) = inbox.commands.try_recv()
            {
                let (command, peer) = match request {
                    Request::Permission(key, allow) => {
                        if let Wire::Fx(fx) = &mut protocol {
                            break fx.permit(key, allow);
                        }
                        continue;
                    }
                    Request::Chat(command, peer) => (command, peer),
                };
                let prompt = matches!(command, Command::Send { .. });
                let output = match &mut protocol {
                    Wire::Server(server) => server.command(command),
                    Wire::Fx(fx) => fx.route(command, peer),
                };
                if prompt && output.0.is_empty() && output.1.is_empty() {
                    return Err("The engine could not accept this message.");
                }
                break output;
            }
            match inbox.responses.try_recv() {
                Ok(response) => {
                    let message = response?;
                    if message.get("method").is_none()
                        && let Some(id) = message.get("id")
                    {
                        pending.retain(|(request, _)| request != id);
                    }
                    break match &mut protocol {
                        Wire::Server(server) => server.receive(message),
                        Wire::Fx(fx) => fx.receive(message),
                    };
                }
                Err(TryRecvError::Disconnected) => return Err("Engine disconnected."),
                Err(TryRecvError::Empty) => {}
            }
            match wait {
                Some(wait) => inbox
                    .wake
                    .recv_timeout(wait)
                    .map_err(|_| "Engine timed out.")?,
                None => inbox.wake.recv().map_err(|_| "Engine disconnected.")?,
            }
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
                Mode::Server,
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
    fn closing_a_window_lets_the_engine_clean_up_before_termination() {
        let fixture = Fixture::new(
            r#"
            IFS= read -r line
            echo '{"id":1,"result":{}}'
            while IFS= read -r line; do :; done
            echo closed > cleanup
        "#,
        );
        let engine = fixture.open().unwrap();
        assert_eq!(
            engine.events.recv_timeout(Duration::from_secs(3)).unwrap(),
            Event::Ready
        );
        drop(engine);
        assert_eq!(
            fs::read_to_string(fixture.0.join("cleanup"))
                .unwrap()
                .trim(),
            "closed"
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

    #[test]
    fn response_size_is_enforced_before_waiting_for_a_newline() {
        let bytes = vec![b'x'; MAX_FRAME_BYTES + 100];
        let mut reader = bytes.as_slice();
        assert_eq!(
            read_response(&mut reader),
            Err("Engine response too large.")
        );
        assert_eq!(reader.len(), 99);
    }

    #[test]
    fn malformed_and_truncated_responses_end_the_connection() {
        for mut bytes in [b"bad\n".as_slice(), b"[1]\n", b"{\"id\":1", b"\xff\n"] {
            assert_eq!(read_response(&mut bytes), Err("Invalid engine response."));
        }
        let mut bytes = b"{\"id\":1}\r\n".as_slice();
        assert_eq!(read_response(&mut bytes).unwrap()["id"], 1);
        assert_eq!(read_response(&mut bytes), Err("Engine disconnected."));
    }

    #[test]
    fn oversized_prompt_is_refused_before_dispatch() {
        let fixture = Fixture::new("exec sleep 10");
        let engine = fixture.open().unwrap();
        let error = engine
            .send(Command::Send {
                id: "a".into(),
                text: "é".repeat(MAX_COMMAND_BYTES / 2 + 1),
            })
            .unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidInput);
    }

    #[test]
    fn full_input_queue_rejects_a_prompt_without_waiting_for_the_engine() {
        let fixture = Fixture::new("exec sleep 10");
        let engine = fixture.open().unwrap();
        for index in 0..COMMAND_CAPACITY {
            engine
                .send(Command::Resume {
                    id: index.to_string(),
                    thread: index.to_string(),
                })
                .unwrap();
        }
        let error = engine
            .send(Command::Send {
                id: "another".into(),
                text: "keep me".into(),
            })
            .unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::WouldBlock);
    }

    #[test]
    fn failed_handshake_reaps_the_server_before_allowing_reconnect() {
        let fixture = Fixture::new(
            r#"
            echo $$ > pid
            IFS= read -r line
            echo '{"id":1,"error":{"message":"failed"}}'
            exec sleep 10
        "#,
        );
        let engine = fixture.open().unwrap();
        assert!(matches!(
            engine.events.recv_timeout(Duration::from_secs(3)).unwrap(),
            Event::Disconnect { .. }
        ));
        let pid = fs::read_to_string(fixture.0.join("pid")).unwrap();
        assert!(!Path::new("/proc").join(pid.trim()).exists());
    }

    #[test]
    fn closing_an_unread_event_queue_unblocks_the_publisher() {
        let (commands, incoming) = mpsc::sync_channel(1);
        let (responses, messages) = mpsc::sync_channel(1);
        let (wake, awake) = mpsc::sync_channel(1);
        let (writes, outgoing) = mpsc::sync_channel(1);
        let (publish, events) = mpsc::sync_channel(0);
        let stopping = Arc::new(AtomicBool::new(false));
        let inbox = Inbox {
            commands: incoming,
            responses: messages,
            wake: awake,
            stopping: stopping.clone(),
        };
        let worker = thread::spawn(move || {
            let result = run(
                Wire::Server(Protocol::new(PathBuf::from("/"))),
                inbox,
                writes,
                &publish,
                &egui::Context::default(),
            );
            assert_eq!(result, Ok(None));
        });
        let engine = Engine {
            mail: Default::default(),
            commands,
            wake,
            stopping,
            worker: Some(worker),
            events,
        };
        let timeout = Duration::from_secs(3);
        outgoing.recv_timeout(timeout).unwrap();
        responses
            .send(Ok(serde_json::json!({"id":1,"result":{}})))
            .unwrap();
        engine.wake.try_send(()).unwrap();
        // The initialized notification is emitted just before the blocked Ready event.
        outgoing.recv_timeout(timeout).unwrap();
        let (done, closed) = mpsc::sync_channel(1);
        let closer = thread::spawn(move || {
            drop(engine);
            done.send(()).unwrap();
        });
        closed.recv_timeout(timeout).unwrap();
        closer.join().unwrap();
    }

    #[test]
    fn dropping_a_stalled_session_reaps_the_child() {
        let fixture = Fixture::new(
            r#"
            echo $$ > pid
            IFS= read -r line
            echo '{"id":1,"result":{}}'
            IFS= read -r line
            dd bs=1 count=128 of=/dev/null
            echo '{"id":2,"error":{"message":"stalled"}}'
            exec sleep 10
        "#,
        );
        let engine = fixture.open().unwrap();
        assert_eq!(
            engine.events.recv_timeout(Duration::from_secs(3)).unwrap(),
            Event::Ready
        );
        let pid = fs::read_to_string(fixture.0.join("pid")).unwrap();
        engine
            .send(Command::Resume {
                id: "a".into(),
                thread: "x".repeat(MAX_COMMAND_BYTES - 1),
            })
            .unwrap();
        assert!(matches!(
            engine.events.recv_timeout(Duration::from_secs(3)).unwrap(),
            Event::Error { .. }
        ));
        let start = Instant::now();
        drop(engine);
        assert!(start.elapsed() < Duration::from_secs(3));
        assert!(!Path::new("/proc").join(pid.trim()).exists());
    }
}
