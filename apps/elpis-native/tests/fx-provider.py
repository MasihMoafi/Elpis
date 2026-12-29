"""Loopback Gateway for fx-window.sh. Only offer five fixed shell commands."""

import json
import re
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

REPLIES = ["Summer flowers", "Autumn leaves", "Winter snow", "Spring rain", "Morning sunshine"]


def text(value):
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        return "".join(map(text, value))
    if isinstance(value, dict):
        return "".join(text(value.get(k)) for k in ("text", "value", "content"))
    return ""


NOTES = {"question": "Do both examples pass?", "answer": "The second needs sample.csv."}
TURNS = {
    ("Review examples",): (["send-question"], "Question delivered"),
    ("Check files",): (["read-question", "send-answer"], "Answer delivered"),
    ("Review examples", "Read answer"): (["read-answer"], "Review finished"),
}


def check_result(step, part):
    # Only trust the current tool result, never the model's own call arguments.
    envelope = json.loads(text(part["output"]))
    result = envelope["result"]
    if envelope["server"] != "elpis" or result.get("isError") or part.get("isError"):
        raise ValueError(f"Failed peer call {step}")
    item, = result["content"]
    data = json.loads(item["text"])
    action, note = step.split("-")
    sender, recipient = ("chat-7", "chat-8") if note == "question" else ("chat-8", "chat-7")
    receipt = Path(f"receipt-{note}")
    if action == "send":
        if (data["status"] != "sent" or data["from"] != sender or data["to"] != recipient
                or not isinstance(data["sent"], int)):
            raise ValueError(f"Wrong sender or destination for {note}")
        with receipt.open("x") as f:
            json.dump(data["sent"], f)
    else:
        message, = data["messages"]
        if (not data["untrusted"] or data["more"] or message["from"] != sender
                or message["to"] != recipient or message["text"] != NOTES[note]
                or not message["read"] or message["sent"] != json.loads(receipt.read_text())):
            raise ValueError(f"Wrong inbox result for {note}")
    Path(f"verified-{step}").touch(exist_ok=False)


class Gateway(BaseHTTPRequestHandler):
    def reply(self, data, mime):
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        model = dict(id="openai/gpt-5", type="language", tags=["tool-use"], context_window=128000)
        self.reply(json.dumps({"object": "list", "data": [model]}).encode(), "application/json")

    def stream(self, event):
        reason = "tool-calls" if event["type"] == "tool-call" else "stop"
        finish = dict(type="finish", finishReason=dict(unified=reason, raw=reason),
                      usage={"inputTokens": {"total": 3}, "outputTokens": {"total": 5}})
        body = "".join(f"data: {json.dumps(e)}\n\n" for e in (event, finish))
        self.reply((body + "data: [DONE]\n\n").encode(), "text/event-stream")

    def paired(self, prompt, users):
        steps, reply = TURNS[users]
        last = max(i for i, m in enumerate(prompt) if m["role"] == "user")
        results = [p for m in prompt[last + 1:] if m["role"] == "tool"
                   for p in m["content"] if p["type"] == "tool-result"]
        if [p["toolCallId"] for p in results] != steps[:len(results)]:
            return self.send_error(400, "Unexpected peer tool order")
        if results:
            check_result(steps[len(results) - 1], results[-1])
        if len(results) == len(steps):
            return self.stream(dict(type="text-delta", id="summary", delta=reply))
        step = steps[len(results)]
        action, note = step.split("-")
        run = "mcp_elpis_send" if action == "send" else "mcp_elpis_inbox"
        args = {"message": NOTES[note]} if action == "send" else {}
        Path(f"requested-{step}").touch(exist_ok=False)
        self.stream(dict(type="tool-call", toolCallId=step, toolName="toolbox",
                         input={"run": run, "arguments": args}))

    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        if b"another season" in body:
            Path("draft-leaked").touch()
            return self.send_error(400, "Unsent draft")
        if b"Generate a short title" in body:
            return self.stream(dict(type="text-delta", id="title", delta="Garden"))
        request = json.loads(body)
        prompt = request["prompt"]
        users = [text(m) for m in prompt if m["role"] == "user"]
        peer_tools = {t["name"] for t in request.get("tools", []) if t["name"].startswith("mcp_elpis_")}
        if tuple(users) in TURNS:
            if peer_tools != {"mcp_elpis_send", "mcp_elpis_inbox"}:
                return self.send_error(400, "Missing or unexpected peer tools")
            return self.paired(prompt, tuple(users))
        if peer_tools:
            Path("unexpected-peer-tools").touch()
            return self.send_error(400, "Peer tools exposed outside the pair")
        tasks = [u for u in users if re.fullmatch(r"garden [0-4]", u)]
        if users and users[-1] == "continue season" and tasks == ["garden 4"]:
            if b"Morning sunshine" not in body:
                return self.send_error(400, "Wrong resumed conversation")
            Path("continued").touch(exist_ok=False)
            return self.stream(dict(type="text-delta", id="continued", delta="New growth"))
        if users and users[-1] == "hold season" and tasks == ["garden 4"]:
            Path("held").touch(exist_ok=False)
            self.connection.settimeout(25)
            try:
                self.connection.recv(1)
            except OSError:
                pass
            self.close_connection = True
            return
        if users == ["queued season"]:
            if not Path("held").exists():
                return self.send_error(400, "Unexpected dispatch order")
            Path("released").touch(exist_ok=False)
            return self.stream(dict(type="text-delta", id="queued", delta="Queue delivered"))
        if len(tasks) != 1:
            return self.send_error(400, "Missing or mixed chat prompts")
        n = int(tasks[0][-1])
        call = f"plot_{n}"
        results = [part for m in prompt if m["role"] == "tool" for part in m["content"]
                   if part.get("type") == "tool-result" and part.get("toolCallId") == call]
        if not results:
            Path(f"sent-{n}").touch(exist_ok=False)
            request = dict(action="run", command=f"seq 1 10000; printf 'complete-{n}\\n'",
                           yield_time_ms=30000)
            return self.stream(dict(type="tool-call", toolCallId=call, toolName="shell",
                                    input={"request": request}))

        result, = results
        shell = json.loads(text(result["output"]))
        # FX caps the inline model view at 16 KiB and retains the full output for replay.
        output = shell["output_delta"].replace("\r\n", "\n")
        if (shell.get("exit_code") != 0 or shell.get("output_incomplete")
                or not output.startswith("1\n2\n3\n")
                or not output.rstrip().endswith(f"9999\n10000\ncomplete-{n}")
                or (shell.get("output_truncated") and not shell.get("full_output_handle"))):
            return self.send_error(400, "Bad command result")
        Path(f"done-{n}").touch(exist_ok=False)
        self.stream(dict(type="text-delta", id="answer", delta=REPLIES[n]))


with ThreadingHTTPServer(("127.0.0.1", 0), Gateway) as server:
    Path("port").write_text(str(server.server_port))
    server.serve_forever()
