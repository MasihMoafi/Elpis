"""Check timing and visible vertical travel in the encoded Map recording."""

import json
import re
import subprocess
import sys
from fractions import Fraction
from pathlib import Path

import numpy as np


def require(condition, reason):
    if not condition:
        raise SystemExit(f"Map motion failed: {reason}")


def decode(ffmpeg, video, plan):
    # Inspect the original frames before shrinking only the horizontal axis.
    proc = subprocess.run([
        ffmpeg, "-nostdin", "-hide_banner", "-nostats", "-i", video, "-map", "0:v:0",
        "-vf", "showinfo=checksum=0,scale=192:ih:flags=area,format=gray",
        "-fps_mode", "passthrough", "-f", "rawvideo", "pipe:1",
    ], capture_output=True)
    require(proc.returncode == 0, f"decoder exited {proc.returncode}")
    log = proc.stderr.decode(errors="replace")
    timing = re.search(r"config in time_base:\s*(\d+/\d+), frame_rate:\s*(\d+/\d+)", log)
    require(timing, "missing source timestamps")
    tick, fps = map(Fraction, timing.groups())
    require(fps == plan["fps"] == 60, f"unexpected frame rate {fps}")
    rows = re.findall(r"\bn:\s*\d+\s+pts:\s*(-?\d+).*?\bs:(\d+)x(\d+)", log)
    require(len(rows) == len(plan["frames"]), f"decoded {len(rows)} frames, expected {len(plan['frames'])}")
    for i, (pts, w, h) in enumerate(rows):
        require((int(w), int(h)) == (plan["width"], plan["height"]), f"frame {i}: {w}x{h}")
        require(abs(int(pts) * tick * fps - i) < 0.1, f"timestamp gap or drift at frame {i}")
    pixels = np.frombuffer(proc.stdout, dtype=np.uint8)
    require(pixels.size == len(rows) * plan["height"] * 192, "incomplete decoded video")
    return pixels.reshape(len(rows), plan["height"], 192)


def match(before, after, expected, index):
    # Compare the same interior rows for all shifts. Positive means content moved up.
    shifts = range(-3, int(np.ceil(expected)) + 5)
    pad = shifts[-1]
    current = after[pad:-pad]
    scores = [np.square(current - before[pad + d:len(before) - pad + d]).sum() for d in shifts]
    shift = shifts[np.argmin(scores)]
    energy = np.square(current).sum() + np.square(before[pad + shift:len(before) - pad + shift]).sum()
    require(energy > 0 and min(scores) < 0.65 * energy, f"unreliable alignment at frame {index}")
    require(shift >= 0 and abs(shift - expected) <= 1.25,
            f"frame {index}: measured {shift}px, expected {expected:.2f}px")
    return shift


def check(ffmpeg, video, timeline):
    plan = json.loads(Path(timeline).read_text())
    y = np.array([f["y"] for f in plan["frames"]], dtype=float)
    top, bottom = plan["top"], plan["bottom"]
    require(0 <= top < bottom <= plan["height"] and bottom - top >= 120, "bad viewport")
    require(len(y) > 1 and np.all(np.diff(y) >= 0) and y[-1] > y[0], "bad pan timeline")
    frames = decode(ffmpeg, video, plan)
    steps, errors = [], []
    anchor = 0
    for i, frame in enumerate(frames):
        # Horizontal card edges and text carry motion even against a large blank canvas.
        view = frame[top:bottom, 30:].astype(np.float32)
        edges = view[2:] - view[:-2]
        if i == 0:
            reference = previous = edges
            continue
        delta = y[i] - y[i - 1]
        step = match(previous, edges, delta, i)
        require(step or delta < 1, f"freeze at frame {i} during {delta:.2f}px step")
        steps.append(step)
        previous = edges
        # Check slow easing independently; individual subpixel steps may round to zero.
        travel = y[i] - y[anchor]
        if travel >= 12 or i - anchor >= 30 or i == len(y) - 1:
            errors.append(abs(match(reference, edges, travel, i) - travel))
            reference, anchor = edges, i
    print(f"Map motion: {plan['width']}x{plan['height']} at 60 fps, {len(frames)} frames, "
          f"peak {max(steps)}px/frame, {steps.count(0)} stationary pairs, "
          f"max interval error {max(errors):.2f}px (limit 1.25px), no reversals or freezes >=1px")


if __name__ == "__main__":
    check(*sys.argv[1:])
