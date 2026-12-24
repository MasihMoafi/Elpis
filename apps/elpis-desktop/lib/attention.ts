import { appStorage } from "./projects";
import { apply, view, type Op } from "./attention-state.cts";

const KEY = "elpis-chat-attention-v1";
const CHANGE = "elpis:attention-changed";
export type Attention = { blocked?: string[]; seenGoals?: string[]; unread: string[]; plans: Record<string, string>; pending: Record<string, string[]> };

// A manual compaction has no reply. A normal turn can compact as just one of its steps.
// The engine often sends an empty items array at completion, so include earlier events.
export function trackCompactions() {
  const onlyCompaction = new Map<string, boolean>();
  const observe = (turn: string, type: string) => {
    onlyCompaction.set(turn, type === "contextCompaction" && onlyCompaction.get(turn) !== false);
  };
  const finish = (turn: string, items: { type: string }[] = []) => {
    for (const item of items) observe(turn, item.type);
    const maintenance = onlyCompaction.get(turn) === true;
    onlyCompaction.delete(turn);
    return maintenance;
  };
  return { observe, finish };
}

// The desktop store broadcasts committed values. Replay local clicks on top of
// each broadcast until their writes settle, including rapid opposite clicks.
const pendingChoices = new Set<Op>();

export function readAttention(): Attention {
  try {
    let raw = appStorage().getItem(KEY);
    for (const choice of pendingChoices) raw = apply(raw, choice);
    return view(raw);
  }
  catch { return { unread: [], plans: {}, pending: {} }; }
}

/** Native writes are serialized in the main process; browser-only windows use their local store. */
export async function applyAttention(op: Op): Promise<void> {
  const native = window.elpisDesktop?.storage?.attention;
  if (native) {
    if (op.kind !== "unread" && !(op.kind === "read" && op.manual)) return native(op);
    pendingChoices.add(op);
    window.dispatchEvent(new Event(CHANGE));
    try { await native(op); }
    finally {
      pendingChoices.delete(op);
      window.dispatchEvent(new Event(CHANGE));
    }
  } else {
    const storage = appStorage();
    const before = storage.getItem(KEY), after = apply(before, op);
    if (before !== after) {
      storage.setItem(KEY, after);
      window.dispatchEvent(new Event(CHANGE));
    }
  }
}

export function subscribeAttention(listener: () => void) {
  const changed = (event: StorageEvent) => { if (event.key === KEY) listener(); };
  window.addEventListener("storage", changed);
  window.addEventListener(CHANGE, listener);
  const off = window.elpisDesktop?.storage?.onChange?.(key => { if (key === KEY) listener(); });
  return () => { window.removeEventListener("storage", changed); window.removeEventListener(CHANGE, listener); off?.(); };
}
