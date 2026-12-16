"use strict";
import type { BrowserWindow } from "electron";
const fs: typeof import("node:fs") = require("node:fs");
const path: typeof import("node:path") = require("node:path");
const { threadId }: typeof import("./open-thread.cts") = require("./open-thread.cts");

type Host = Pick<BrowserWindow, "isDestroyed" | "isFocused" | "setAlwaysOnTop">;

// A single foreground owner across workspace windows. The engine reads the same selection
// when it starts a command. Do not publish titles, prompts, URLs or browser credentials.
function createZenFocusImpl(home?: string) {
  const file = home && path.join(home, "zen-focus.json");
  const selections = new Map<Host, string | null>();
  let owner: Host | undefined, current: string | null = null;
  function publish() {
    if (!file) return;
    const temp = file + "." + process.pid;
    try {
      if (!owner) {
        fs.rmSync(file, { force: true });
        return;
      }
      fs.writeFileSync(temp, JSON.stringify({ pid: process.pid, threadId: current }), { mode: 0o600, flag: "wx" });
      fs.renameSync(temp, file);
    } catch (error) {
      console.error("Could not update Zen focus for command launches", error);
      try { fs.rmSync(temp, { force: true }); } catch { /* Leave an inaccessible file alone. */ }
    }
  }
  function select(next?: Host) {
    const id = next ? selections.get(next) ?? null : null;
    if (owner === next && current === id) return;
    if (owner !== next) {
      if (owner && !owner.isDestroyed()) owner.setAlwaysOnTop(false);
      if (next) next.setAlwaysOnTop(true);
    }
    owner = next;
    current = id;
    publish();
  }
  function release(host: Host) {
    selections.delete(host);
    if (owner === host) select();
  }
  return {
    update(host: Host, enabled: unknown, id: unknown) {
      if (enabled === false) return release(host);
      if (enabled !== true || (id !== null && !threadId(id))) return;
      selections.set(host, threadId(id));
      if (owner === host || host.isFocused()) select(host);
    },
    focus(host: Host) {
      if (selections.has(host)) select(host);
    },
    release,
    allows: (id: string) => !owner || current === id,
  };
}
export declare const createZenFocus: typeof createZenFocusImpl;
module.exports = { createZenFocus: createZenFocusImpl };
