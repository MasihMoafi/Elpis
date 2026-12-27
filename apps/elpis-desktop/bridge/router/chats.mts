/**
 * His chats through the desktop client, for the router's chat tools: the same list, history and actions the window
 * uses, so the router sees and does what he would in the sidebar. Nothing here deletes a chat.
 */
import { z } from "zod";
import { resolve, sep } from "node:path";
import { agentParentId } from "../../lib/agent-runs.mts";
import { CHATS_KEY, readProjectChats, readProjects } from "../../lib/projects.ts";
import { GROUPS_KEY } from "../../lib/chat-groups.ts";

export type ChatWorkspace = Pick<import("../../desktop/main-backend.cts").StateStore, "snapshot" | "patch">;


export type ChatState = "working" | "needs you" | "failed" | "idle";
export interface Chat {
  id: string;
  title: string;
  parentId?: string;
  state: ChatState;
  folder?: string;
  model?: string;
  /** When it last changed, as an ISO time. */
  updated?: string;
  archived?: boolean;
}
export interface ChatMessage {
  from: "person" | "agent";
  text: string;
  at?: string;
}
/** A picture to attach to a message, as the desktop's send takes it. */
export interface ChatPicture {
  id: string;
  name: string;
  type: "image";
  mimeType: string;
  dataUrl: string;
}
export interface ChatStart {
  text: string;
  pictures?: ChatPicture[] | undefined;
  name?: string | undefined;
  folder?: string | undefined;
  model?: string | undefined;
  effort?: string | undefined;
}
export interface Chats {
  latestTurnStatus(id: string): Promise<string | undefined>;
  /** One page of his chats, newest first; `next` continues after it when there are more. */
  list(options: {
    archived?: boolean;
    search?: string | undefined;
    limit: number;
    cursor?: string | undefined;
  }): Promise<{ chats: Chat[]; next?: string }>;
  read(id: string, limit: number): Promise<{ chat: Chat; messages: ChatMessage[] }>;
  send(id: string, text: string, pictures?: ChatPicture[]): Promise<void>;
  start(input: ChatStart): Promise<Chat>;
  file?(chat: Chat): Promise<string>;
  nest?(chat: Chat, parent: Chat): Promise<void>;
  stop(id: string): Promise<void>;
  rename(id: string, name: string): Promise<void>;
  archive(id: string): Promise<void>;
  restore(id: string): Promise<void>;
}

/** The part of the desktop client the router's chat tools use. */
export interface ChatsClient {
  latestTurnStatus(id: string): Promise<string | undefined>;
  listThreads(options: { limit: number; searchTerm?: string; cursor?: string }): Promise<unknown>;
  listArchivedThreads(options: { limit: number; cursor?: string }): Promise<unknown>;
  readThread(id: string, options: { limit: number; cursor?: string }): Promise<unknown>;
  createThread(body: { cwd?: string; model?: string; name?: string }): Promise<unknown>;
  send(id: string, body: { text: string; effort?: string; attachments?: ChatPicture[] }): Promise<unknown>;
  interrupt(id: string, body: Record<string, never>): Promise<unknown>;
  renameThread(id: string, body: { name: string }): Promise<unknown>;
  archiveThread(id: string, body: Record<string, never>): Promise<unknown>;
  unarchiveThread(id: string, body: Record<string, never>): Promise<unknown>;
}

const ThreadSchema = z.looseObject({
  id: z.string(),
  name: z.string().nullish(),
  preview: z.string().nullish(),
  parentThreadId: z.string().nullish(),
  source: z.unknown().optional(),
  cwd: z.string().nullish(),
  model: z.string().nullish(),
  updatedAt: z.number().nullish(),
  recencyAt: z.number().nullish(),
  archivedAt: z.number().nullish(),
  archived: z.boolean().nullish(),
  status: z.looseObject({ type: z.string().optional(), activeFlags: z.array(z.string()).optional() }).nullish(),
});
type Thread = z.infer<typeof ThreadSchema>;
const ListSchema = z.looseObject({ data: z.array(ThreadSchema), nextCursor: z.string().nullish() });
const EntrySchema = z.looseObject({
  startedAtMs: z.number().nullish(),
  item: z.looseObject({ type: z.string(), text: z.string().optional(), content: z.unknown().optional() }),
});
const PageSchema = z.looseObject({
  thread: ThreadSchema,
  data: z.array(z.unknown()),
  nextCursor: z.string().nullish(),
});
const CreatedSchema = z.looseObject({ thread: z.looseObject({ id: z.string() }) });
const BlocksSchema = z.array(z.looseObject({ type: z.string(), text: z.string().optional() }));
const WAITING = ["waitingOnApproval", "waitingOnUserInput"];
const TITLE_CHARS = 80;
/** How many history entries one reading takes, and how many readings at most, to find a chat's last messages. */
const READ_PAGE = 50;
const READ_PAGES = 6;

/** A chat's state as the sidebar shows it: waiting for him counts before working. */
export function chatState(status: Thread["status"]): ChatState {
  if (status?.type === "systemError") return "failed";
  if (status?.type !== "active") return "idle";
  return status.activeFlags?.some(flag => WAITING.includes(flag)) ? "needs you" : "working";
}

/** Engine times are in seconds, desktop ones in milliseconds. */
const iso = (time: number | null | undefined): string | undefined =>
  time ? new Date(time < 1e12 ? time * 1000 : time).toISOString() : undefined;

function chat(thread: Thread): Chat {
  const first = (thread.preview ?? "").trim().split("\n")[0] ?? "";
  const updated = iso(thread.recencyAt ?? thread.updatedAt);
  const parentId = agentParentId({ parentThreadId: thread.parentThreadId ?? null, source: thread.source });
  return {
    id: thread.id,
    ...(parentId ? { parentId } : {}),
    title: thread.name?.trim() || first.slice(0, TITLE_CHARS) || "Untitled chat",
    state: chatState(thread.status),
    ...(thread.cwd ? { folder: thread.cwd } : {}),
    ...(thread.model ? { model: thread.model } : {}),
    ...(updated ? { updated } : {}),
    ...(thread.archivedAt || thread.archived ? { archived: true } : {}),
  };
}

function message(raw: unknown): ChatMessage[] {
  const entry = EntrySchema.safeParse(raw);
  if (!entry.success) return [];
  const { item, startedAtMs } = entry.data;
  if (item.type !== "userMessage" && item.type !== "agentMessage") return [];
  const blocks = item.type === "userMessage" ? BlocksSchema.safeParse(item.content) : undefined;
  const text = blocks?.success
    ? blocks.data.flatMap(block => (block.type === "text" && block.text ? [block.text] : [])).join("\n")
    : (item.text ?? "");
  if (!text.trim()) return [];
  const at = iso(startedAtMs);
  return [{ from: item.type === "userMessage" ? "person" : "agent", text, ...(at ? { at } : {}) }];
}

/** The router's view of his chats, over the desktop client. */
const attached = (pictures?: ChatPicture[]) => (pictures?.length ? { attachments: pictures } : {});
export function createChats(client: ChatsClient, workspace?: ChatWorkspace): Chats {
  function placement() {
    const snapshot = workspace?.snapshot();
    if (!snapshot?.values || snapshot.revision === undefined)
      throw Error(snapshot?.error || "Open the desktop workspace to organize its sidebar.");
    const { values, revision } = snapshot;
    return { storage: { getItem: (key: string) => values[key] ?? null }, revision };
  }

  /** The last `limit` messages. A chat's history is mostly tool steps, so it reads on until it has them. */
  const read = async (id: string, limit: number) => {
    const messages: ChatMessage[] = [];
    let cursor: string | undefined;
    let thread: Thread | undefined;
    for (let pages = 0; pages < READ_PAGES && messages.length < limit; pages++) {
      const page = PageSchema.parse(await client.readThread(id, { limit: READ_PAGE, ...(cursor ? { cursor } : {}) }));
      thread ??= page.thread;
      // The desktop pages a chat newest first.
      messages.push(...page.data.flatMap(message));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    if (!thread) throw new Error("No such chat");
    // A reader wants it in the order it was said.
    return { chat: chat(thread), messages: messages.slice(0, limit).reverse() };
  };
  return {
    latestTurnStatus: id => client.latestTurnStatus(id),
    async list({ archived, search, limit, cursor }) {
      const page = { limit, ...(cursor ? { cursor } : {}) };
      const listed = ListSchema.parse(
        archived
          ? await client.listArchivedThreads(page)
          : await client.listThreads({ ...page, ...(search ? { searchTerm: search } : {}) }),
      );
      // The archive has no search of its own: its page is narrowed here, so a search never returns the whole page.
      const term = archived ? search?.trim().toLowerCase() : undefined;
      const chats = listed.data
        .map(thread => ({ ...chat(thread), ...(archived ? { archived: true } : {}) }))
        .filter(item => !term || item.title.toLowerCase().includes(term));
      return { chats, ...(listed.nextCursor ? { next: listed.nextCursor } : {}) };
    },
    read,
    async send(id, text, pictures) {
      await client.send(id, { text, ...attached(pictures) });
    },
    async start({ text, name, folder, model, effort, pictures }) {
      const created = CreatedSchema.parse(
        await client.createThread({
          ...(folder ? { cwd: folder } : {}),
          ...(model ? { model } : {}),
          ...(name ? { name } : {}),
        }),
      );
      const id = created.thread.id;
      try {
        await client.send(id, { text, ...(effort ? { effort } : {}), ...attached(pictures) });
      } catch (error) {
        // Only a definitive refusal leaves a known-empty chat. A timeout can follow dispatch.
        const failure = error as { status?: number; code?: number; connectionClosed?: boolean } | null;
        if (!failure?.connectionClosed && (failure?.status === 400 || failure?.code === -32602)) {
          await client.archiveThread(id, {}).catch(() => {});
          throw error;
        }
        throw new Error(`Chat ${id} was created. First message unconfirmed. Check its history before retrying.`, { cause: error });
      }
      // The chat exists and runs: nothing read after this may fail the start, or a retry would open a second one.
      const first = text.trim().split("\n")[0] ?? "";
      return {
        id,
        title: name ?? (first.slice(0, TITLE_CHARS) || "Untitled chat"),
        state: "working",
        ...(folder ? { folder } : {}),
        ...(model ? { model } : {}),
      };
    },
    async file(chat) {
      const { storage, revision } = placement();
      const memberships = readProjectChats(storage);
      const { projects } = readProjects(storage);
      if (Object.hasOwn(memberships, chat.id)) throw Error("This chat already has a project.");
      if (!chat.folder?.startsWith("/")) throw Error("This chat has no recorded working folder.");
      const folder = resolve(chat.folder);
      const matches = projects.map(project => ({ project, root: resolve(project.cwd) }))
        .filter(({ root }) => folder === root || folder.startsWith(root.endsWith(sep) ? root : root + sep))
        .sort((a, b) => b.root.length - a.root.length);
      const match = matches[0];
      if (!match || match.root === matches[1]?.root) throw Error("No single existing project matches this folder.");
      await workspace!.patch({ key: CHATS_KEY, baseRevision: revision, value: JSON.stringify({ ...memberships, [chat.id]: match.project.id }) });
      return match.project.name;
    },
    async nest(chat, parent) {
      const { storage, revision } = placement();
      const groups = z.looseObject({ parents: z.record(z.string(), z.string().nullable()).optional() })
        .parse(JSON.parse(storage.getItem(GROUPS_KEY) ?? "{}"));
      const parents = groups.parents ?? {};
      if (chat.id === parent.id) throw Error("A chat cannot control itself.");
      const existing = Object.hasOwn(parents, chat.id) ? parents[chat.id] : chat.parentId;
      if (existing === parent.id) return;
      if (Object.hasOwn(parents, chat.id) || existing) throw Error("This chat already has an explicit placement or a different parent.");
      const seen = new Set([chat.id]);
      let ancestor: Chat | undefined = parent;
      while (ancestor) {
        if (seen.has(ancestor.id)) throw Error("This placement would create a cycle.");
        seen.add(ancestor.id);
        const above: string | null | undefined = Object.hasOwn(parents, ancestor.id) ? parents[ancestor.id] : ancestor.parentId;
        ancestor = above ? (await read(above, 1)).chat : undefined;
      }
      await workspace!.patch({ key: GROUPS_KEY, baseRevision: revision, value: JSON.stringify({ ...groups, parents: { ...parents, [chat.id]: parent.id } }) });
    },
    async stop(id) {
      await client.interrupt(id, {});
    },
    async rename(id, name) {
      await client.renameThread(id, { name });
    },
    async archive(id) {
      await client.archiveThread(id, {});
    },
    async restore(id) {
      await client.unarchiveThread(id, {});
    },
  };
}
