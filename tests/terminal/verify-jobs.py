"""Run from the checkout under unshare --net --pid --fork --kill-child."""
import json
from pathlib import Path
import re
import signal
import subprocess
import sys
import tempfile
import time


def verify(home, binary):
    profile, work, runtime = home / ".elpis-next", home / "ws", home / "run"
    for folder in (profile, work, runtime):
        folder.mkdir(mode=0o700)
    catalog = json.loads(Path("codex-rs/models-manager/models.json").read_text())
    model = next(m for m in catalog["models"] if m["slug"] == "gpt-5.5")
    model.update(prefer_websockets=False, upgrade=None)
    (profile / "models.json").write_text(json.dumps({"models": [model]}))
    (profile / "config.toml").write_text(f"""
model = "gpt-5.5"
model_provider = "fixture"
model_catalog_json = "{profile}/models.json"
check_for_update_on_startup = false
approval_policy = "never"
sandbox_mode = "workspace-write"
[analytics]
enabled = false
[model_providers.fixture]
name = "Offline fixture"
base_url = "http://127.0.0.1:1/v1"
wire_api = "responses"
requires_openai_auth = false
[tui]
animations = false
[projects."{work}"]
trust_level = "trusted"
""")
    env = dict(PATH="/usr/bin:/bin", LANG="C.UTF-8", TERM="xterm-256color",
               HOME=str(home), ELPIS_HOME=str(profile), CODEX_HOME=str(profile),
               CODEX_AUTH_HOME=str(profile), XDG_RUNTIME_DIR=str(runtime),
               SHELL="/bin/bash", BROWSER="/bin/true", GIT_CONFIG_NOSYSTEM="1")

    def tm(*args, check=True):
        return subprocess.run(
            ["tmux", "-f", "/dev/null", "-S", str(home / "socket"), *args],
            env=env, cwd=work, text=True, stdout=subprocess.PIPE,
            check=check, timeout=4,
        ).stdout

    def wait(label, matches, timeout):
        until = time.monotonic() + timeout
        while time.monotonic() < until:
            pane = tm("capture-pane", "-p")
            if "Hooks need review" in pane:
                tm("send-keys", "Escape")
                time.sleep(0.4)
            elif matches(pane):
                return
            time.sleep(0.15)
        raise SystemExit(f"FAIL {label}\n{pane.rstrip()}")

    def submit(seconds):
        tm("send-keys", "-l", f"!sleep {seconds}")
        time.sleep(0.25)
        tm("send-keys", "Enter")

    def check(width, running, done, timeout):
        tm("resize-window", "-x", str(width), "-y", "50")
        time.sleep(0.4)
        label = f"{width} columns, running {running}, finished {done}"

        def matches(pane):
            live = re.findall(r"\bRunning sleep (\d+)\b", pane)
            finished = re.findall(r"\bYou ran sleep (\d+)\b", pane)
            return sorted(map(int, live)) == running and set(map(int, finished)) == set(done)

        wait(label, matches, timeout)
        print("PASS", label, flush=True)

    try:
        tm("new-session", "-d", "-s", "jobs", "-x", "160", "-y", "50",
           binary, "-C", str(work))
        wait("startup", lambda s: "›" in s and "gpt-5.5" in s.lower(), 20)
        submit(8)
        wait("first command", lambda s: "Running sleep 8" in s, 5)
        submit(17)
        check(160, [8, 17], [], 5)
        check(75, [8, 17], [], 3)
        check(75, [17], [8], 11)
        check(160, [17], [8], 4)
        check(160, [], [8, 17], 13)
        check(75, [], [8, 17], 4)
    finally:
        signal.alarm(0)
        tm("kill-server", check=False)


def timeout(*_):
    raise SystemExit("FAIL terminal jobs check exceeded 60 seconds")


if __name__ == "__main__":
    signal.signal(signal.SIGALRM, timeout)
    signal.alarm(60)
    with tempfile.TemporaryDirectory(prefix="elpis-jobs-", dir="/tmp") as root:
        verify(Path(root), sys.argv[1])
