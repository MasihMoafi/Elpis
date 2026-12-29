"""Loopback Responses fixture for engine-window.sh. Never issue tool calls."""

import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from time import monotonic, sleep

markers = Path("draft-markers")
draft_markers = markers.read_text().splitlines() if markers.exists() else []


def wait_for(signal):
    deadline = monotonic() + 45
    while not Path(signal).exists():
        if monotonic() >= deadline:
            raise TimeoutError(f"Window did not release {signal}")
        sleep(0.05)


class Provider(BaseHTTPRequestHandler):
    def parse_request(self):
        if not super().parse_request():
            return False
        if self.headers.get("Authorization") or self.headers.get("X-Api-Key"):
            Path("unexpected-auth").touch()
            self.send_error(403)
            return False
        return True

    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(b'{"models":[],"data":[]}')

    def event(self, name, **fields):
        data = json.dumps({"type": name, **fields})
        self.wfile.write(f"event: {name}\ndata: {data}\n\n".encode())
        self.wfile.flush()

    def do_POST(self):
        if self.path != "/v1/responses":
            return self.send_error(404)
        try:
            workspace = json.loads(Path("profile/workspace.json").read_text())
            chat = workspace["chats"][workspace["selected"]]
        except (OSError, ValueError, KeyError, IndexError, TypeError):
            chat = None
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        # Inspect the entire payload, including background title requests.
        if draft_markers:
            payload = json.dumps(body, ensure_ascii=False)
            if any(marker in payload for marker in draft_markers):
                Path("draft-leaked").touch()
                return self.send_error(400, "Unsent draft reached the provider")
        required = body.get("text", {}).get("format", {}).get("schema", {}).get("required", [])
        if "title" in required:
            return self.reply("title", '{"title":"Garden"}')
        users = [i for i in body["input"] if i.get("role") == "user"]
        text = "".join(p.get("text", "") for p in users[-1]["content"])
        with open("requests", "a") as log:
            print(json.dumps(text), file=log)
        if not isinstance(chat, dict):
            return self.send_error(400, "Request arrived before the first chat was saved")
        thread = chat.get("thread")
        if not isinstance(thread, str) or not thread.strip():
            return self.send_error(400, "Request arrived before the thread ID was saved")
        if chat.get("pending") != text:
            return self.send_error(400, "Saved pending text does not match the request")
        if text == "plant a garden":
            self.reply("first", "Summer flowers", " are blooming")
        elif text in ("garden 2", "garden 3", "garden 4", "garden 5"):
            self.reply("plot" + text[-1], "Flowers in " + text)
        elif text == "another season":
            self.reply("second", "Winter snow", hold=True)
        else:
            self.send_error(400, "Unexpected input")

    def reply(self, name, first, last="", hold=False):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        response = {"id": f"resp_{name}"}
        item = {"type": "message", "role": "assistant", "id": f"msg_{name}", "content": []}
        self.event("response.created", response=response)
        self.event("response.output_item.added", output_index=0, item=item)
        position = dict(item_id=item["id"], output_index=0, content_index=0)
        self.event("response.output_text.delta", delta=first, **position)
        if hold:
            # Escape must actually close the live request before the app exits.
            self.connection.settimeout(45)
            try:
                if self.connection.recv(1):
                    return
            except ConnectionResetError:
                pass
            Path("cancelled").touch()
            return
        if last:
            wait_for("next-delta" if draft_markers else "finish")
            self.event("response.output_text.delta", delta=last, **position)
            if draft_markers:
                wait_for("finish")
        item["content"] = [{"type": "output_text", "text": first + last, "annotations": []}]
        self.event("response.output_item.done", output_index=0, item=item)
        usage = {"input_tokens": 10, "output_tokens": 4, "total_tokens": 14}
        self.event("response.completed", response=dict(response, status="completed", output=[item], usage=usage))


with ThreadingHTTPServer(("127.0.0.1", 0), Provider) as server:
    Path("profile/engine/config.toml").write_text(f"""
model = "gpt-5.5"
model_provider = "fixture"
approval_policy = "never"
default_permissions = ":read-only"

# This loopback provider has no marketplace. A signed-out engine otherwise
# starts an unrelated remote Git fetch during the short shutdown test.
[features]
plugins = false

[model_providers.fixture]
name = "Fixture"
base_url = "http://127.0.0.1:{server.server_port}/v1"
wire_api = "responses"
requires_openai_auth = false
""")
    Path("ready").touch()
    server.serve_forever()
