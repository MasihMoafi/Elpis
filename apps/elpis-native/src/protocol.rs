//! The transport owns the process. This state machine owns request and turn routing.
use crate::history::messages;
use crate::session::{Command, Event};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;

type Output = (Vec<Value>, Vec<Event>);

const MAX_EARLY_MESSAGES: usize = 256;
const MAX_EARLY_BYTES: usize = 1024 * 1024;

enum Pending {
    Initialize,
    Start(String),
    Resume(String, String),
    Turn(String),
    Interrupt(String, String),
}

#[derive(Default)]
struct Run {
    turn: Option<String>,
    stopping: bool,
    early: Vec<Value>,
    early_bytes: usize,
    items: Vec<ReplyItem>,
}

struct ReplyItem {
    id: String,
    text: String,
    complete: bool,
}

impl Run {
    fn item_index(&mut self, id: &str) -> usize {
        if let Some(index) = self.items.iter().position(|item| item.id == id) {
            return index;
        }
        self.items.push(ReplyItem {
            id: id.into(),
            text: String::new(),
            complete: false,
        });
        self.items.len() - 1
    }

    fn snapshot(&self, id: &str) -> Event {
        let text = self
            .items
            .iter()
            .map(|item| item.text.as_str())
            .filter(|text| !text.is_empty())
            .collect::<Vec<_>>()
            .join("\n\n");
        Event::ReplaceReply {
            id: id.into(),
            text,
        }
    }

    fn delta(&mut self, id: String, item_id: &str, text: &str) -> Option<Event> {
        let index = self.item_index(item_id);
        let item = &mut self.items[index];
        if item.complete {
            return None;
        }
        let first = item.text.is_empty();
        item.text.push_str(text);
        if self.stopping {
            return None;
        }
        // Only a continuation of the last item can be appended unconditionally.
        if index + 1 != self.items.len() || (first && index != 0) {
            return Some(self.snapshot(&id));
        }
        Some(Event::Delta {
            id,
            text: text.into(),
        })
    }

    fn complete_item(&mut self, item: &Value) -> bool {
        if item["type"] != "agentMessage" {
            return false;
        }
        let (Some(id), Some(text)) = (nonempty(&item["id"]), item["text"].as_str()) else {
            return false;
        };
        let index = self.item_index(id);
        let reply = &mut self.items[index];
        reply.complete = true;
        if reply.text == text {
            return false;
        }
        text.clone_into(&mut reply.text);
        true
    }
}

pub struct Protocol {
    project: PathBuf,
    ready: bool,
    sequence: u64,
    pending: HashMap<u64, Pending>,
    threads: HashMap<String, String>,
    runs: HashMap<String, Run>,
    unconfirmed: HashSet<String>,
}

impl Protocol {
    pub fn new(project: PathBuf) -> Self {
        Self {
            project,
            ready: false,
            sequence: 0,
            pending: HashMap::new(),
            threads: HashMap::new(),
            runs: HashMap::new(),
            unconfirmed: HashSet::new(),
        }
    }

    fn request(&mut self, method: &str, params: Value, pending: Pending) -> Value {
        self.sequence += 1;
        self.pending.insert(self.sequence, pending);
        json!({"id": self.sequence, "method": method, "params": params})
    }

    pub fn initialize(&mut self) -> Value {
        self.request(
            "initialize",
            json!({
                "clientInfo": {"name": "elpis-native", "version": env!("CARGO_PKG_VERSION")},
                "capabilities": {"experimentalApi": true}
            }),
            Pending::Initialize,
        )
    }

    pub fn command(&mut self, command: Command) -> Output {
        if !self.ready {
            return Output::default();
        }
        let id = match &command {
            Command::Stop { id } => {
                let Some(run) = self.runs.get_mut(id) else {
                    return Output::default();
                };
                if run.stopping {
                    return Output::default();
                }
                run.stopping = true;
                return (self.interrupt(id).into_iter().collect(), vec![]);
            }
            Command::Send { id, .. } | Command::Resume { id, .. } => id,
        };
        if self.runs.contains_key(id)
            || self
                .pending
                .values()
                .any(|p| matches!(p, Pending::Resume(chat, _) if chat == id))
        {
            return Output::default();
        }
        let mut params = json!({
            "cwd": self.project, "permissions": ":read-only", "approvalPolicy": "never"
        });
        let request = match command {
            Command::Resume { id, thread } => {
                if self.threads.contains_key(&id) {
                    return Output::default();
                }
                self.unconfirmed.insert(id.clone());
                params["threadId"] = json!(thread);
                params["excludeTurns"] = json!(false);
                self.request("thread/resume", params, Pending::Resume(id, thread))
            }
            Command::Send { id, text } => {
                if text.trim().is_empty() {
                    return Output::default();
                }
                if self.unconfirmed.contains(&id) {
                    return self.error(id, "Reopen the saved chat before sending.");
                }
                self.runs.insert(id.clone(), Run::default());
                if self.threads.contains_key(&id) {
                    self.start_turn(id, text)
                } else {
                    params["ephemeral"] = json!(false);
                    // Paginated threads omit the transcript even with excludeTurns=false.
                    params["historyMode"] = json!("legacy");
                    self.request("thread/start", params, Pending::Start(id))
                }
            }
            Command::Stop { .. } => unreachable!(),
        };
        (vec![request], vec![])
    }

    fn start_turn(&mut self, id: String, text: String) -> Value {
        self.request(
            "turn/start",
            json!({
                "threadId": self.threads[&id], "permissions": ":read-only", "approvalPolicy": "never",
                "input": [{"type": "text", "text": text, "text_elements": []}]
            }),
            Pending::Turn(id),
        )
    }

    fn interrupt(&mut self, id: &str) -> Option<Value> {
        let run = self.runs.get(id)?;
        if !run.stopping {
            return None;
        }
        let turn = run.turn.clone()?;
        Some(self.request(
            "turn/interrupt",
            json!({"threadId": self.threads[id], "turnId": turn}),
            Pending::Interrupt(id.into(), turn),
        ))
    }

    pub fn receive(&mut self, message: Value) -> Output {
        if let Some(method) = message.get("method") {
            if let Some(id) = message.get("id") {
                // Server requests use a separate id space. Never echo proposed changes or grants.
                let response = match method.as_str().unwrap_or_default() {
                    "item/fileChange/requestApproval" | "item/commandExecution/requestApproval" => {
                        json!({"id":id, "result":{"decision":"decline"}})
                    }
                    "item/permissions/requestApproval" => {
                        json!({"id":id, "result":{"permissions":{}, "scope":"turn"}})
                    }
                    _ => json!({"id":id, "error":{"code":-32601,"message":"Unsupported request"}}),
                };
                return (vec![response], vec![]);
            }
            return (vec![], self.notify(message).unwrap_or_default());
        }
        let Some(pending) = message["id"].as_u64().and_then(|n| self.pending.remove(&n)) else {
            return Output::default();
        };
        let result = &message["result"];
        let failed = message.get("error").is_some() || !result.is_object();
        match pending {
            Pending::Initialize if failed => (
                vec![],
                vec![Event::Disconnect {
                    text: "Elpis could not initialize the session.".into(),
                }],
            ),
            Pending::Initialize => {
                self.ready = true;
                (vec![json!({"method":"initialized"})], vec![Event::Ready])
            }
            Pending::Interrupt(id, turn) => {
                if failed
                    && let Some(run) = self.runs.get_mut(&id)
                    && run.turn.as_ref() == Some(&turn)
                {
                    run.stopping = false;
                    let mut events = vec![Event::StopRejected { id: id.clone() }];
                    if !run.items.is_empty() {
                        events.push(run.snapshot(&id));
                    }
                    return (vec![], events);
                }
                Output::default()
            }
            Pending::Turn(id) => {
                let Some(turn) = nonempty(&result["turn"]["id"]).filter(|_| !failed) else {
                    return self.error(id, "Elpis could not start the reply.");
                };
                let run = self.runs.get_mut(&id).unwrap();
                run.turn = Some(turn.into());
                // A notification can beat the response. Only the response identifies our turn.
                let events = std::mem::take(&mut run.early)
                    .into_iter()
                    .flat_map(|m| self.notify(m).unwrap_or_default())
                    .collect();
                (self.interrupt(&id).into_iter().collect(), events)
            }
            Pending::Start(id) => {
                if self.runs[&id].stopping {
                    self.runs.remove(&id);
                    return (vec![], vec![Event::Done { id, stopped: true }]);
                }
                let Some(thread) = self.checked_thread(result).filter(|_| !failed) else {
                    return self.error(id, "Elpis could not confirm a read-only chat.");
                };
                // The window must save the thread link before it releases the first prompt.
                self.runs.remove(&id);
                self.threads.insert(id.clone(), thread.clone());
                (vec![], vec![Event::Bound { id, thread }])
            }
            Pending::Resume(id, thread) => {
                if failed || self.checked_thread(result).as_ref() != Some(&thread) {
                    return self.error(id, "Elpis could not confirm the saved read-only chat.");
                }
                match messages(&result["thread"]) {
                    Ok(messages) => {
                        self.unconfirmed.remove(&id);
                        self.threads.insert(id.clone(), thread);
                        (vec![], vec![Event::History { id, messages }])
                    }
                    Err(text) => self.error(id, &text),
                }
            }
        }
    }

    fn checked_thread(&self, result: &Value) -> Option<String> {
        let thread = nonempty(&result["thread"]["id"])?;
        (result["cwd"].as_str().map(std::path::Path::new) == Some(self.project.as_path())
            && result["thread"]["cwd"] == result["cwd"]
            && result["approvalPolicy"] == "never"
            && result["sandbox"]["type"] == "readOnly"
            && result["sandbox"]
                .get("networkAccess")
                .is_none_or(|value| value == false)
            && result["thread"]
                .get("ephemeral")
                .is_none_or(|value| value == false)
            && result["thread"]
                .get("historyMode")
                .is_none_or(|value| value == "legacy")
            && !self.threads.values().any(|existing| existing == thread))
        .then(|| thread.to_owned())
    }

    fn error(&mut self, id: String, text: &str) -> Output {
        self.runs.remove(&id);
        (
            vec![],
            vec![Event::Error {
                id,
                text: text.into(),
            }],
        )
    }

    fn notify(&mut self, message: Value) -> Option<Vec<Event>> {
        let p = &message["params"];
        let thread = nonempty(&p["threadId"])?;
        let (id, _) = self.threads.iter().find(|(_, value)| *value == thread)?;
        let run = self.runs.get_mut(id)?;
        let method = message["method"].as_str()?;
        let turn = match method {
            "turn/completed" | "turn/started" => nonempty(&p["turn"]["id"])?,
            "item/agentMessage/delta"
            | "item/completed"
            | "item/started"
            | "item/mcpToolCall/progress" => nonempty(&p["turnId"])?,
            _ => return None,
        };
        let Some(expected) = &run.turn else {
            run.early_bytes += message.to_string().len();
            if run.early.len() >= MAX_EARLY_MESSAGES || run.early_bytes > MAX_EARLY_BYTES {
                let id = id.clone();
                self.pending
                    .retain(|_, pending| !matches!(pending, Pending::Turn(chat) if chat == &id));
                self.unconfirmed.insert(id.clone());
                let reason = "Too much early output. Reopen this chat to recover.";
                return Some(self.error(id, reason).1);
            }
            run.early.push(message);
            return None;
        };
        if expected != turn {
            return None;
        }
        let id = id.clone();
        if method == "turn/completed" {
            let status = p["turn"]["status"].as_str();
            if status == Some("inProgress") {
                return None;
            }
            let mut events = Vec::new();
            if status == Some("completed") {
                // A summary may repeat just the final item. Keep all earlier items.
                let mut changed = false;
                if let Some(items) = p["turn"]["items"].as_array() {
                    for item in items {
                        changed |= run.complete_item(item);
                    }
                }
                if changed || (run.stopping && !run.items.is_empty()) {
                    events.push(run.snapshot(&id));
                }
            }
            self.runs.remove(&id);
            events.push(match status {
                Some("completed" | "interrupted") => Event::Done {
                    id,
                    stopped: status == Some("interrupted"),
                },
                _ => Event::Error {
                    id,
                    text: "Elpis could not finish the reply.".into(),
                },
            });
            return Some(events);
        }
        let item = &p["item"];
        let progress = match method {
            "item/agentMessage/delta" => {
                let text = nonempty(&p["delta"])?;
                let event = run.delta(id, nonempty(&p["itemId"])?, text)?;
                return Some(vec![event]);
            }
            "item/completed" => {
                let changed = run.complete_item(item);
                return (changed && !run.stopping).then(|| vec![run.snapshot(&id)]);
            }
            "item/mcpToolCall/progress" => nonempty(&p["message"])?,
            "turn/started" => "Working",
            "item/started" => match item["type"].as_str()? {
                "reasoning" => "Thinking",
                "agentMessage" => {
                    if let Some(item_id) = nonempty(&item["id"]) {
                        run.item_index(item_id);
                    }
                    "Writing"
                }
                "commandExecution" => "Running a command",
                "webSearch" => "Searching the web",
                "mcpToolCall" => "Using a tool",
                _ => return None,
            },
            _ => return None,
        };
        if run.stopping {
            return None;
        }
        Some(vec![Event::Progress {
            id,
            text: progress.into(),
        }])
    }
}

fn nonempty(value: &Value) -> Option<&str> {
    value.as_str().filter(|s| !s.is_empty())
}
