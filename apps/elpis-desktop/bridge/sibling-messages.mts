import { DatabaseSync } from "node:sqlite";
import { realpathSync } from "node:fs";
import path from "node:path";
import { reverseRolloutLines } from "./rollout-lines.mts";
import { taskFromPath } from "../lib/agent-runs.mts";
import type { Exchange } from "./roadmap-messages.mts";

// Only the spawn index establishes kinship. Agent names and paths can recur in unrelated projects.
type Agent = { id: string; parent: string; parentName: string | null; nickname: string | null; route: string; file: string };
export type Siblings = { parent: string; parentName: string; sender: string; recipient: string };
export type SiblingDetail = {
  messages: { from: string; item: string; sent: number; delivered?: number; text?: string; encrypted?: boolean }[];
  reports: { author: string; item: string; at: number; text: string }[];
};
type Activity = { thread_id: string; turn_id: string; item_id: string; at: number; item_json: string };
type Participants = Map<string, Agent>;

function roster(home: string): Participants {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(path.join(home, "state_5.sqlite"), { readOnly: true });
    const agents = db.prepare(`
      SELECT c.id, c.agent_nickname nickname, c.agent_path route, c.rollout_path file,
             p.id parent, p.name parentName FROM thread_spawn_edges e
      JOIN threads c ON c.id=e.child_thread_id AND c.archived=0
      JOIN threads p ON p.id=e.parent_thread_id AND p.archived=0
      WHERE c.agent_path IS NOT NULL AND p.id<>c.id
    `).all() as Agent[];
    return new Map(agents.map(agent => [agent.id, agent]));
  } catch {
    // Older and remote profiles may have no local spawn index.
    return new Map();
  } finally { db?.close(); }
}

function peers(people: Participants, from: string, to: string) {
  const a = people.get(from), b = people.get(to);
  if (!a || !b || a.id === b.id || a.parent !== b.parent || !a.route || !b.route || a.route === b.route) return;
  return { a, b };
}

const label = (agent: Agent) => agent.nickname?.trim() || taskFromPath(agent.route) || "Agent";

// Only read lightweight activity metadata while polling. The engine emits 'interacted' after a successful send.
export function siblingReader(home: string) {
  let people: Participants | undefined;
  return (row: Activity, item: { kind?: string; id?: string; agentThreadId?: string; agentPath?: string }): Exchange | undefined => {
    if (item.kind !== "interacted" || item.id !== row.item_id || !item.agentThreadId) return;
    const pair = peers(people ??= roster(home), row.thread_id, item.agentThreadId);
    if (!pair || pair.b.route !== item.agentPath) return;
    const { a, b } = pair;
    return {
      from: a.id, to: b.id, at: row.at, item: row.item_id, turn: row.turn_id, source: "sibling", text: "",
      sibling: { parent: a.parent, parentName: a.parentName?.trim() || "Shared parent", sender: label(a), recipient: label(b) },
    };
  };
}

type RecordKey = { key: string; at: number; encrypted: boolean };
type Evidence = { sent: Map<string, RecordKey>; received: RecordKey[] };

async function evidence(home: string, self: Agent, other: Agent): Promise<Evidence> {
  const empty = (): Evidence => ({ sent: new Map(), received: [] });
  const result = empty();
  // Only the two selected agents, and only logs owned by this profile. No transcript path comes from the client.
  try {
    const root = path.join(realpathSync(home), "sessions") + path.sep;
    const file = realpathSync(self.file);
    if (!file.startsWith(root) || !path.basename(file).startsWith("rollout-") || !file.endsWith("-" + self.id + ".jsonl")) return empty();
    let owner = false;
    for await (const line of reverseRolloutLines(file, 16 * 1024 * 1024)) {
      if (!line.includes('"session_meta"') && !line.includes('"agent_message"') && !line.includes('"function_call"')) continue;
      let event;
      try { event = JSON.parse(line); } catch { continue; }
      const payload = event?.payload;
      if (!payload) continue;
      if (event.type === "session_meta") {
        owner = payload.id === self.id && payload.agent_path === self.route && payload.parent_thread_id === self.parent;
        if (!owner) return empty();
        continue;
      }
      const at = Date.parse(event.timestamp);
      if (event.type !== "response_item" || !Number.isFinite(at)) continue;
      if (payload.type === "function_call" && (payload.name === "send_message" || payload.name === "followup_task")) {
        let args;
        try { args = JSON.parse(payload.arguments); } catch { continue; }
        if (typeof args?.message === "string" && args.message && (args.target === other.route || args.target === other.id)) {
          result.sent.set(payload.call_id, { key: args.message, at, encrypted: false });
        }
      } else if (payload.type === "agent_message" && payload.author === other.route && payload.recipient === self.route
        && Array.isArray(payload.content)) {
        const [header, body] = payload.content;
        if (header?.type !== "input_text" || typeof header.text !== "string" || !header.text.startsWith("Message Type: MESSAGE\n")) continue;
        const encrypted = body?.type === "encrypted_content";
        const key = encrypted ? body.encrypted_content : body?.type === "input_text" ? body.text
          : payload.content.length === 1 ? header.text.split("\nPayload:\n")[1] : undefined;
        if (typeof key === "string" && key) result.received.push({ key, at, encrypted });
      }
    }
    return owner ? result : empty();
  } catch { return empty(); }
}

// A message body can only come from a readable recipient record matching the send. Opaque values
// are matched in memory and discarded. A missing receipt is never an acknowledgement.
function match(rows: Activity[], recipient: Agent, from: Evidence, to: Evidence): SiblingDetail["messages"] {
  const pending = to.received.slice().reverse();
  return rows.flatMap(row => {
    const item = JSON.parse(row.item_json);
    if (item?.type !== "subAgentActivity" || item.kind !== "interacted" || item.id !== row.item_id ||
      item.agentThreadId !== recipient.id || item.agentPath !== recipient.route) return [];
    const source = from.sent.get(row.item_id);
    const record = { from: row.thread_id, item: row.item_id, sent: source?.at ?? row.at };
    if (!source) return [record];
    const index = pending.findIndex(r => r.at >= source.at && r.key === source.key);
    if (index < 0) return [record];
    const receipt = pending.splice(index, 1)[0]!;
    return [{ ...record, delivered: receipt.at, ...(receipt.encrypted ? { encrypted: true } : { text: receipt.key }) }];
  });
}

export async function inspectSiblings(file: string, from: string, to: string): Promise<SiblingDetail> {
  const home = path.dirname(file);
  const pair = peers(roster(home), from, to);
  const empty = { messages: [], reports: [] };
  if (!pair) return empty;
  const { a, b } = pair;
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const activity = db.prepare(`
      SELECT thread_id,turn_id,item_id,created_at_ms at,item_json FROM thread_items
      WHERE thread_id=? AND item_type='subAgentActivity' AND json_valid(item_json)
      AND json_extract(item_json,'$.kind')='interacted' AND json_extract(item_json,'$.agentThreadId')=?
      ORDER BY rollout_ordinal
    `);
    const left = activity.all(from, to) as Activity[], right = activity.all(to, from) as Activity[];
    if (!left.length && !right.length) return empty;
    const [one, two] = await Promise.all([evidence(home, a, b), evidence(home, b, a)]);
    const messages = [...match(left, b, one, two), ...match(right, a, two, one)].sort((x, y) => x.sent - y.sent);
    const included = new Set(messages.map(m => JSON.stringify([m.from, m.item])));
    const turns = new Set<string>();
    const reports: SiblingDetail["reports"] = [];
    // Show actual public work updates from the sending turns, never prompts, tool output or reasoning.
    const updates = db.prepare(`SELECT created_at_ms at,item_id,item_json FROM thread_items
      WHERE thread_id=? AND turn_id=? AND item_type='agentMessage' ORDER BY rollout_ordinal`);
    for (const row of [...left, ...right]) {
      const key = JSON.stringify([row.thread_id, row.turn_id]);
      if (!included.has(JSON.stringify([row.thread_id, row.item_id])) || turns.has(key)) continue;
      turns.add(key);
      for (const update of updates.iterate(row.thread_id, row.turn_id)) {
        const report = JSON.parse(String(update.item_json));
        if (report?.type === "agentMessage" && ["commentary", "final_answer"].includes(report.phase) &&
          typeof report.text === "string" && report.text.trim() && Number(update.at) >= row.at)
          reports.push({ author: row.thread_id, item: String(update.item_id), at: Number(update.at), text: report.text });
      }
    }
    return { messages, reports: reports.sort((x, y) => x.at - y.at) };
  } finally { db.close(); }
}
