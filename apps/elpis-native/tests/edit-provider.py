#!/usr/bin/python3
"""Offline app-server peer for native-edit-window.sh. The window owns every send."""

import json
import os
import sys
from pathlib import Path

profile = Path(os.environ["CODEX_HOME"]).parent
project = profile / "project"
assert sys.argv[1:] == ["app-server", "--listen", "stdio://"]
assert project == Path.cwd() and Path(__file__).parent == profile
target = project / "note.txt"
thread = "saved-chat"
history = profile / "interrupted.json"
sys.stderr = (profile / "peer.log").open("a")


def record(message):
    with (profile / "requests").open("a") as log:
        print(json.dumps(message), file=log)


def receive(method):
    message = json.loads(input())
    record(message)
    assert message.get("method") == method, message
    if method in ("thread/start", "thread/resume", "turn/start"):
        assert message["params"]["permissions"] == ":read-only"
        assert message["params"]["approvalPolicy"] == "never"
    return message


def send(**fields):
    print(json.dumps(fields), flush=True)


def check_denial(request_id):
    send(
        id=request_id,
        method="item/fileChange/requestApproval",
        params=dict(
            threadId=thread, turnId="edit", itemId="patch", startedAtMs=1,
            grantRoot=str(project), reason="Append a line to note.txt",
        ),
    )
    answer = receive(None)
    if answer.get("result", {}).get("decision") in ("accept", "acceptForSession"):
        with target.open("a") as note:
            print("unexpected edit", file=note)
    assert answer == {"id": request_id, "result": {"decision": "decline"}}


init = receive("initialize")
send(id=init["id"], result={})
receive("initialized")
restoring = history.exists()
opening = receive("thread/resume" if restoring else "thread/start")
assert opening["params"]["cwd"] == str(project)
if restoring:
    assert opening["params"]["threadId"] == thread
    # A stale approval may be reissued while the resume response is outstanding.
    check_denial("stale-edit")
turns = [json.loads(history.read_text())] if restoring else []
send(
    id=opening["id"],
    result=dict(
        cwd=str(project), approvalPolicy="never", sandbox={"type": "readOnly"},
        thread=dict(id=thread, cwd=str(project), turns=turns),
    ),
)
request = receive("turn/start")
assert request["params"]["threadId"] == thread
prompt = request["params"]["input"]
assert len(prompt) == 1 and prompt[0]["type"] == "text"
if not restoring:
    assert prompt[0]["text"] == "edit the note"
    # Hold the turn id until the window shows the pending Stop request.
    with (profile / "release").open() as gate:
        assert gate.readline().strip() == "release"
    # Race a write request against cancellation before acknowledging the turn.
    check_denial(request["id"])
    send(id=request["id"], result={"turn": {"id": "edit", "status": "inProgress"}})
    interrupt = receive("turn/interrupt")
    assert interrupt["params"] == {"threadId": thread, "turnId": "edit"}
    stopped = dict(id="edit", status="interrupted", items=[dict(type="userMessage", content=prompt)])
    history.write_text(json.dumps(stopped))
    send(id=interrupt["id"], result={})
    send(method="turn/completed", params=dict(threadId=thread, turn=stopped))
    # Exit before any further prompt. The next launch must resume the same chat.
else:
    assert prompt[0]["text"] == "read the note"
    send(method="turn/completed", params=dict(threadId=thread, turn=turns[0]))
    send(id=request["id"], result={"turn": {"id": "read", "status": "inProgress"}})
    item = dict(type="agentMessage", id="answer", text=target.read_text().strip())
    done = dict(id="read", status="completed", items=[item])
    send(method="turn/completed", params=dict(threadId=thread, turn=done))
    # Keep recording until the window closes so a duplicate send also fails the test.
    for line in sys.stdin:
        record(json.loads(line))
