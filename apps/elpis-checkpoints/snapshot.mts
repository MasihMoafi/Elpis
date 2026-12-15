// Feed a one-time project snapshot to the native window over stdin. No transcript or disk cache.
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { existingSocket } from "../elpis-desktop/bridge/client-paths.mts";
import attention from "../elpis-desktop/lib/attention-state.cts";
import { agentState } from "../elpis-desktop/lib/agents.ts";
import { readProjectChats, readProjects } from "../elpis-desktop/lib/projects.ts";
import type { Thread } from "../elpis-desktop/lib/api.ts";

type Page = { data: Thread[]; nextCursor?: string | null };

export async function snapshot(workspace: Record<string, string>, list: (cursor: string | null) => Promise<Page>) {
  const storage = { getItem: (key: string) => workspace[key] ?? null };
  const { unread, plans } = attention.view(storage.getItem("elpis-chat-attention-v1"));
  const newReplies = new Set(unread);
  const membership = readProjectChats(storage);
  const projects = new Map(readProjects(storage).projects.map(p => [p.id, p.name]));
  const rows = new Map<string, { project: string; name: string; status: string }>();
  const seen = new Set<string>();
  let cursor: string | null = null;
  do {
    const page = await list(cursor);
    for (const chat of page.data) {
      const project = projects.get(membership[chat.id] ?? "");
      const name = chat.name?.trim();
      if (project && name && !chat.motherAgent && !chat.archivedAt && !rows.has(chat.id)) {
        const state = agentState(chat, undefined, newReplies);
        const status = state !== "waiting" && state !== "error" && plans[chat.id] ? "plan" : state;
        rows.set(chat.id, { project, name, status });
      }
    }
    cursor = page.nextCursor ?? null;
    if (cursor && seen.has(cursor)) throw Error("Chat list did not advance.");
    if (cursor) seen.add(cursor);
  } while (cursor);
  return [...rows.values()];
}

if (import.meta.main) {
  const profile = process.env.ELPIS_DESKTOP_PROFILE ||
    path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "Elpis");
  const workspace = JSON.parse(await readFile(path.join(profile, "workspace.json"), "utf8"));
  const socket = existingSocket();
  const { connectAppServer } = await import("../../tools/elpis-claude/app-server-connection.mts");
  const conn = connectAppServer({ url: "ws+unix://" + socket + ":/", name: "elpis-checkpoints" });
  const timer = setTimeout(() => conn.close(), 8000);
  try {
    await conn.ready;
    const rows = await snapshot(workspace, cursor => conn.call<Page>("thread/list", {
      cursor, limit: 100, archived: false, useStateDbOnly: true, sourceKinds: ["cli", "vscode"], modelProviders: [],
    }));
    process.stdout.write(JSON.stringify(rows));
  } finally {
    clearTimeout(timer);
    conn.close();
  }
}
