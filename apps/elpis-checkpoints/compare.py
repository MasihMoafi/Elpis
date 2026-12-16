"""Run under a dedicated Xvfb display in the Linux trial directory."""

import json
import os
from pathlib import Path
import selectors
import signal
import statistics
import subprocess
import time

COMMANDS = {
    "electron": ["node", "electron-trial.cts"],
    "native": ["target/debug/elpis-chat", "--fixture", "trial.json"],
}
TICKS = os.sysconf("SC_CLK_TCK")
IDLE_SECONDS = 5


def snapshot(root):
    # A process name can contain spaces and parentheses. Fields after it start at 3.
    children = {}
    counters = {}
    for stat in Path("/proc").glob("[0-9]*/stat"):
        try:
            fields = stat.read_text().rsplit(")", 1)[1].split()
        except (FileNotFoundError, ProcessLookupError, PermissionError):
            continue
        pid = int(stat.parent.name)
        children.setdefault(int(fields[1]), []).append(pid)
        counters[pid] = (int(fields[19]), int(fields[11]) + int(fields[12]))
    if root not in counters:
        raise RuntimeError("Trial process exited")
    tree = {root: counters[root]}
    pending = [root]
    while pending:
        for pid in children.get(pending.pop(), []):
            tree[pid] = counters[pid]
            pending.append(pid)
    return tree


def memory(pid):
    with open(f"/proc/{pid}/smaps_rollup") as rollup:
        for line in rollup:
            if line.startswith("Pss:"):
                return int(line.split()[1])
    raise RuntimeError(f"No proportional memory reading for {pid}")


def measure(pid, electron):
    before = snapshot(pid)
    start = time.monotonic()
    time.sleep(IDLE_SECONDS)
    after = snapshot(pid)
    elapsed = time.monotonic() - start
    pss = {child: memory(child) for child in after}
    stable = {child for child in after if child in before and before[child][0] == after[child][0]}

    def totals(group):
        ticks = sum(after[p][1] - before[p][1] for p in stable if p in group)
        return {
            "processes_at_end": len(group),
            "pss_mib": round(sum(pss[p] for p in group) / 1024, 1),
            "idle_cpu_percent_of_one_core": round(100 * ticks / TICKS / elapsed, 1),
        }

    result = {"tree": totals(after), "idle_seconds": round(elapsed, 2),
              "processes_started_or_exited_between_samples": len(before) + len(after) - 2 * len(stable)}
    if electron:
        result["excluding_node_launcher"] = totals(after.keys() - {pid})
    return result


def ready(proc, start):
    output = b""
    with selectors.DefaultSelector() as selector:
        selector.register(proc.stdout, selectors.EVENT_READ)
        while selector.select(max(0, start + 45 - time.monotonic())):
            chunk = os.read(proc.stdout.fileno(), 4096)
            if not chunk:
                break
            output += chunk
            if b"READY" in output.split(b"\n")[:-1]:
                return round((time.monotonic() - start) * 1000)
    raise RuntimeError(f"No READY line from {proc.args}: {output[-1000:]!r}")


def xdo(*args):
    return subprocess.check_output(["xdotool", *args], timeout=6, text=True).strip()


def focus(pid):
    for child in snapshot(pid):
        try:
            windows = xdo("search", "--onlyvisible", "--pid", str(child))
        except subprocess.CalledProcessError:
            continue
        if windows:
            window = windows.splitlines()[0]
            xdo("windowfocus", "--sync", window)
            return window
    raise RuntimeError("No visible trial window")


def sample(app, number):
    start = time.monotonic()
    with subprocess.Popen(COMMANDS[app], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          start_new_session=True) as proc:
        try:
            startup = ready(proc, start)
            window = focus(proc.pid)
            time.sleep(2)
            result = measure(proc.pid, app == "electron")
            # A different value on every launch prevents a stale clipboard from passing.
            phrase = f"review {app} draft {number}"
            xdo("key", "ctrl+a")
            xdo("type", "--delay", "45", phrase)
            time.sleep(0.5)
            if number == 1:
                subprocess.run(["import", "-window", window, f"{app}.png"], check=True, timeout=8)
            xdo("key", "--delay", "100", "ctrl+a", "ctrl+c")
            time.sleep(0.3)
            copied = subprocess.check_output(["xclip", "-selection", "clipboard", "-out"],
                                             text=True, timeout=5)
            if copied != phrase:
                raise RuntimeError(f"{app} composer returned {copied!r}, expected {phrase!r}")
            return {"app": app, "round": number, "startup_to_ready_ms": startup,
                    "typed_text_verified": True, **result}
        finally:
            proc.stdin.close()
            if app == "native":
                proc.terminate()
            try:
                proc.wait(timeout=8)
            except subprocess.TimeoutExpired:
                os.killpg(proc.pid, signal.SIGKILL)
                proc.wait()


def main():
    report = {
        "fixture": "trial.json",
        "limitations": [
            "Synthetic chats on Linux Xvfb. No live agents, network workload or laptop GPU measurements.",
            "Startup includes launchers and fixture setup until each app signals READY. It is not a display latency measurement.",
            "Electron uses a Node and Playwright harness. Native uses a debug build. File caches are not cleared.",
            "PSS is proportional resident memory at idle end. CPU counts only processes present at both endpoints.",
            "Typing checks clipboard content after idle measurement. It does not measure input latency.",
        ],
        "samples": [],
        "medians": {},
    }
    for number in range(1, 4):
        for app in (COMMANDS if number % 2 else reversed(COMMANDS)):
            row = sample(app, number)
            print(json.dumps(row), flush=True)
            report["samples"].append(row)
    for app in COMMANDS:
        rows = [r for r in report["samples"] if r["app"] == app]
        summary = {"startup_to_ready_ms": statistics.median(r["startup_to_ready_ms"] for r in rows)}
        for scope in ("tree", "excluding_node_launcher"):
            if scope in rows[0]:
                summary[scope] = {key: statistics.median(r[scope][key] for r in rows)
                                  for key in ("pss_mib", "idle_cpu_percent_of_one_core")}
        report["medians"][app] = summary
    Path("comparison.json").write_text(json.dumps(report, indent=2) + "\n")


if __name__ == "__main__":
    main()
