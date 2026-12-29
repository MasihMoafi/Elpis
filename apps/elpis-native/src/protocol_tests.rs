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

fn final_item(turn: &str, item: &str, text: &str) -> Value {
    json!({"method": "item/completed", "params": {
        "threadId": "thread", "turnId": turn, "completedAtMs": 12,
        "item": {"type": "agentMessage", "id": item, "text": text}
    }})
}

fn summary(turn: &str, text: &str) -> Value {
    let mut message = completed(turn, "completed");
    message["params"]["turn"]["itemsView"] = json!("summary");
    message["params"]["turn"]["items"] = json!([{
        "type": "agentMessage", "id": "answer", "text": text
    }]);
    message
}

fn replacement(text: &str) -> Event {
    Event::ReplaceReply {
        id: "chat".into(),
        text: text.into(),
    }
}

fn rejected(request: &Value) -> Value {
    json!({"id": request["id"], "error": {"code": -32602, "message": "cannot stop"}})
}

#[test]
fn read_only_requests_are_declined_without_echoing_arguments_or_resolving_our_turn() {
    let mut protocol = connected();
    let turn = first_turn(&mut protocol);
    // Both peers can have an outstanding request with the same numeric id.
    let id = &turn["id"];
    for (method, result) in [
        (
            "item/fileChange/requestApproval",
            json!({"decision":"decline"}),
        ),
        (
            "item/commandExecution/requestApproval",
            json!({"decision":"decline"}),
        ),
        (
            "item/permissions/requestApproval",
            json!({"permissions":{}, "scope":"turn"}),
        ),
    ] {
        let (responses, events) = protocol.receive(json!({
            "method":method, "id":id, "params":{"reason":"private", "grantRoot":"/project"}
        }));
        assert_eq!(responses, [json!({"id":id, "result":result})]);
        assert!(events.is_empty());
    }
    let (responses, events) = protocol.receive(json!({
        "method":"unknown/requestApproval", "id":"foreign", "params":{"text":"private"}
    }));
    assert_eq!(
        responses,
        [json!({"id":"foreign", "error":{"code":-32601,"message":"Unsupported request"}})]
    );
    assert!(events.is_empty());
    assert_quiet(protocol.receive(started(&turn, "one")));
    only_request(
        protocol.command(Command::Stop { id: "chat".into() }).0,
        "turn/interrupt",
    );
}

#[test]
fn rejected_stop_keeps_the_turn_busy_recovers_output_and_allows_retry() {
    let mut protocol = connected();
    let turn = first_turn(&mut protocol);
    assert_quiet(protocol.receive(started(&turn, "one")));
    let stop = Command::Stop { id: "chat".into() };
    let interrupt = only_request(protocol.command(stop.clone()).0, "turn/interrupt");
    assert_quiet(protocol.receive(delta("one", "part")));
    assert_quiet(protocol.receive(final_item("one", "answer", "full")));
    let rejection = Event::StopRejected { id: "chat".into() };
    assert_eq!(
        protocol.receive(rejected(&interrupt)).1,
        [rejection, replacement("full")]
    );
    assert_quiet(protocol.command(send()));
    let retry = only_request(protocol.command(stop).0, "turn/interrupt");
    assert_eq!(interrupt["params"], retry["params"]);
    assert_ne!(interrupt["id"], retry["id"]);
    assert_quiet(protocol.receive(reply(&retry, json!({}))));
    assert_eq!(
        protocol.receive(completed("one", "interrupted")).1,
        [Event::Done {
            id: "chat".into(),
            stopped: true
        }]
    );
}

#[test]
fn normal_completion_can_win_stop_and_a_late_rejection_cannot_unlock_another_turn() {
    let mut protocol = connected();
    let turn = first_turn(&mut protocol);
    let stop = Command::Stop { id: "chat".into() };
    assert_quiet(protocol.command(stop.clone()));
    assert_quiet(protocol.receive(delta("one", "partial")));
    let interrupt = only_request(protocol.receive(started(&turn, "one")).0, "turn/interrupt");
    assert_eq!(
        protocol.receive(summary("one", "finished")).1,
        [
            replacement("finished"),
            Event::Done {
                id: "chat".into(),
                stopped: false
            }
        ]
    );
    let next = only_request(protocol.command(send()).0, "turn/start");
    assert_quiet(protocol.receive(started(&next, "two")));
    only_request(protocol.command(stop.clone()).0, "turn/interrupt");
    assert_quiet(protocol.receive(rejected(&interrupt)));
    assert_quiet(protocol.command(stop));
    assert_quiet(protocol.command(send()));
}

#[test]
fn completed_items_correct_interleaved_output_once_even_when_the_summary_repeats() {
    let mut protocol = connected();
    let turn = first_turn(&mut protocol);
    for item in ["intro", "answer"] {
        assert_quiet(
            protocol.receive(json!({"method": "item/started", "params": {
                "threadId": "thread", "turnId": "one",
                "item": {"type": "agentMessage", "id": item, "text": ""}
            }})),
        );
    }
    assert_quiet(protocol.receive(delta("one", "سلام")));
    let mut first = delta("one", "part");
    first["params"]["itemId"] = json!("intro");
    assert_quiet(protocol.receive(first));
    assert_quiet(protocol.receive(final_item("one", "intro", "corrected")));
    let events = protocol.receive(started(&turn, "one")).1;
    assert_eq!(events.last(), Some(&replacement("corrected\n\nسلام")));
    assert_eq!(
        protocol.receive(final_item("one", "answer", "سلام!")).1,
        [replacement("corrected\n\nسلام!")]
    );
    assert_quiet(protocol.receive(final_item("one", "answer", "سلام!")));
    assert_quiet(protocol.receive(delta("one", "!")));
    assert_eq!(
        protocol.receive(summary("one", "سلام!")).1,
        [Event::Done {
            id: "chat".into(),
            stopped: false
        }]
    );
    assert_quiet(protocol.receive(summary("one", "سلام!")));
}

#[test]
fn early_message_overflow_does_not_drop_a_different_chats_turn_with_the_same_id() {
    let mut protocol = connected();
    let turn = first_turn(&mut protocol);
    let other = Command::Send {
        id: "other".into(),
        text: "hello".into(),
    };
    let start = only_request(protocol.command(other.clone()).0, "thread/start");
    let mut result = thread_result(json!({"type": "readOnly"}));
    result["thread"]["id"] = json!("other-thread");
    protocol.receive(reply(&start, result));
    let other_turn = only_request(protocol.command(other).0, "turn/start");
    let mut other_reply = summary("one", "other answer");
    other_reply["params"]["threadId"] = json!("other-thread");
    assert_quiet(protocol.receive(other_reply));
    for _ in 0..256 {
        assert_quiet(protocol.receive(delta("one", "x")));
    }
    let (_, events) = protocol.receive(delta("one", "x"));
    assert!(matches!(events.as_slice(), [Event::Error { id, .. }] if id == "chat"));
    assert_quiet(protocol.receive(started(&turn, "one")));
    assert_eq!(
        protocol.receive(started(&other_turn, "one")).1,
        [
            Event::ReplaceReply {
                id: "other".into(),
                text: "other answer".into()
            },
            Event::Done {
                id: "other".into(),
                stopped: false
            }
        ]
    );
}

#[test]
fn excess_early_output_requires_reopening_before_another_send() {
    let mut protocol = connected();
    let turn = first_turn(&mut protocol);
    let oversized = delta("one", &"x".repeat(1024 * 1024 + 1));
    let (requests, events) = protocol.receive(oversized);
    assert!(requests.is_empty());
    assert!(matches!(events.as_slice(), [Event::Error { text, .. }] if text.contains("Reopen")));
    assert_quiet(protocol.receive(started(&turn, "one")));
    assert_quiet(protocol.receive(completed("one", "completed")));
    let (requests, events) = protocol.command(send());
    assert!(requests.is_empty());
    assert!(matches!(events.as_slice(), [Event::Error { .. }]));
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
        final_item("one", "answer", "hello"),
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
