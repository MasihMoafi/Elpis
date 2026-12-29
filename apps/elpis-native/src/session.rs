//! Commands and events belong to a local chat. Engine identifiers stay separate.
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Demo,
    Server,
    Fx,
}

impl Mode {
    pub fn label(self) -> &'static str {
        match self {
            Self::Demo => "Offline demo",
            Self::Server => "Read-only",
            Self::Fx => "FX",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Message {
    pub role: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Command {
    Resume { id: String, thread: String },
    Send { id: String, text: String },
    Stop { id: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PeerPermission {
    pub turn: u64,
    pub from: String,
    pub to: String,
    pub text: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Event {
    Ready,
    PeerPermission(PeerPermission),
    Bound { id: String, thread: String },
    History { id: String, messages: Vec<Message> },
    Delta { id: String, text: String },
    ReplaceReply { id: String, text: String },
    Progress { id: String, text: String },
    StopRejected { id: String },
    Done { id: String, stopped: bool },
    Error { id: String, text: String },
    Disconnect { text: String },
}
