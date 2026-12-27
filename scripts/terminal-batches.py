"""Run the Rust terminal test binary in bounded batches through Cargo's runner.

A hung test must fail the job without hiding other failures or unreviewed frames.
The ordinary Cargo environment and the complete libtest inventory are preserved.
"""
import concurrent.futures
import contextlib
import os
import re
import signal
import subprocess
import sys
import tempfile
import time

BATCH = 96
TIMEOUT = 120


def run(binary, names, flags):
    start = time.monotonic()
    with tempfile.TemporaryFile() as output, contextlib.ExitStack() as cleanup:
        # Startup drains queued input before the first interactive modal. A pipe
        # on a headless worker cannot exercise crossterm's terminal reader.
        stdin = None
        if any("::agents_overview_startup_" in name for name in names):
            master, stdin = os.openpty()
            cleanup.callback(os.close, master)
            cleanup.callback(os.close, stdin)
        child = subprocess.Popen(
            [binary, *names, "--exact", *flags],
            stdin=stdin, stdout=output, stderr=subprocess.STDOUT, start_new_session=True,
        )
        try:
            code = child.wait(timeout=TIMEOUT if len(names) > 1 else 45)
        except subprocess.TimeoutExpired:
            os.killpg(child.pid, signal.SIGKILL)
            child.wait()
            print(f"::error::Timeout running {names[0]} through {names[-1]}", flush=True)
            if len(names) > 1:
                output.seek(0)
                partial = output.read().decode("utf8", errors="replace")
                print(partial[-1400:], flush=True)
                # Isolate the last started test when the serial runner printed its name.
                started = re.findall(r"^test (\S+) \.\.\. ", partial, re.MULTILINE)
                if started and started[-1] in names:
                    at = names.index(started[-1])
                    for group in (names[:at], names[at:at + 1], names[at + 1:]):
                        if group:
                            run(binary, group, flags)
                else:
                    mid = len(names) // 2
                    run(binary, names[:mid], flags)
                    run(binary, names[mid:], flags)
            return False
        output.seek(0)
        text = output.read().decode("utf8", errors="replace")
    # Some checks spawn their own libtest processes. Only the outer summary
    # accounts for the complete batch, and it always follows its children.
    totals = re.findall(r"^test result: ok\. (\d+) passed; (\d+) failed; (\d+) ignored;", text, re.MULTILINE)
    if code or not totals or sum(map(int, totals[-1])) != len(names):
        print(text, flush=True)
        print(f"::error::Failed or incomplete batch starting with {names[0]} (exit {code})")
        return False
    elapsed = time.monotonic() - start
    print(f"Passed batch of {len(names)} starting with {names[0]}: {totals[-1]} in {elapsed:.2f}s", flush=True)
    return True


def main():
    binary, *filters = sys.argv[1:]
    os.environ.pop("CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_RUNNER", None)
    flags = []
    if "--nocapture" in filters:
        filters.remove("--nocapture")
        flags.append("--nocapture")
    listing = subprocess.check_output([binary, *filters, "--list", "--format", "terse"], text=True)
    names = [s.removesuffix(": test") for s in listing.splitlines() if s.endswith(": test")]
    if not names or len(set(names)) != len(names):
        raise SystemExit("Empty or duplicate terminal test inventory")
    print(f"Selected {len(names)} terminal checks", flush=True)
    # Isolate tests with process-wide settings. Keep a module on one worker so
    # two instances never update that module's pending inline snapshots at once.
    workers = min(2, max(1, int(os.environ.get("ELPIS_TEST_PROCESSES", "1"))))
    lanes = [names]
    if workers > 1:
        groups = {}
        for name in names:
            groups.setdefault(name.rpartition("::")[0], []).append(name)
        lanes = [[] for _ in range(workers)]
        for group in groups.values():
            min(lanes, key=len).extend(group)

    def verify(lane):
        passed = True
        for offset in range(0, len(lane), BATCH):
            if not run(binary, lane[offset:offset + BATCH], flags):
                passed = False
        return passed

    start = time.monotonic()
    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
        results = list(pool.map(verify, lanes))
    print(f"Ran {len(names)} checks across {workers} process lanes in {time.monotonic() - start:.1f}s")
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
