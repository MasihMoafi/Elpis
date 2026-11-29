#!/usr/bin/env python3
"""Memory of the running Elpis desktop app, by component, in proportional set size (PSS).

  mem-meter.py            one sample, a table
  mem-meter.py --json     one sample, JSON
  mem-meter.py --watch S  sample every 2 s for S seconds, report the peak per component
  mem-meter.py --list     one sample, every counted process with its kind, largest first

Roots: the Electron main process of elpis-desktop and tools/elpis-claude/acp-bridge.mts.
Every descendant counts, plus the engine app-server bound to the elpis-bridge socket even
when it has been reparented. Components, by command line:
  app       Electron (window, renderer, GPU, utility processes)
  bridge    acp-bridge.mts
  adapters  context-agent.mts, agy-acp.mts and other node adapters
  engine    codex/elpis app-server
  workers   claude or agy processes run for threads and workflow nodes
  browser   headless Chromium
  mcp       MCP servers started for threads and workers (one full set per loaded thread today)
  other     anything else under the roots
Stdlib only; run with `python3 -I`.
"""
import json
import os
import re
import sys
import time

ROOT = re.compile(r'elpis-desktop/versions/.*/runtime/electron/electron (?!.*--type=)|tools/elpis-claude/acp-bridge\.mts')
KINDS = [
    ('browser', re.compile(r'chrome-headless-shell|chromium|elpis-browser-agent')),
    ('engine', re.compile(r'(codex|elpis) app-server')),
    ('bridge', re.compile(r'acp-bridge\.mjs')),
    ('workers', re.compile(r'claude-code/bin/claude\.exe|(^|/)claude |/agy |/codex ')),
    ('adapters', re.compile(r'tools/elpis-claude/.*\.mts')),
    ('app', re.compile(r'elpis-desktop/versions/.*/runtime/electron/electron')),
    ('mcp', re.compile(r'(^|[ /])mcp([ @/-]|$)|npm exec|_mcp_server|mcp-server|mcp-for-|modelcontextprotocol')),
]
ENGINE_SOCKET = re.compile(r'app-server --listen unix:///run/user/\d+/elpis-bridge')


def procs():
    table = {}
    for pid in filter(str.isdigit, os.listdir('/proc')):
        try:
            with open(f'/proc/{pid}/cmdline', 'rb') as f:
                cmd = f.read().replace(b'\0', b' ').decode(errors='ignore').strip()
            with open(f'/proc/{pid}/status') as f:
                ppid = int(re.search(r'PPid:\s+(\d+)', f.read()).group(1))
        except OSError:
            continue
        if cmd:
            table[int(pid)] = (ppid, cmd)
    return table


def pss(pid):
    try:
        with open(f'/proc/{pid}/smaps_rollup') as f:
            return int(re.search(r'Pss:\s+(\d+)', f.read()).group(1))
    except (OSError, AttributeError):
        return 0


def sample():
    table = procs()
    roots = {pid for pid, (_, cmd) in table.items() if ROOT.search(cmd)}
    members = set(roots) | {pid for pid, (_, cmd) in table.items() if ENGINE_SOCKET.search(cmd)}
    changed = True
    while changed:
        changed = False
        for pid, (ppid, _) in table.items():
            if ppid in members and pid not in members:
                members.add(pid)
                changed = True
    out = {k: {'kb': 0, 'procs': 0} for k, _ in KINDS}
    out['other'] = {'kb': 0, 'procs': 0}
    for pid in members:
        cmd = table[pid][1]
        kind = next((k for k, rx in KINDS if rx.search(cmd)), 'other')
        out[kind]['kb'] += pss(pid)
        out[kind]['procs'] += 1
    out['total'] = {'kb': sum(v['kb'] for v in out.values()), 'procs': sum(v['procs'] for v in out.values())}
    if '--list' in sys.argv:
        rows = sorted(((pss(pid), next((k for k, rx in KINDS if rx.search(table[pid][1])), 'other'), pid, table[pid][1]) for pid in members), reverse=True)
        for kb, kind, pid, cmd in rows:
            print(f"{kb / 1024:7.0f} MB {kind:8} {pid:>8} {cmd[:110]}")
    return out


def show(s):
    for k, v in s.items():
        print(f"{v['kb'] / 1024:8.0f} MB {v['procs']:4d} procs  {k}")


if __name__ == '__main__':
    if '--watch' in sys.argv:
        until = time.time() + float(sys.argv[sys.argv.index('--watch') + 1])
        peak = sample()
        while time.time() < until:
            time.sleep(2)
            s = sample()
            for k in peak:
                if s[k]['kb'] > peak[k]['kb']:
                    peak[k] = s[k]
        print('peak per component over the watch:')
        show(peak)
    else:
        s = sample()
        print(json.dumps(s)) if '--json' in sys.argv else show(s)
