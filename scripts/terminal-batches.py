"""Run the Rust terminal test binary in bounded batches through Cargo's runner.

A hung test must fail the job without hiding other failures or unreviewed frames.
The ordinary Cargo environment and the complete libtest inventory are preserved.
"""
import contextlib
import os
import re
import signal
import subprocess
import sys
import tempfile

BATCH = 96
TIMEOUT = 120


def run(binary, names, flags):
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
    print(f"Passed batch of {len(names)} starting with {names[0]}: {totals[-1]}", flush=True)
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
    passed = True
    for start in range(0, len(names), BATCH):
        if not run(binary, names[start:start + BATCH], flags):
            passed = False
    return 0 if passed else 1


if __name__ == "__main__":
    sys.exit(main())
