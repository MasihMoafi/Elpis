import { inspectSiblings, siblingReader, type Siblings, type SiblingDetail } from "./sibling-messages.mts";
import { recentMail } from "./session-mail.mts";
import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import path from "node:path";
import { Worker, parentPort, workerData } from "node:worker_threads";

export type Exchange = {
  from: string;
  to: string;
  at: number;
  text: string;
  item: string;
  turn: string;
  source: "sendInput" | "sendMessage" | "followupTask" | "steer" | "send" | "inbox" | "sibling";
  sibling?: Siblings;
  opened?: boolean;
  receipt?: { turn: string; item: string };
};
export type MessagePage = { messages: Exchange[]; before: number | null };
type Row = { thread_id: string; turn_id: string; item_id: string; at: number; end: number; item_json: string };

// Older DesktopClient scripts wrote a command and an ordinary user item. Attribute the exchange only
// when both sides agree on target, exact text and execution interval. Never expose the command or its output.
function recordedSend(db: DatabaseSync, row: Row, command: string, output: string): Exchange | undefined {
  if (!command.includes("DesktopClient.connect(") || !row.end) return;
  const script = command.replace(/\\(["$\\])/g, "$1");
  const calls = [...script.matchAll(/await\s+\w+\.(steer|send)\(\s*(?:["']([\da-f-]{36})["']|(id))\s*,\s*\{/gi)];
  const call = calls[0];
  if (!call || calls.length !== 1) return;
  const to = call[2] ?? script.match(/\bconst\s+id\s*=\s*["']([\da-f-]{36})["']/i)?.[1];
  if (!to || to === row.thread_id) return;
  const ack = output.match(/"turnId"\s*:\s*"([\da-f-]{36})"/i)?.[1];
  if (!ack && !/\bsent\s+\[\s*['"]turnId['"]\s*\]/.test(output)) return;
  const sent = script.slice(call.index! + call[0].length);
  // The engine can acknowledge a specific turn before the receiver flushes its user item.
  const receipts = db.prepare(
    "SELECT turn_id, item_id, item_json, created_at_ms FROM thread_items WHERE thread_id=? AND item_type='userMessage' AND created_at_ms BETWEEN ? AND ?",
  ).all(to, row.at, row.end + (ack ? 5000 : 0));
  const matches = receipts.flatMap(receipt => {
    if (ack && ack !== receipt.turn_id) return [];
    const text = JSON.parse(String(receipt.item_json)).content?.[0]?.text;
    if (typeof text !== "string" || !text || !sent.split(/\btext\s*:\s*/).slice(1).some(part => part.startsWith(JSON.stringify(text)))) return [];
    return [{ from: row.thread_id, to, at: Number(receipt.created_at_ms), text, turn: row.turn_id, item: row.item_id,
      source: call[1] as "steer" | "send", receipt: { turn: String(receipt.turn_id), item: String(receipt.item_id) } }];
  });
  return matches.length === 1 ? matches[0] : undefined;
}

// Use the engine's durable history. Read bounded pages away from the bridge event loop, including after a restart.
export function readMessagePage(file: string, before?: number): MessagePage {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const top = before ?? Number(db.prepare("SELECT max(rowid) AS last FROM thread_items").get()?.last ?? 0) + 1;
    const bottom = Math.max(1, top - 5000);
    const rows = db.prepare(
      "SELECT thread_id,turn_id,item_id,coalesce(started_at_ms,created_at_ms) at,completed_at_ms AS end,item_json " +
      "FROM thread_items WHERE rowid>=? AND rowid<? AND (item_type IN ('collabAgentToolCall','subAgentActivity') OR " +
      "(item_type='commandExecution' AND instr(item_json,'DesktopClient.connect(')>0)) ORDER BY rowid DESC",
    ).iterate(bottom, top);
    const messages: Exchange[] = [];
    const sibling = siblingReader(path.dirname(file));
    for (const raw of rows) {
      const row = raw as Row;
      const item = JSON.parse(row.item_json);
      if (item.type === "subAgentActivity") {
        const sent = sibling(row, item);
        if (sent) messages.push(sent);
        continue;
      }
      if (item.status !== "completed") continue;
      if (item.type === "commandExecution" && typeof item.command === "string") {
        const sent = recordedSend(db, row, item.command, item.aggregatedOutput ?? "");
        if (sent) messages.push(sent);
      } else if (item.type === "collabAgentToolCall" && item.senderThreadId === row.thread_id &&
        ["sendInput", "sendMessage", "followupTask"].includes(item.tool) && typeof item.prompt === "string" && item.prompt) {
        for (const to of new Set<string>(item.receiverThreadIds)) {
          if (typeof to === "string" && to && to !== row.thread_id)
            messages.push({ from: row.thread_id, to, at: row.at, text: item.prompt, item: row.item_id,
              turn: row.turn_id, source: item.tool });
        }
      }
    }
    return { messages, before: bottom > 1 ? bottom : null };
  } finally { db.close(); }
}

if (parentPort && workerData?.roadmapFile) {
  const { roadmapFile, before, pair } = workerData;
  parentPort.postMessage(pair
    ? await inspectSiblings(roadmapFile, pair.from, pair.to)
    : readMessagePage(roadmapFile, before));
}

function history<T>(roadmapFile: string, query: { before?: number | undefined; pair?: { from: string; to: string } }) {
  return new Promise<T>((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { roadmapFile, ...query } });
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", code => { if (code) reject(Error("Could not read agent exchanges.")); });
  });
}

const historyFile = (home: string) => path.join(home, "thread_history_1.sqlite");

export async function siblingDetails(home: string, from: string, to: string): Promise<SiblingDetail> {
  const file = historyFile(home);
  return existsSync(file) ? history<SiblingDetail>(file, { pair: { from, to } }) : { messages: [], reports: [] };
}

export async function messagePage(home: string, before?: number): Promise<MessagePage> {
  const file = historyFile(home);
  const mail = before === undefined ? recentMail(home) : [];
  if (!existsSync(file)) return { messages: mail, before: null };
  const page = await history<MessagePage>(file, { before });
  return mail.length ? { ...page, messages: [...mail, ...page.messages].sort((a, b) => b.at - a.at) } : page;
}
