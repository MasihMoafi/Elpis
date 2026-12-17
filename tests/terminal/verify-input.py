"""Remote Linux runner only. Run from repository root with the binary as argv[1]."""
import contextlib
import http.server
import json
import os
from pathlib import Path
import re
import select
import shlex
import signal
import socket
import socketserver
import subprocess
import sys
import tempfile
import threading
import time

now = time.monotonic
loopback = "127.0.0.1"
prompt = "Quick brown fox"
reply = "Fixture answered"
title = "Saved fixture"
requests = []


class Fixture(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        naming = "title" in body.get("text", {}).get("format", {}).get("schema", {}).get("required", [])
        if not naming:
            requests.append(body.get("input", []))
        text = json.dumps({"title": title}) if naming else reply
        item = dict(type="message", role="assistant", id="msg_fixture",
                    content=[dict(type="output_text", text=text)])
        events = [
            dict(type="response.created", response=dict(id="resp_fixture")),
            dict(type="response.output_item.added", output_index=0, item={**item, "content": []}),
            dict(type="response.output_text.delta", item_id=item["id"], output_index=0,
                 content_index=0, delta=text),
            dict(type="response.output_item.done", output_index=0, item=item),
            dict(type="response.completed", response=dict(id="resp_fixture",
                 usage=dict(input_tokens=500, output_tokens=20, total_tokens=520))),
        ]
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        for event in events:
            self.wfile.write(f"event: {event['type']}\ndata: {json.dumps(event)}\n\n".encode())


class Relay(socketserver.BaseRequestHandler):
    """Hold only incoming bytes, including the upgrade on a new connection."""
    def handle(self):
        with socket.create_connection(self.server.upstream) as upstream:
            self.server.client = self.request
            try:
                while True:
                    for src in select.select([self.request, upstream], [], [])[0]:
                        data = src.recv(65536)
                        if not data:
                            return
                        if src is upstream:
                            if not self.server.flow.is_set():
                                self.server.blocked.set()
                                self.server.flow.wait()
                            self.request.sendall(data)
                        else:
                            upstream.sendall(data)
            except OSError:
                return


@contextlib.contextmanager
def serve(handler):
    with socketserver.ThreadingTCPServer((loopback, 0), handler) as server:
        server.daemon_threads = True
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield server
        finally:
            server.shutdown()
            thread.join()


def wait(label, read, timeout=20):
    end = now() + timeout
    while now() < end:
        value = read()
        if value:
            return value
        time.sleep(.008)
    raise RuntimeError("timeout waiting for " + label)


def run(root, fixture, relay):
    home, cwd, runtime = root / ".elpis-next", root / "ws", root / "runtime"
    for folder in (home, cwd, runtime):
        folder.mkdir(mode=0o700)
    env = dict(PATH=os.environ["PATH"], HOME=str(root), ELPIS_HOME=str(home),
               CODEX_HOME=str(home), CODEX_AUTH_HOME=str(home), XDG_RUNTIME_DIR=str(runtime),
               TERM="xterm-256color", LANG="C.UTF-8", BROWSER="/bin/true",
               GIT_CONFIG_NOSYSTEM="1", ELPIS_SHARED_BRIDGE="", ELPIS_BRIDGE_SOCKET="")
    models = json.loads(Path("codex-rs/models-manager/models.json").read_text())["models"]
    model = next(m for m in models if m["slug"] == "gpt-5.5")
    model.update(prefer_websockets=False, upgrade=None, multi_agent_version="v2")
    (home / "models.json").write_text(json.dumps({"models": [model]}))
    (home / "config.toml").write_text(f'''model = "gpt-5.5"
model_provider = "fixture"
model_catalog_json = "{home}/models.json"
approval_policy = "never"
sandbox_mode = "workspace-write"
check_for_update_on_startup = false
[analytics]
enabled = false
[features]
code_mode = false
automatic_context_pruning = false
worktrees = false
[model_providers.fixture]
name = "Fixture"
base_url = "http://127.0.0.1:{fixture.server_address[1]}/v1"
wire_api = "responses"
requires_openai_auth = false
[tui]
animations = false
[projects."{cwd}"]
trust_level = "trusted"
''')
    binary = str(Path(sys.argv[1]).resolve(strict=True))
    log = root / "server.log"
    with log.open("wb") as out:
        server = subprocess.Popen([binary, "app-server", "--listen", "ws://127.0.0.1:0"],
                                  cwd=cwd, env=env, stdin=subprocess.DEVNULL, stdout=out,
                                  stderr=out, start_new_session=True)

    def tm(*args, check=True):
        return subprocess.run(["tmux", "-S", str(root / "sock"), "-f", "/dev/null", *args],
                              env=env, cwd=cwd, text=True, capture_output=True,
                              check=check, timeout=4).stdout

    def screen():
        return tm("capture-pane", "-p", "-t", "test")

    def shown(label, predicate):
        try:
            wait(label, lambda: predicate(screen()))
        except RuntimeError:
            print(label, "visible rows", [s.strip()[:160] for s in screen().splitlines() if s.strip()][-12:])
            raise

    def keys(*args):
        tm("send-keys", "-t", "test", *args)

    def draft(s, value):
        rows = [line for line in s.splitlines() if line.startswith("› ")]
        return bool(rows) and rows[-1][2:].split("│")[0].strip() == value

    def hold():
        relay.blocked.clear()
        relay.flow.clear()

    late = []

    def measure(case, action, expected, *strokes):
        start = now()
        keys(*strokes)
        try:
            wait(case, lambda: draft(screen(), expected), timeout=1.5)
        except RuntimeError:
            if not relay.blocked.is_set():
                raise RuntimeError(case + " no app-server response held")
            print(f"{case} no_visible_edit_after_ms={(now()-start)*1000:.1f} while blocked", flush=True)
            print(case, "blocked rows", [s.strip()[:160] for s in screen().splitlines() if s.strip()][-12:], flush=True)
            late.append(case)
            relay.flow.set()
            shown(case + " retained after release", lambda s: draft(s, expected))
            return
        visible = now()
        if not relay.blocked.wait(5):
            raise RuntimeError(case + " no app-server response held")
        time.sleep(.35)
        if not draft(screen(), expected):
            raise RuntimeError(case + " edit disappeared before release")
        print(f"{case} action_to_visible_ms={(visible-action)*1000:.1f} "
              f"key_to_visible_ms={(visible-start)*1000:.1f} "
              f"visible_before_release_ms={(now()-visible)*1000:.1f}", flush=True)
        relay.flow.set()

    try:
        match = wait("private app-server", lambda: re.search(rb"ws://127\.0\.0\.1:(\d+)", log.read_bytes()))
        relay.upstream = (loopback, int(match[1]))
        relay.flow, relay.blocked = threading.Event(), threading.Event()
        args = [binary, "--remote", f"ws://127.0.0.1:{relay.server_address[1]}", "-C", str(cwd)]
        hold()
        launched = now()
        tm("new-session", "-d", "-s", "test", "-x", "160", "-y", "46", "exec " + shlex.join(args))
        shown("provisional composer", lambda s: any(x.startswith("› ") for x in s.splitlines()))
        print(f"BOOT_NEW launch_to_composer_ms={(now()-launched)*1000:.1f}", flush=True)
        measure("BOOT_NEW", launched, "Q", "Q")
        shown("live composer", lambda s: "gpt-5.5" in s.lower() and draft(s, "Q"))
        keys("-l", prompt[1:])
        shown("complete prompt", lambda s: draft(s, prompt))
        time.sleep(.2)
        keys("Enter")
        shown("completed reply", lambda s: reply in s and "esc to interrupt" not in s.lower())
        if len(requests) != 1 or prompt not in json.dumps(requests[0]):
            raise RuntimeError("fixture did not receive complete prompt once")
        launched = now()
        tm("respawn-pane", "-k", "-t", "test", "exec " + shlex.join([*args, "resume"]))
        shown("saved chat picker", lambda s: "Resume" in s and (title in s or prompt in s))
        print(f"BOOT_PICKER launch_to_picker_ms={(now()-launched)*1000:.1f}", flush=True)
        hold()
        selected = now()
        keys("Enter")
        shown("selected composer", lambda s: "Resuming session" in s and any(x.startswith("› ") for x in s.splitlines()))
        measure("BOOT_SELECTION", selected, "Z", "Z")
        shown("restored history and retained edit", lambda s: reply in s and draft(s, "Z"))
        print(f"BOOT_SELECTION selection_to_history_including_hold_ms={(now()-selected)*1000:.1f}", flush=True)
        keys("BSpace")
        shown("cleared composer", lambda s: not draft(s, "Z"))
        keys("Escape")
        time.sleep(.18)
        keys("Escape")
        shown("rewind preview", lambda s: "rewind" in s.lower() and prompt in s)
        rewind = now()
        keys("Enter")
        shown("restored prompt", lambda s: "Conversation reverted" in s and draft(s, prompt))
        print(f"REWIND confirm_to_draft_ms={(now()-rewind)*1000:.1f}", flush=True)
        hold()
        disconnected = now()
        relay.client.shutdown(socket.SHUT_RDWR)
        shown("reconnecting", lambda s: "Reconnecting to server" in s and draft(s, prompt))
        if not relay.blocked.wait(5):
            raise RuntimeError("no reconnect handshake held")
        measure("REWIND_RECONNECT", disconnected, prompt + "K", "K")
        shown("retained edit after reconnect", lambda s: "Reconnecting to server" not in s and draft(s, prompt + "K"))
        if len(requests) != 1:
            raise RuntimeError("unexpected extra submission")
        if late:
            raise RuntimeError("edit visible only after release for " + ", ".join(late))
        print("PASS one submission, resumed history, edited rewind retained after reconnect")
    finally:
        if hasattr(relay, "flow"):
            relay.flow.set()
        with contextlib.suppress(Exception):
            tm("kill-server", check=False)
        with contextlib.suppress(ProcessLookupError):
            os.killpg(server.pid, signal.SIGTERM)
        try:
            server.wait(timeout=4)
        except subprocess.TimeoutExpired:
            os.killpg(server.pid, signal.SIGKILL)
            server.wait()


if __name__ == "__main__":
    try:
        with tempfile.TemporaryDirectory(prefix="input-") as tmp, serve(Fixture) as fixture, serve(Relay) as relay:
            run(Path(tmp), fixture, relay)
    except Exception as error:
        print("FAIL", str(error) if type(error) is RuntimeError else type(error).__name__, flush=True)
        sys.exit(1)
