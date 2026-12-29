//! Event-driven wakeups keep native plugin output responsive without idle frames.
//! Adapted from Rustidian. See RUSTIDIAN-LICENSE.
use eframe::egui;
use std::{
    io::Read,
    os::unix::net::UnixListener,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
const SOCKET: &str = "RUSTIDIAN_PLUGIN_REPAINT_SOCKET";

pub struct Wake {
    directory: tempfile::TempDir,
    stopped: Arc<AtomicBool>,
}
impl Wake {
    pub fn new(ctx: &egui::Context) -> Result<Self, String> {
        let directory = tempfile::tempdir().map_err(|error| error.to_string())?;
        let listener =
            UnixListener::bind(directory.path().join("wake")).map_err(|error| error.to_string())?;
        listener
            .set_nonblocking(true)
            .map_err(|error| error.to_string())?;
        let stopped = Arc::new(AtomicBool::new(false));
        let stop = stopped.clone();
        let ctx = ctx.clone();
        std::thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(5);
            let mut stream = loop {
                if stop.load(Ordering::Acquire) || Instant::now() >= deadline {
                    return;
                }
                match listener.accept() {
                    Ok((stream, _)) => break stream,
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(10))
                    }
                    Err(_) => return,
                }
            };
            let _ = stream.set_read_timeout(Some(Duration::from_millis(250)));
            let mut bytes = [0; 8];
            let mut received = 0;
            while !stop.load(Ordering::Acquire) {
                match stream.read(&mut bytes[received..]) {
                    Ok(0) => return,
                    Ok(count) => {
                        received += count;
                        if received == bytes.len() {
                            let millis = u64::from_le_bytes(bytes);
                            if millis != u64::MAX {
                                ctx.request_repaint_after(Duration::from_millis(millis));
                            }
                            received = 0;
                        }
                    }
                    Err(error)
                        if matches!(
                            error.kind(),
                            std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                        ) => {}
                    Err(_) => return,
                }
            }
        });
        Ok(Self { directory, stopped })
    }
    pub fn configure(&self, command: &mut std::process::Command) {
        command.env(SOCKET, self.directory.path().join("wake"));
    }
}
impl Drop for Wake {
    fn drop(&mut self) {
        self.stopped.store(true, Ordering::Release);
    }
}
