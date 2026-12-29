//! FX keeps one active session per process. Serialize session switches with turns,
//! including the window's save between session/new and the first session/prompt.
use crate::session::{Command, Event, Message};
use serde_json::{Value, json};
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;

type Output = (Vec<Value>, Vec<Event>);

const MAX_QUEUE: usize = 16;
const MAX_TEXT: usize = 8 * 1024 * 1024;
const MAX_MESSAGES: usize = 16_384;

#[derive(Default)]
struct History {
    messages: Vec<Message>,
    bytes: usize,
    last: Value,
    invalid: bool,
}

impl History {
    fn push(&mut self, role: &str, update: &Value, text: &str) {
        if self.invalid {
            return;
        }
        let key = &update["messageId"];
        self.bytes += text.len();
        if self.bytes > MAX_TEXT || !valid_key(key) {
            self.invalid = true;
        } else if let Some(last) = self.messages.last_mut()
            && self.last == *key
            && last.role == role
        {
            last.text.push_str(text);
        } else if self.messages.len() >= MAX_MESSAGES {
            self.invalid = true;
        } else {
            self.last = key.clone();
            self.messages.push(Message {
                role: role.into(),
                text: text.into(),
            });
        }
    }
}

fn valid_key(key: &Value) -> bool {
    key.is_u64()
        || key
            .as_str()
            .is_some_and(|s| !s.is_empty() && s.len() <= 256)
}

enum Step {
    Initialize,
    New,
    AwaitSave,
    Load(History),
    Switch(String),
    Prompt { bytes: usize, last: Value },
}

struct Pending {
    id: String,
    step: Step,
    stopping: bool,
}

pub struct Protocol {
    project: PathBuf,
    mail: crate::mail::Mail,
    peers: HashMap<String, String>,
    approval: Option<(u64, Value)>,
    next_approval: u64,
    ready: bool,
    sequence: u64,
    pending: Option<Pending>,
    queue: VecDeque<Command>,
    // None marks a failed or unconfirmed load. Never fork a saved chat on failure.
    sessions: HashMap<String, Option<String>>,
    active: Option<String>,
}

fn event(event: Event) -> Output {
    (vec![], vec![event])
}

fn error(id: String, reason: &str) -> Event {
    Event::Error {
        id,
        text: reason.into(),
    }
}

fn chat(command: &Command) -> &str {
    match command {
        Command::Send { id, .. } | Command::Resume { id, .. } | Command::Stop { id } => id,
    }
}

impl Drop for Protocol {
    fn drop(&mut self) {
        self.mail.revoke();
    }
}

impl Protocol {
    pub fn new(project: PathBuf, mail: crate::mail::Mail) -> Self {
        Self {
            project,
            mail,
            peers: HashMap::new(),
            approval: None,
            next_approval: 0,
            ready: false,
            sequence: 0,
            pending: None,
            queue: VecDeque::new(),
            sessions: HashMap::new(),
            active: None,
        }
    }

    fn request(&mut self, id: String, step: Step, method: &str, params: Value) -> Value {
        self.sequence += 1;
        self.pending = Some(Pending {
            id,
            step,
            stopping: false,
        });
        json!({"jsonrpc":"2.0", "id":self.sequence, "method":method, "params":params})
    }

    pub fn initialize(&mut self) -> Value {
        self.request(
            String::new(),
            Step::Initialize,
            "initialize",
            json!({"protocolVersion":1, "clientCapabilities":{"session":{"notices":{}}},
                "clientInfo":{"name":"elpis-native","version":env!("CARGO_PKG_VERSION")}}),
        )
    }

    pub fn route(&mut self, command: Command, peer: Option<String>) -> Output {
        if let Some(peer) = peer {
            self.peers.entry(chat(&command).to_owned()).or_insert(peer);
        }
        self.command(command)
    }

    fn command(&mut self, command: Command) -> Output {
        if !self.ready {
            return Output::default();
        }
        if let Command::Stop { id } = command {
            return self.stop(id);
        }
        let id = chat(&command);
        if let Some(pending) = &self.pending
            && pending.id == id
        {
            if matches!(pending.step, Step::AwaitSave)
                && let Command::Send { id, text } = command
            {
                return (vec![self.prompt(id, text)], vec![]);
            }
            return Output::default();
        }
        if self.queue.iter().any(|cmd| chat(cmd) == id) {
            return Output::default();
        }
        if self.queue.len() >= MAX_QUEUE {
            return event(error(id.into(), "FX is busy. Try again shortly."));
        }
        match &command {
            Command::Resume { id, thread } => {
                if self.sessions.get(id).is_some_and(Option::is_some) {
                    return Output::default();
                }
                self.sessions.insert(id.clone(), None);
                if thread.trim().is_empty()
                    || thread.len() > 256
                    || self.sessions.values().flatten().any(|s| s == thread)
                    || self
                        .queue
                        .iter()
                        .any(|cmd| matches!(cmd, Command::Resume {thread: t, ..} if t == thread))
                {
                    return event(error(id.clone(), "Invalid or repeated FX session."));
                }
            }
            Command::Send { id, text } => {
                if text.trim().is_empty() || matches!(self.sessions.get(id), Some(None)) {
                    return event(error(
                        id.clone(),
                        "Check the draft and reopen the chat before sending.",
                    ));
                }
            }
            Command::Stop { .. } => unreachable!(),
        }
        if self.pending.is_some() {
            let progress = Event::Progress {
                id: id.into(),
                text: "Waiting for FX…".into(),
            };
            self.queue.push_back(command);
            return event(progress);
        }
        self.dispatch(command, vec![])
    }

    fn dispatch(&mut self, command: Command, mut events: Vec<Event>) -> Output {
        let id = chat(&command);
        let mut servers = vec![];
        if self.active.as_deref() != Some(id) || matches!(command, Command::Resume { .. }) {
            self.mail.revoke();
            if let Some(to) = self.peers.get(id) {
                match self.mail.server(id, to) {
                    Ok(server) => servers.push(server),
                    Err(_) => {
                        events.push(error(id.to_owned(), "Could not open the paired mailbox."));
                        return self.advance(events);
                    }
                }
            }
        }
        (vec![self.session_request(command, servers)], events)
    }

    fn session_request(&mut self, command: Command, servers: Vec<Value>) -> Value {
        let mut params = json!({"cwd":self.project, "mcpServers":servers});
        match command {
            Command::Resume { id, thread } => {
                self.active = None;
                params["sessionId"] = json!(thread);
                self.sessions.insert(id.clone(), Some(thread));
                self.request(id, Step::Load(History::default()), "session/load", params)
            }
            Command::Send { id, text } => {
                if self.active.as_ref() == Some(&id) {
                    return self.prompt(id, text);
                }
                self.active = None;
                if let Some(Some(thread)) = self.sessions.get(&id) {
                    params["sessionId"] = json!(thread);
                    self.request(id, Step::Switch(text), "session/resume", params)
                } else {
                    self.request(id, Step::New, "session/new", params)
                }
            }
            Command::Stop { .. } => unreachable!(),
        }
    }

    fn prompt(&mut self, id: String, text: String) -> Value {
        let params =
            json!({"sessionId":self.sessions[&id], "prompt":[{"type":"text","text":text}]});
        self.request(
            id,
            Step::Prompt {
                bytes: 0,
                last: Value::Null,
            },
            "session/prompt",
            params,
        )
    }

    fn advance(&mut self, events: Vec<Event>) -> Output {
        match self.queue.pop_front() {
            Some(command) => self.dispatch(command, events),
            None => (vec![], events),
        }
    }

    fn stop(&mut self, id: String) -> Output {
        if let Some(index) = self
            .queue
            .iter()
            .position(|cmd| matches!(cmd, Command::Send {id: queued,..} if queued == &id))
        {
            self.queue.remove(index);
            return event(error(id, "Stopped before sending."));
        }
        let Some(pending) = self.pending.as_mut().filter(|p| p.id == id && !p.stopping) else {
            return Output::default();
        };
        match pending.step {
            Step::AwaitSave => {
                self.pending = None;
                self.active = None;
                self.sessions.remove(&id);
                self.mail.revoke();
                return self.advance(vec![]);
            }
            Step::New | Step::Switch(_) => pending.stopping = true,
            Step::Prompt { .. } => {
                pending.stopping = true;
                let cancel = json!({"jsonrpc":"2.0", "method":"session/cancel",
                    "params":{"sessionId":self.sessions[&id]}});
                return (vec![cancel], vec![]);
            }
            _ => {}
        }
        Output::default()
    }

    pub fn receive(&mut self, message: Value) -> Output {
        if let Some(method) = message.get("method") {
            if let Some(id) = message.get("id") {
                if method == "session/request_permission"
                    && let Some(question) = self.approval_request(id, &message["params"])
                {
                    return event(question);
                }
                let response = if method == "session/request_permission" {
                    json!({"jsonrpc":"2.0", "id":id, "result":{"outcome":{"outcome":"cancelled"}}})
                } else {
                    json!({"jsonrpc":"2.0", "id":id, "error":{"code":-32601,"message":"Unsupported request"}})
                };
                return (vec![response], vec![]);
            }
            if method == "session/update" {
                return self.update(&message["params"]);
            }
            return Output::default();
        }
        if message["id"].as_u64() != Some(self.sequence)
            || self
                .pending
                .as_ref()
                .is_none_or(|p| matches!(p.step, Step::AwaitSave))
        {
            return Output::default();
        }
        let Pending { id, step, stopping } = self.pending.take().unwrap();
        self.approval = None;
        let result = &message["result"];
        let ok = result.is_object() && message.get("error").is_none();
        let done = match step {
            Step::Initialize => {
                if !ok
                    || result["protocolVersion"] != 1
                    || result["agentCapabilities"]["loadSession"] != true
                {
                    return event(Event::Disconnect {
                        text: "FX could not initialize chat history.".into(),
                    });
                }
                self.ready = true;
                Event::Ready
            }
            Step::New if stopping => Event::Done { id, stopped: true },
            Step::New => {
                let Some(thread) = result["sessionId"].as_str().filter(|s| {
                    ok && !s.trim().is_empty()
                        && s.len() <= 256
                        && !self.sessions.values().flatten().any(|t| t == *s)
                        && !self
                            .queue
                            .iter()
                            .any(|cmd| matches!(cmd, Command::Resume {thread, ..} if thread == *s))
                }) else {
                    return self.advance(vec![error(id, "FX could not start the chat.")]);
                };
                self.active = Some(id.clone());
                self.sessions.insert(id.clone(), Some(thread.into()));
                self.pending = Some(Pending {
                    id: id.clone(),
                    step: Step::AwaitSave,
                    stopping: false,
                });
                return event(Event::Bound {
                    id,
                    thread: thread.into(),
                });
            }
            Step::Load(history) => {
                let meta = &result["_meta"]["fx"];
                if !ok
                    || history.invalid
                    || meta["historyDamaged"] == true
                    || !meta["historyCursor"].is_null()
                    || result
                        .get("sessionId")
                        .is_some_and(|s| s.as_str() != self.sessions[&id].as_deref())
                {
                    self.sessions.insert(id.clone(), None);
                    error(id, "FX could not restore the complete chat.")
                } else {
                    self.active = Some(id.clone());
                    Event::History {
                        id,
                        messages: history.messages,
                    }
                }
            }
            Step::Switch(_) if stopping => error(id, "Stopped before sending."),
            Step::Switch(text) => {
                if ok
                    && result
                        .get("sessionId")
                        .is_none_or(|s| s.as_str() == self.sessions[&id].as_deref())
                {
                    self.active = Some(id.clone());
                    return (vec![self.prompt(id, text)], vec![]);
                }
                error(id, "FX could not return to this chat.")
            }
            Step::Prompt { .. } => match result["stopReason"].as_str().filter(|_| ok) {
                Some("end_turn") => Event::Done { id, stopped: false },
                Some("cancelled") => Event::Done { id, stopped: true },
                _ => error(id, "FX could not finish the reply."),
            },
            Step::AwaitSave => unreachable!(),
        };
        self.advance(vec![done])
    }

    fn approval_request(&mut self, id: &Value, params: &Value) -> Option<Event> {
        let pending = self.pending.as_ref()?;
        if !matches!(pending.step, Step::Prompt { .. })
            || pending.stopping
            || self.approval.is_some()
            || self.active.as_ref() != Some(&pending.id)
            || params["sessionId"].as_str()? != self.sessions.get(&pending.id)?.as_deref()?
            || !params["options"]
                .as_array()?
                .iter()
                .any(|v| v["kind"] == "allow_once" && v["optionId"] == "allow_once")
        {
            return None;
        }
        let to = self.peers.get(&pending.id)?.clone();
        let call = &params["toolCall"];
        let name = call["name"].as_str()?;
        let raw = &call["rawInput"];
        let (operation, args) = if name == "toolbox" {
            (raw["run"].as_str()?, raw["arguments"].as_object()?)
        } else {
            (name, raw.as_object()?)
        };
        let text = match operation {
            "mcp_elpis_send" if args.len() == 1 => Some(args.get("message")?.as_str()?.to_owned()),
            "mcp_elpis_inbox" if args.is_empty() => None,
            _ => return None,
        };
        self.next_approval += 1;
        self.approval = Some((self.next_approval, id.clone()));
        Some(Event::PeerPermission(crate::session::PeerPermission {
            turn: self.next_approval,
            from: pending.id.clone(),
            to,
            text,
        }))
    }

    pub fn permit(&mut self, turn: u64, allow: bool) -> Output {
        if self.approval.as_ref().is_none_or(|(key, _)| *key != turn) {
            return Output::default();
        }
        let (_, id) = self.approval.take().unwrap();
        let outcome = if allow {
            json!({"outcome":"selected","optionId":"allow_once"})
        } else {
            json!({"outcome":"cancelled"})
        };
        (
            vec![json!({"jsonrpc":"2.0", "id":id, "result":{"outcome":outcome}})],
            vec![],
        )
    }

    fn update(&mut self, params: &Value) -> Output {
        let Some(pending) = &mut self.pending else {
            return Output::default();
        };
        let id = &pending.id;
        let Some(Some(session)) = self.sessions.get(id) else {
            return Output::default();
        };
        if params["sessionId"].as_str() != Some(session.as_str()) {
            return Output::default();
        }
        let update = &params["update"];
        let role = match update["sessionUpdate"].as_str() {
            // Without notice support FX emits operational messages as assistant
            // text, which would incorrectly acknowledge a still-unsent draft.
            Some("notice") if matches!(pending.step, Step::Prompt { .. }) => {
                if let Some(title) = update["title"].as_str() {
                    return event(Event::Progress {
                        id: id.clone(),
                        text: title.chars().take(256).collect(),
                    });
                }
                return Output::default();
            }
            Some("agent_message_chunk") => "assistant",
            Some("user_message_chunk") => "user",
            _ => return Output::default(),
        };
        let content = &update["content"];
        let text = content["text"]
            .as_str()
            .filter(|_| content["type"] == "text");
        match &mut pending.step {
            Step::Load(history) => match text {
                Some(text) => history.push(role, update, text),
                None => history.invalid = true,
            },
            Step::Prompt { bytes, last } if role == "assistant" => {
                let Some(text) = text.filter(|s| !s.is_empty()) else {
                    return Output::default();
                };
                let key = &update["messageId"];
                *bytes += text.len();
                if *bytes > MAX_TEXT || !valid_key(key) {
                    return event(Event::Disconnect {
                        text: "Oversized or invalid FX reply.".into(),
                    });
                }
                let separator = if !last.is_null() && *last != *key {
                    "\n\n"
                } else {
                    ""
                };
                *last = key.clone();
                return event(Event::Delta {
                    id: id.clone(),
                    text: format!("{separator}{text}"),
                });
            }
            _ => {}
        }
        Output::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ready() -> Protocol {
        connect(Default::default())
    }

    fn connect(mail: crate::mail::Mail) -> Protocol {
        let mut p = Protocol::new("/project".into(), mail);
        let request = p.initialize();
        let ready = p.receive(json!({"id":request["id"], "result":{
            "protocolVersion":1, "agentCapabilities":{"loadSession":true}
        }}));
        assert_eq!(ready.1, [Event::Ready]);
        p
    }

    fn send(id: &str) -> Command {
        Command::Send {
            id: id.into(),
            text: "hello".into(),
        }
    }

    #[test]
    fn only_the_current_peer_request_can_be_approved_once() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        let mut p =
            connect(crate::mail::Mail::open(dir.path(), eframe::egui::Context::default()).unwrap());
        let start = p.route(send("chat-2"), Some("chat-3".into())).0.remove(0);
        let bound = p.receive(json!({"id":start["id"],"result":{"sessionId":"known"}}));
        assert!(matches!(bound.1.as_slice(), [Event::Bound { .. }]));
        p.route(send("chat-2"), Some("chat-3".into()));
        let request = |session: &str, method: &str| {
            json!({"id":42,"method":"session/request_permission","params":{
                "sessionId":session,"toolCall":{"name":"toolbox","rawInput":{"run":method,"arguments":{}}},
                "options":[{"optionId":"allow_once","kind":"allow_once"}]
            }})
        };
        for forged in [
            request("foreign", "mcp_elpis_inbox"),
            request("known", "shell"),
        ] {
            assert_eq!(
                p.receive(forged).0[0]["result"]["outcome"]["outcome"],
                "cancelled"
            );
        }
        let question = p.receive(request("known", "mcp_elpis_inbox"));
        let [Event::PeerPermission(q)] = question.1.as_slice() else {
            panic!("missing permission prompt")
        };
        assert_eq!(q.to, "chat-3");
        assert!(p.permit(q.turn + 1, true).0.is_empty());
        assert_eq!(
            p.permit(q.turn, false).0[0]["result"]["outcome"]["outcome"],
            "cancelled"
        );
        assert!(p.permit(q.turn, true).0.is_empty());
    }

    fn chunk(thread: &str, text: &str) -> Value {
        json!({"method":"session/update","params":{"sessionId":thread, "update":{
            "sessionUpdate":"agent_message_chunk","messageId":0,"content":{"type":"text","text":text}
        }}})
    }

    #[test]
    fn saves_before_prompt_and_waits_for_cancel_before_switching() {
        let mut p = ready();
        let new = p.command(send("a")).0.remove(0);
        assert_eq!(new["method"], "session/new");
        assert!(new["params"].get("prompt").is_none());
        assert!(p.command(send("b")).0.is_empty());
        let bound = p.receive(json!({"id":new["id"],"result":{"sessionId":"one"}}));
        assert!(bound.0.is_empty());
        assert_eq!(
            bound.1,
            [Event::Bound {
                id: "a".into(),
                thread: "one".into()
            }]
        );
        let prompt = p.command(send("a")).0.remove(0);
        assert_eq!(prompt["params"]["sessionId"], "one");
        assert_eq!(prompt["params"]["prompt"][0]["text"], "hello");
        let notice = p.receive(
            json!({"method":"session/update","params":{"sessionId":"one",
            "update":{"sessionUpdate":"notice","title":"Connecting"}}}),
        );
        assert!(matches!(notice.1.as_slice(), [Event::Progress { .. }]));
        assert!(p.receive(chunk("other", "wrong")).1.is_empty());
        let denied = p.receive(json!({"method":"session/request_permission","id":prompt["id"]}));
        assert_eq!(denied.0[0]["result"]["outcome"]["outcome"], "cancelled");
        let stop = p.command(Command::Stop { id: "a".into() });
        assert_eq!(stop.0[0]["method"], "session/cancel");
        assert!(stop.1.is_empty());
        let done = p.receive(json!({"id":prompt["id"],"result":{"stopReason":"cancelled"}}));
        assert_eq!(
            done.1,
            [Event::Done {
                id: "a".into(),
                stopped: true
            }]
        );
        assert_eq!(done.0[0]["method"], "session/new");
    }

    #[test]
    fn restores_history_once_and_reselects_session_before_followup() {
        let mut p = ready();
        for id in ["a", "b", "c", "d", "e"] {
            let load = p
                .command(Command::Resume {
                    id: id.into(),
                    thread: id.into(),
                })
                .0
                .remove(0);
            assert_eq!(load["method"], "session/load");
            assert!(p.receive(chunk(id, "hel")).1.is_empty());
            assert!(p.receive(chunk(id, "lo")).1.is_empty());
            let history = p.receive(json!({"id":load["id"], "result":{}}));
            assert_eq!(
                history.1,
                [Event::History {
                    id: id.into(),
                    messages: vec![Message {
                        role: "assistant".into(),
                        text: "hello".into()
                    }]
                }]
            );
        }
        let switch = p.command(send("a")).0.remove(0);
        assert_eq!(switch["method"], "session/resume");
        assert_eq!(switch["params"]["sessionId"], "a");
        let prompt = p.receive(json!({"id":switch["id"],"result":{}}));
        assert_eq!(prompt.0[0]["method"], "session/prompt");
        assert_eq!(prompt.0[0]["params"]["sessionId"], "a");
    }

    #[test]
    fn damaged_load_cannot_fork_or_send_the_draft() {
        let mut p = ready();
        let load = p
            .command(Command::Resume {
                id: "a".into(),
                thread: "one".into(),
            })
            .0
            .remove(0);
        p.receive(chunk("one", "partial"));
        let result =
            p.receive(json!({"id":load["id"],"result":{"_meta":{"fx":{"historyDamaged":true}}}}));
        assert!(matches!(result.1.as_slice(), [Event::Error { .. }]));
        assert!(p.command(send("a")).0.is_empty());
    }
}
