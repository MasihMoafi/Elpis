import { useState } from "react";
import { z } from "zod";
import type { CodebaseReport } from "@/bridge/codebase.mts";

export type Delivery = NonNullable<CodebaseReport["delivery"]>;
export type Change = Delivery["changes"][number];

const result = z.object({
  quality: z.enum(["", "passed", "failed"]),
  impact: z.enum(["", "met", "missed"]),
  evidence: z.string(),
  minutes: z.number().nonnegative().nullable(),
  spend: z.number().nonnegative().nullable(),
});
export type Result = z.infer<typeof result>;
const draft = result.extend({ minutes: z.string(), spend: z.string() });
export type Draft = z.infer<typeof draft>;
const pending = z.object({ fields: draft, original: z.string().nullable() });
const blank: Result = { quality: "", impact: "", evidence: "", minutes: null, spend: null };
const store = () => window.parent.elpisDesktop?.storage;
const read = (key: string) => (store() ?? localStorage).getItem(key);
const empty = (value: Result) => Object.values(value).every(field => field === "" || field === null);

function loadRecords(keys: Map<string, string>) {
  const saved = new Map<string, Result>();
  const errors = new Set<string>();
  for (const [id, key] of keys) {
    try {
      const raw = read(key);
      if (!raw) continue;
      const item = result.parse(JSON.parse(raw));
      if (!empty(item)) saved.set(id, item);
    } catch { errors.add(id); }
  }
  return { saved, errors };
}

function asDraft(item: Result): Draft {
  return { ...item, minutes: String(item.minutes ?? ""), spend: String(item.spend ?? "") };
}

// Only Save changes the comparison. Per-window drafts survive replacing the report frame.
function resume(key: string) {
  try {
    const raw = sessionStorage.getItem(key + ":draft");
    return raw ? pending.parse(JSON.parse(raw)) : null;
  } catch { return null; }
}

export function useObservations(data: Delivery) {
  const prefix = "elpis-outcome-v1:" + data.project + ":";
  const [keys] = useState(() => new Map(data.changes.map(row => [row.id, prefix + row.id])));
  const [{ saved, errors }, refresh] = useState(() => loadRecords(keys));
  const [active, setActive] = useState(() => {
    try { return sessionStorage.getItem(prefix + "active"); } catch { return null; }
  });
  const selected = data.changes.find(row => row.id === active) ?? data.changes[0];
  const [editing, setEditing] = useState(() => !!active && keys.has(active));
  const [message, setMessage] = useState("");
  function open(id: string | null, notice = "") {
    try {
      if (id) sessionStorage.setItem(prefix + "active", id);
      else sessionStorage.removeItem(prefix + "active");
    } catch { /* The current view still supports editing. */ }
    if (id) setActive(id);
    setEditing(!!id);
    setMessage(notice);
    refresh(loadRecords(keys));
  }
  return { saved, errors, selected, editing, open, message, prefix };
}

export function useDraft(key: string, saved: Result | undefined, close: (notice: string) => void) {
  const [initial] = useState(() => {
    const restored = resume(key);
    if (restored) return restored;
    return { fields: asDraft(saved ?? blank), original: read(key) };
  });
  const [fields, setFields] = useState(initial.fields);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const stored = key + ":draft";
  function change(patch: Partial<Draft>) {
    const next = { ...fields, ...patch };
    setFields(next);
    setConfirm(false);
    try {
      sessionStorage.setItem(stored, JSON.stringify({ fields: next, original: initial.original }));
      setNotice("");
    } catch { setNotice("Draft storage unavailable. Save before leaving."); }
  }
  function discard() {
    try { sessionStorage.removeItem(stored); } catch { /* Storage is disabled. */ }
    setFields(asDraft(saved ?? blank));
    setConfirm(false);
    setNotice("");
  }
  async function save(clear = false) {
    if (busy) return;
    const value = clear ? blank : { ...fields, evidence: fields.evidence.trim(),
      minutes: fields.minutes === "" ? null : Number(fields.minutes),
      spend: fields.spend === "" ? null : Number(fields.spend) };
    if ((value.quality || value.impact) && !value.evidence) {
      setNotice("Add evidence for the result.");
      document.getElementById("evidence")?.focus();
      return;
    }
    if (empty(value) && !saved) { setNotice("Enter a result or cost first."); return; }
    if (empty(value) && !clear) { setConfirm(true); return; }
    setBusy(true);
    try {
      if (read(key) !== initial.original) {
        setNotice("This outcome changed elsewhere. Copy your edits before reloading the saved result.");
        return;
      }
      const raw = JSON.stringify(value);
      const desktop = store();
      if (desktop?.saveItem) await desktop.saveItem(key, raw);
      else (desktop ?? localStorage).setItem(key, raw);
      discard();
      close(clear ? "Outcome cleared" : "Saved locally");
    } catch { setNotice("Could not save. Your entries are still here."); }
    finally { setBusy(false); }
  }
  const dirty = JSON.stringify(fields) !== JSON.stringify(asDraft(saved ?? blank));
  return { fields, change, save, busy, dirty, notice, discard, confirm, setConfirm };
}

export function measures(rows: Change[], saved: Map<string, Result>) {
  const entries = rows.flatMap(row => saved.get(row.id) ?? []);
  const checked = entries.filter(r => r.quality);
  const evaluated = entries.filter(r => r.impact);
  const unknown = rows.length ? "Not recorded" : "—";
  function cost(field: "minutes" | "spend") {
    const sample = checked.filter(r => r.impact && r[field] !== null);
    if (!sample.length) return unknown;
    const hits = sample.filter(r => r.quality === "passed" && r.impact === "met").length;
    const total = sample.reduce((sum, r) => sum + (r[field] ?? 0), 0);
    const amount = total / (hits || 1);
    const value = field === "spend" ? "$" + amount.toFixed(2) : (Math.round(amount * 10) / 10).toLocaleString("en-US") + " min";
    return value + (hits ? " per success" : " · no successes") + " (" + hits + "/" + sample.length + ")";
  }
  const passes = checked.filter(r => r.quality === "passed").length;
  const met = evaluated.filter(r => r.impact === "met").length;
  return {
    "Changes": rows.length,
    "Reversals made": rows.filter(r => r.revert).length,
    "Changes reverted": rows.length ? rows.filter(r => r.reverted).length + " of " + rows.length : "—",
    "Observations": entries.length,
    "Behavior checks": checked.length ? `${passes} passed · ${checked.length - passes} failed · ${rows.length - checked.length} unknown` : unknown,
    "User targets": evaluated.length ? `${met} met · ${evaluated.length - met} missed · ${rows.length - evaluated.length} unknown` : unknown,
    "Human time": cost("minutes"),
    "Spend": cost("spend"),
  };
}
