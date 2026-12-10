import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";

type Saved = { admission: string; call: string; source: number; retained: number };
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/** One proxy process; each live provider session gets its own audit and decision cache. */
export function createPruneProxy(engine: string, log: (msg: string) => void) {
  function start() {
    const child = spawn(engine, ["claude", "--serve", "--no-browser"], { stdio: ["pipe", "pipe", "ignore"] });
    const pending = new Map<string, (value: { url: string; scope: string } | null) => void>();
    let ready!: (value: string | null) => void;
    const origin = new Promise<string | null>(resolve => { ready = resolve; });
    const timeout = setTimeout(() => { ready(null); child.kill(); }, 30_000);
    const lines = createInterface({ input: child.stdout });
    let base: string | null = null;
    lines.on("line", line => {
      if (!base) {
        if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(line)) return;
        base = line;
        clearTimeout(timeout);
        ready(base);
        return;
      }
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (typeof msg?.id === "string") {
        const route = typeof msg.scope === "string" && uuid.test(msg.scope) && msg.url === base + "/chat/" + msg.scope
          ? { url: msg.url as string, scope: msg.scope as string } : null;
        const finish = pending.get(msg.id);
        if (finish) finish(route);
        else if (route) child.stdin.write(JSON.stringify({ close: route.scope }) + "\n");
      } else if (typeof msg?.thread === "string") {
        const saved = msg.saved;
        if (typeof saved?.admission === "string" && uuid.test(saved.admission) && typeof saved.call === "string"
          && saved.call.length > 0 && Number.isSafeInteger(saved.source) && Number.isSafeInteger(saved.retained))
          listeners.get(msg.thread)?.(saved);
      }
    });
    const stop = () => {
      clearTimeout(timeout); ready(null);
      for (const resolve of pending.values()) resolve(null);
      if (worker?.child === child) { worker = undefined; sessions.clear(); }
    };
    child.on("error", stop); child.on("exit", stop); child.stdin.on("error", stop);
    return { child, origin, pending };
  }
  let worker: ReturnType<typeof start> | undefined;
  const listeners = new Map<string, (s: Saved) => void>();
  const sessions = new Map<string, Promise<string | null>>();
  async function open(id: string) {
    const current = worker ??= start(), base = await current.origin;
    if (!base || !uuid.test(id)) return base;
    const key = randomUUID();
    const scoped = await new Promise<{ url: string; scope: string } | null>(resolve => {
      const timer = setTimeout(() => finish(null), 1500);
      function finish(v: { url: string; scope: string } | null) {
        clearTimeout(timer); current.pending.delete(key); resolve(v);
      }
      current.pending.set(key, finish);
      current.child.stdin.write(JSON.stringify({ open: id, id: key }) + "\n");
    });
    if (!scoped) log("Claude proxy has no chat-scoped audit; preserving ordinary pruning.");
    return scoped?.url ?? base;
  }
  return Object.assign((id: string) => {
    let url = sessions.get(id);
    if (!url) {
      url = open(id); sessions.set(id, url);
      void url.then(value => { if (!value && sessions.get(id) === url) sessions.delete(id); });
    }
    return url;
  }, {
    listen(id: string, cb: (saved: Saved) => void) {
      listeners.set(id, cb);
      return () => { if (listeners.get(id) === cb) listeners.delete(id); };
    },
    release(id: string) {
      const current = worker, url = sessions.get(id);
      sessions.delete(id);
      void url?.then(value => {
        const scope = value?.split("/chat/")[1];
        if (current && current === worker && scope && uuid.test(scope))
          current.child.stdin.write(JSON.stringify({close:scope}) + "\n");
      });
    },
  });
}
