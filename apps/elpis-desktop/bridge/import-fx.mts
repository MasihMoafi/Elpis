import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { childEnv } from "./tools.mts";
import { BridgeError } from "./validate.mts";

// Read through fx rather than its private event store. The session command returns
// saved turns (including older, compacted turns), never an in-flight reply.
export async function readFx(args: string[]): Promise<unknown> {
  try {
    const { stdout } = await promisify(execFile)("fx", args, {
      env: childEnv(), timeout: 15000, maxBuffer: 100 * 1024 * 1024,
    });
    return JSON.parse(stdout);
  } catch {
    // Neither stderr nor JSON parse errors are safe to show alongside a chat.
    throw new BridgeError("fx is unavailable. Check your local fx installation and try again.", 502);
  }
}

const session = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]+$/),
  title: z.string().nullish(),
  workspace_root: z.string().refine(value => path.isAbsolute(value) && !value.includes("\0")),
  history_len: z.int().positive(),
  created_at_ms: z.int().min(0).max(0xffffffffffff),
  updated_at_ms: z.int().min(0).max(0xffffffffffff),
});
const page = z.object({
  kind: z.literal("sessions"), sessions: z.array(z.unknown()),
  has_more: z.boolean().optional(), next_cursor: z.string().min(1).nullish(),
});
const steering = z.object({ text: z.string(), assistant_prefix: z.string().nullish() });
const detail = z.object({
  kind: z.literal("session_detail"), id: z.string(),
  history: z.array(z.union([
    z.object({ kind: z.literal("compacted_summary") }),
    z.object({
      kind: z.enum(["assistant", "interrupted"]), user: z.object({ text: z.string() }),
      assistant: z.string().nullable(), execution: z.object({ steering: z.array(steering).optional() }).optional(),
    }),
  ])),
});

// Elpis orders UUIDv7 threads by creation time. Stable remaining bits make a
// second import (even after renaming or archiving) find the same rollout.
function destination(home: string, chat: z.infer<typeof session>) {
  const bytes = createHash("sha256").update(`fx:${chat.id}`).digest();
  bytes.writeUIntBE(chat.created_at_ms, 0, 6);
  bytes[6] = 0x70 | (bytes[6]! & 15);
  bytes[8] = 0x80 | (bytes[8]! & 63);
  const h = bytes.toString("hex", 0, 16);
  const id = `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  const timestamp = new Date(chat.created_at_ms).toISOString();
  const name = `rollout-${timestamp.slice(0, 19).replaceAll(":", "-")}-${id}.jsonl`;
  const file = path.join(home, "sessions", ...timestamp.slice(0, 10).split("-"), name);
  return { chat, id, timestamp, file };
}

type FxChat = ReturnType<typeof destination>;
export async function fxChats(home: string, since: number, fxJson: typeof readFx) {
  const found = new Map<string, FxChat>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    const args = ["sessions", "--all", "--limit", "100", "--json"];
    if (cursor) args.push("--cursor", cursor);
    const result = page.safeParse(await fxJson(args));
    if (!result.success) throw new BridgeError("Could not read the fx session list.", 502);
    for (const entry of result.data.sessions) {
      const parsed = session.safeParse(entry);
      if (!parsed.success || parsed.data.updated_at_ms < since || found.has(parsed.data.id)) continue;
      const target = destination(home, parsed.data);
      const archived = path.join(home, "archived_sessions", path.basename(target.file));
      if (await fs.stat(target.file).catch(() => null) || await fs.stat(archived).catch(() => null)) continue;
      found.set(parsed.data.id, target);
    }
    if (!result.data.has_more) break;
    cursor = result.data.next_cursor ?? undefined;
    if (!cursor || cursors.has(cursor)) throw new BridgeError("Could not read the next fx session page.", 502);
    cursors.add(cursor);
  } while (cursor);
  return [...found.values()].sort((a, b) => b.chat.updated_at_ms - a.chat.updated_at_ms);
}

function rollout({ chat, id, timestamp }: FxChat, raw: unknown) {
  const parsed = detail.safeParse(raw);
  if (!parsed.success || parsed.data.id !== chat.id) throw new Error("Could not read this fx conversation.");
  const rows: string[] = [];
  function row(type: string, payload: object) {
    rows.push(JSON.stringify({ timestamp, type, payload }));
  }
  row("session_meta", {
    id, session_id: id, timestamp, cwd: chat.workspace_root, originator: "fx", cli_version: "",
    source: "cli", thread_source: "user",
  });
  // response_item supplies model context on resume; event_msg supplies the visible transcript.
  function message(role: "user" | "assistant", text: string | null | undefined) {
    if (!text?.trim()) return;
    const user = role === "user";
    row("response_item", { type: "message", role, content: [{ type: user ? "input_text" : "output_text", text }] });
    row("event_msg", user
      ? { type: "user_message", message: text, images: [], local_images: [], text_elements: [] }
      : { type: "agent_message", message: text });
  }
  for (const turn of parsed.data.history) {
    if (turn.kind === "compacted_summary") continue;
    const followups = turn.execution?.steering ?? [];
    if (!turn.user.text.trim() && !turn.assistant?.trim() && !followups.some(s => s.text.trim() || s.assistant_prefix?.trim()))
      continue;
    const turn_id = randomUUID();
    row("event_msg", { type: "task_started", turn_id });
    message("user", turn.user.text);
    for (const followup of followups) {
      message("assistant", followup.assistant_prefix);
      message("user", followup.text);
    }
    message("assistant", turn.assistant);
    row("event_msg", turn.kind === "interrupted"
      ? { type: "turn_aborted", turn_id, reason: "interrupted" }
      : { type: "task_complete", turn_id, last_agent_message: turn.assistant });
  }
  if (rows.length === 1) throw new Error("No saved messages in this fx chat.");
  return rows.join("\n") + "\n";
}

export async function importFx(target: FxChat, fxJson: typeof readFx, register: (file: string) => Promise<unknown>) {
  const { file, chat } = target;
  const contents = rollout(target, await fxJson(["session", "--id", chat.id, "--json"]));
  const temporary = `${file}.${randomUUID()}.tmp`;
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  try {
    await fs.writeFile(temporary, contents, { flag: "wx", mode: 0o600 });
    await fs.utimes(temporary, new Date(), new Date(chat.updated_at_ms));
    await fs.link(temporary, file); // publish a complete file without replacing a concurrent import
  } finally {
    await fs.unlink(temporary).catch(() => {});
  }
  try {
    await register(file);
  } catch (cause) {
    await fs.unlink(file).catch(() => {});
    throw cause;
  }
}
