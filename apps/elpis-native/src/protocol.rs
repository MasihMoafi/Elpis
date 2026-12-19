//! The transport owns the process. This state machine owns request and turn routing.
use crate::history::messages;
use crate::session::{Command, Event};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;

type Output = (Vec<Value>, Vec<Event>);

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
    streamed: HashSet<String>,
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
        if message.get("method").is_some() {
            if let Some(id) = message.get("id") {
                return (
                    vec![json!({"id":id, "error":{"code":-32601,"message":"Unsupported request"}})],
                    vec![],
                );
            }
            return (vec![], self.notify(message).into_iter().collect());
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
                if failed && self.runs.get(&id).and_then(|r| r.turn.as_ref()) == Some(&turn) {
                    return self.error(id, "Elpis could not confirm the stop.");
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
                    .filter_map(|m| self.notify(m))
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

    fn notify(&mut self, message: Value) -> Option<Event> {
        let p = &message["params"];
        let thread = nonempty(&p["threadId"])?;
        let (id, _) = self.threads.iter().find(|(_, value)| *value == thread)?;
        let run = self.runs.get_mut(id)?;
        let method = message["method"].as_str()?;
        let turn = if method == "turn/completed" || method == "turn/started" {
            nonempty(&p["turn"]["id"])?
        } else {
            nonempty(&p["turnId"])?
        };
        let Some(expected) = &run.turn else {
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
            self.runs.remove(&id);
            return Some(match status {
                Some("completed" | "interrupted") => Event::Done {
                    id,
                    stopped: status == Some("interrupted"),
                },
                _ => Event::Error {
                    id,
                    text: "Elpis could not finish the reply.".into(),
                },
            });
        }
        if run.stopping {
            return None;
        }
        let item = &p["item"];
        let progress = match method {
            "item/agentMessage/delta" => {
                let text = nonempty(&p["delta"])?;
                run.streamed.insert(nonempty(&p["itemId"])?.into());
                return Some(Event::Delta {
                    id,
                    text: text.into(),
                });
            }
            "item/completed" if item["type"] == "agentMessage" => {
                let text = nonempty(&item["text"])?;
                return run
                    .streamed
                    .insert(nonempty(&item["id"])?.into())
                    .then(|| Event::Delta {
                        id,
                        text: text.into(),
                    });
            }
            "item/mcpToolCall/progress" => nonempty(&p["message"])?,
            "turn/started" => "Working",
            "item/started" => match item["type"].as_str()? {
                "reasoning" => "Thinking",
                "agentMessage" => "Writing",
                "commandExecution" => "Running a command",
                "webSearch" => "Searching the web",
                "mcpToolCall" => "Using a tool",
                _ => return None,
            },
            _ => return None,
        };
        Some(Event::Progress {
            id,
            text: progress.into(),
        })
    }
}

fn nonempty(value: &Value) -> Option<&str> {
    value.as_str().filter(|s| !s.is_empty())
}
