use crate::protocol::Protocol;
use crate::session::{Command, Event, Message};
use serde_json::{Value, json};

fn only_request(mut requests: Vec<Value>, method: &str) -> Value {
    assert_eq!(requests.len(), 1, "{requests:?}");
    let request = requests.pop().unwrap();
    assert_eq!(request["method"], method);
    if matches!(method, "thread/start" | "thread/resume" | "turn/start") {
        assert_eq!(request["params"]["permissions"], ":read-only");
        assert_eq!(request["params"]["approvalPolicy"], "never");
    }
    request
}

fn assert_quiet((requests, events): (Vec<Value>, Vec<Event>)) {
    assert!(requests.is_empty(), "{requests:?}");
    assert!(events.is_empty(), "{events:?}");
}

fn reply(request: &Value, result: Value) -> Value {
    assert!(!request["id"].is_null());
    json!({"id": request["id"], "result": result})
}

fn connected() -> Protocol {
    let mut protocol = Protocol::new("/project".into());
    let init = protocol.initialize();
    assert_eq!(init["method"], "initialize");
    let result = json!({
        "userAgent": "elpis/0.1", "codexHome": "/profile",
        "platformFamily": "unix", "platformOs": "linux"
    });
    let (requests, events) = protocol.receive(reply(&init, result));
    only_request(requests, "initialized");
    assert_eq!(events, [Event::Ready]);
    protocol
}

fn thread_result(sandbox: Value) -> Value {
    json!({
        "thread": {
            "id": "thread", "sessionId": "thread", "preview": "", "ephemeral": false,
            "modelProvider": "openai", "createdAt": 1, "updatedAt": 1,
            "status": {"type": "idle"}, "cwd": "/project", "cliVersion": "0.1",
            "source": "exec", "historyMode": "legacy", "turns": []
        },
        "model": "gpt-5", "modelProvider": "openai", "cwd": "/project",
        "approvalPolicy": "never", "approvalsReviewer": "user", "sandbox": sandbox
    })
}

fn send() -> Command {
    Command::Send {
        id: "chat".into(),
        text: "  سلام\n".into(),
    }
}

fn resume(protocol: &mut Protocol) -> Value {
    let (requests, _) = protocol.command(Command::Resume {
        id: "chat".into(),
        thread: "thread".into(),
    });
    let request = only_request(requests, "thread/resume");
    assert_eq!(request["params"]["threadId"], "thread");
    request
}

fn first_turn(protocol: &mut Protocol) -> Value {
    let start = only_request(protocol.command(send()).0, "thread/start");
    assert_eq!(start["params"]["cwd"], "/project");
    assert_eq!(start["params"]["historyMode"], "legacy");
    let result = thread_result(json!({"type": "readOnly", "networkAccess": false}));
    let (requests, events) = protocol.receive(reply(&start, result));
    assert!(events.contains(&Event::Bound {
        id: "chat".into(),
        thread: "thread".into(),
    }));
    assert!(
        requests.is_empty(),
        "turn started before the window saved its thread"
    );
    let turn = only_request(protocol.command(send()).0, "turn/start");
    assert_eq!(turn["params"]["threadId"], "thread");
    assert_eq!(turn["params"]["input"][0]["text"], "  سلام\n");
    turn
}

fn started(request: &Value, id: &str) -> Value {
    reply(
        request,
        json!({"turn": {"id": id, "status": "inProgress", "items": []}}),
    )
}

fn delta(id: &str, text: &str) -> Value {
    json!({"method": "item/agentMessage/delta", "params": {
        "threadId": "thread", "turnId": id, "itemId": "answer", "delta": text
    }})
}

fn completed(id: &str, status: &str) -> Value {
    json!({"method": "turn/completed", "params": {
        "threadId": "thread", "turn": {"id": id, "status": status, "items": []}
    }})
}

#[test]
fn streamed_text_survives_early_delivery_and_is_not_repeated_by_item_completion() {
    let mut protocol = connected();
    let turn = first_turn(&mut protocol);
    let mut events = Vec::new();
    for message in [
        delta("foreign", "ignore"),
        delta("one", "hel"),
        started(&turn, "one"),
        delta("one", "lo"),
        json!({"method": "item/completed", "params": {
            "threadId": "thread", "turnId": "one", "completedAtMs": 12,
            "item": {"type": "agentMessage", "id": "answer", "text": "hello"}
        }}),
        completed("one", "completed"),
    ] {
        let (requests, updates) = protocol.receive(message);
        assert!(requests.is_empty());
        events.extend(updates);
    }
    events.retain(|event| !matches!(event, Event::Progress { .. }));
    assert_eq!(
        events,
        [
            Event::Delta {
                id: "chat".into(),
                text: "hel".into()
            },
            Event::Delta {
                id: "chat".into(),
                text: "lo".into()
            },
            Event::Done {
                id: "chat".into(),
                stopped: false
            },
        ]
    );
}

#[test]
fn early_stop_interrupts_the_right_turn_and_late_notifications_cannot_finish_its_successor() {
    let mut protocol = connected();
    let turn = first_turn(&mut protocol);
    let (requests, _) = protocol.command(Command::Stop { id: "chat".into() });
    assert!(requests.is_empty());
    let interrupt = only_request(protocol.receive(started(&turn, "one")).0, "turn/interrupt");
    assert_eq!(
        interrupt["params"],
        json!({"threadId": "thread", "turnId": "one"})
    );
    assert_quiet(protocol.receive(reply(&interrupt, json!({}))));
    let (_, events) = protocol.receive(completed("one", "interrupted"));
    assert!(events.contains(&Event::Done {
        id: "chat".into(),
        stopped: true
    }));

    let next = only_request(protocol.command(send()).0, "turn/start");
    assert_quiet(protocol.receive(delta("one", "late")));
    assert_quiet(protocol.receive(started(&next, "two")));
    for stale in [delta("one", "late"), completed("one", "completed")] {
        assert_quiet(protocol.receive(stale));
    }
    assert_eq!(
        protocol.receive(delta("two", "fresh")).1,
        [Event::Delta {
            id: "chat".into(),
            text: "fresh".into()
        }]
    );
}

#[test]
fn resume_restores_messages_then_continues_the_same_thread() {
    let mut protocol = connected();
    let request = resume(&mut protocol);
    let mut result = thread_result(json!({"type": "readOnly"}));
    result["thread"]["turns"] = json!([{"id": "old", "status": "completed", "items": [
        {"id": "u", "type": "userMessage", "content": [{"type": "text", "text": "Hi"}]},
        {"id": "a", "type": "agentMessage", "text": "Hello"}
    ]}]);
    let (requests, events) = protocol.receive(reply(&request, result));
    assert!(requests.is_empty());
    assert!(
        events.contains(&Event::History {
            id: "chat".into(),
            messages: vec![
                Message {
                    role: "user".into(),
                    text: "Hi".into()
                },
                Message {
                    role: "assistant".into(),
                    text: "Hello".into()
                },
            ],
        }),
        "{events:?}"
    );
    let turn = only_request(protocol.command(send()).0, "turn/start");
    assert_eq!(turn["params"]["threadId"], "thread");
}

#[test]
fn stopping_while_the_thread_opens_never_submits_the_prompt() {
    let mut protocol = connected();
    let start = only_request(protocol.command(send()).0, "thread/start");
    let (requests, _) = protocol.command(Command::Stop { id: "chat".into() });
    assert!(requests.is_empty());
    let result = thread_result(json!({"type": "readOnly", "networkAccess": false}));
    let (requests, events) = protocol.receive(reply(&start, result));
    assert!(requests.is_empty());
    assert_eq!(
        events,
        [Event::Done {
            id: "chat".into(),
            stopped: true
        }]
    );
}

#[test]
fn elevated_permissions_block_the_first_turn() {
    for sandbox in [
        json!({"type": "dangerFullAccess"}),
        json!({"type": "readOnly", "networkAccess": true}),
    ] {
        let mut protocol = connected();
        let start = only_request(protocol.command(send()).0, "thread/start");
        let (requests, events) = protocol.receive(reply(&start, thread_result(sandbox)));
        assert!(requests.is_empty());
        assert!(matches!(events.as_slice(), [Event::Error { id, .. }] if id == "chat"));
    }
}

#[test]
fn failed_resume_never_silently_replaces_the_saved_thread() {
    let mut protocol = connected();
    let request = resume(&mut protocol);
    let (requests, events) = protocol.receive(json!({
        "id": request["id"], "error": {"code": -32602, "message": "thread not found"}
    }));
    assert!(requests.is_empty());
    assert!(matches!(events.as_slice(), [Event::Error { id, .. }] if id == "chat"));
    let (requests, events) = protocol.command(send());
    assert!(requests.is_empty());
    assert!(matches!(events.as_slice(), [Event::Error { id, .. }] if id == "chat"));
}

#[test]
fn paginated_history_is_never_presented_as_an_empty_chat() {
    let mut protocol = connected();
    let request = resume(&mut protocol);
    let mut result = thread_result(json!({"type": "readOnly", "networkAccess": false}));
    result["thread"]["historyMode"] = json!("paginated");
    let (requests, events) = protocol.receive(reply(&request, result));
    assert!(requests.is_empty());
    assert!(matches!(events.as_slice(), [Event::Error { id, .. }] if id == "chat"));
}

#[test]
fn a_different_working_directory_cannot_receive_the_prompt() {
    let mut protocol = connected();
    let start = only_request(protocol.command(send()).0, "thread/start");
    let mut result = thread_result(json!({"type": "readOnly"}));
    result["thread"]["cwd"] = json!("/elsewhere");
    let (requests, events) = protocol.receive(reply(&start, result));
    assert!(requests.is_empty());
    assert!(matches!(events.as_slice(), [Event::Error { .. }]));
}
