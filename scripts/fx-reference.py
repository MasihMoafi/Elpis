"""Run the Elpis command workload through the version-matched FX terminal fixture."""
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import agent_capacity as fx


def footprint(pid):
    # Count the whole live FX tree. The terminal and provider fixture are external drivers.
    todo, seen, pss, rss = [pid], set(), 0, 0
    while todo:
        current = todo.pop()
        assert current not in seen
        seen.add(current)
        sample = fx.sample(current)
        pss += sample["pss_kib"]
        rss += sample["rss_kib"]
        for file in Path(f"/proc/{current}/task").glob("*/children"):
            todo.extend(map(int, file.read_text().split()))
    return dict(pss=pss / 1024, rss=rss / 1024, processes=len(seen))


class Commands(fx.Gateway):
    def __init__(self):
        self.sent = set()
        self.done = set()
        self.error = None
        super().__init__(0)

    def answer(self, body):
        prompt = body.get("prompt", [])
        users = [i for i, item in enumerate(prompt) if item.get("role") == "user"]
        if not users:
            return fx.text_reply("ok")
        task = fx.text_of(prompt[users[-1]])
        if not task.startswith("sample-"):
            return fx.text_reply("ok")
        n = int(task.split("-")[1])
        assert n in range(5)
        calls = [item for item in prompt[users[-1]+1:] if item.get("role") == "tool"]
        if not calls and n not in self.sent:
            self.sent.add(n)
            command = f"seq 1 10000; printf 'complete-{n}\\n'"
            return fx.sse([dict(type="tool-call", toolCallId=f"test_{n}", toolName="shell",
                                input={"request": dict(action="run", command=command, profile="clean", yield_time_ms=30000)})])
        text = json.dumps(calls, ensure_ascii=False)
        if len(calls) != 1 or str(10000) not in text or f"complete-{n}" not in text:
            self.error = f"Invalid shell result {n}: {text[:250]} ... {text[-250:]}"
        else:
            self.done.add(n)
        return fx.text_reply(f"verified-{n}")


def run(root):
    gateway = Commands()
    home, cwd, trace = root / "home", root / "project", root / "trace"
    (home / ".fx").mkdir(parents=True)
    cwd.mkdir()
    (home / ".fx/settings.json").write_text(json.dumps(dict(provider="gateway", model=fx.MODEL, session_titles=False)))
    env = dict(PATH=os.environ["PATH"], HOME=str(home), TERM="xterm-256color", AI_GATEWAY_API_KEY="fixture",
               FX_MODEL=fx.MODEL, FX_GATEWAY_BASE_URL=gateway.base, FX_TEST_GATEWAY_CHAT_URL=gateway.base + "/chat",
               FX_TEST_GATEWAY_MODELS_URL=gateway.base + "/coding-agent/v1/models", FX_PERMISSION_MODE="full-access",
               FX_AUTO_UPGRADE="0", FX_SOUND="0", FX_TRACE_LOG=str(trace), FX_TRACE_SCOPES="host")
    terminal = fx.Terminal(str(Path("fx").resolve()), env, cwd)
    def record(phase):
        print("FX shell", phase, json.dumps(footprint(terminal.process.pid)), flush=True)
    try:
        terminal.until("first frame", lambda: b"/help" in terminal.seen, 15)
        terminal.pump(2)
        record("idle")
        for n in range(5):
            if n:
                before = fx.trace_count(trace, "instance_launched")
                terminal.send("/launch\r")
                terminal.until("switch to a new chat", lambda: fx.trace_count(trace, "instance_launched") > before, 10)
                terminal.pump(0.5)
            terminal.send(f"sample-{n}\r")
            terminal.until("verified command", lambda: gateway.error or (n in gateway.done and f"verified-{n}".encode() in terminal.seen), 20)
            assert not gateway.error, gateway.error
            if n in (0, 4):
                record("one" if n == 0 else "five")
        assert len(gateway.done) == len(gateway.sent) == 5 and not fx.trace_count(trace, "instance_closed")
        terminal.pump(3)
        record("settled")
        assert terminal.quit() == 0
        print("FX verified", len(gateway.done))
    finally:
        terminal.close()
        gateway.close()


for _ in range(5):
    with TemporaryDirectory() as tmp:
        run(Path(tmp))
