/**
 * Main Session tools over his chats, so he can talk to the router instead of watching tabs: see what is running and
 * what waits for him, read a chat, write in one, start, stop, rename, archive and restore. No tool deletes a chat.
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import type { Chat, ChatPicture, Chats } from "../../chats.mts";
import { tool, type Tool } from "./tool.mts";

export interface ChatToolsHost {
  readonly chats: Chats;
  /** A chat the router itself runs in (its own conversation, its own Sessions): it never acts on these. */
  own(chat: Pick<Chat, "id" | "folder">): boolean;
  /** Why the chat tools are off right now; nothing when they may run. */
  refusal(): string | undefined;
  /** Pictures he attached in the Elpis chat, by the ids his messages show them under, ready to attach elsewhere. */
  pictures?: ((ids: string[], signal: AbortSignal) => Promise<ChatPicture[]>) | undefined;
}

/**
 * The host of the chat tools. The router's own chats are off limits: its conversation with him and the Sessions that
 * run in its home folder. Every chat is off limits while a Source that carries outside text is on, so a comment on
 * GitHub can never write in one of his chats.
 */
export function chatToolsHost(
  chats: Chats,
  router: { home: string; threadId: string },
  settings: () => { sources: Record<string, { enabled: boolean } | undefined> },
  pictures?: ChatToolsHost["pictures"],
): ChatToolsHost {
  const home = join(router.home, "router");
  return {
    chats,
    pictures,
    own: chat => chat.id === router.threadId || chat.folder === home,
    refusal: () =>
      Object.entries(settings().sources).some(([name, source]) => name !== "elpis-chat" && source?.enabled)
        ? "The chat tools are off while a Source that carries outside text is on, such as GitHub. He can turn it off in the router's settings."
        : undefined,
  };
}

const MESSAGE_CHARS = 2000;
/** How many chats one call may archive or restore. */
const BATCH = 50;
/** How many further pages a first listing reads to find chats that work or wait for him (1,000 chats). */
const SCAN_PAGES = 20;
const ORDER: Record<Chat["state"], number> = { "needs you": 0, working: 1, failed: 2, idle: 3 };
const ChatId = z.string().min(1).describe("The chat's id, copied from chats_list.");

function allowed(host: ChatToolsHost): void {
  const refusal = host.refusal();
  if (refusal) throw new Error(refusal);
}

/** Bind a rename to the inspected chat, even when titles repeat or the desktop has no update time. */
function renameCheck({ chat, messages }: Awaited<ReturnType<Chats["read"]>>): string {
  const snapshot = [chat.id, chat.title, chat.folder, chat.parentId, chat.archived, chat.updated, messages.at(-1)];
  return createHash("sha256").update(JSON.stringify(snapshot)).digest("hex").slice(0, 24);
}

async function readChat(host: ChatToolsHost, id: string, last: number) {
  allowed(host);
  const read = await host.chats.read(id, last);
  if (read.chat.id !== id) throw new Error("The returned chat does not match the requested id");
  return read;
}

/** The chat to act on, refused when it is one of the router's own. */
async function target(host: ChatToolsHost, id: string, rename?: { check: string | undefined }): Promise<Chat> {
  const read = await readChat(host, id, 1);
  const { chat } = read;
  if (host.own(chat)) throw new Error("This is the router's own chat; it does not act on itself");
  if (rename && rename.check !== renameCheck(read))
    throw new Error("Read the current chat with chats_read, verify its messages and use its matching rename_check.");
  return chat;
}

const Images = z
  .array(z.string().trim().min(1).max(100))
  .min(1)
  .max(10)
  .optional()
  .describe("Pictures from his messages to attach, each by the id inside its [image:<id>] mark.");

/** The pictures named, taken from his messages; nothing when none was named. */
async function attachments(host: ChatToolsHost, images: string[] | undefined, signal: AbortSignal) {
  if (!images) return undefined;
  if (!host.pictures) throw new Error("Pictures cannot be passed on here");
  return host.pictures(images, signal);
}

const clip = (text: string): string =>
  text.length > MESSAGE_CHARS ? `${text.slice(0, MESSAGE_CHARS)}… (${text.length - MESSAGE_CHARS} more characters)` : text;

/** His chats past the first page that are at work, failed or waiting for him, so the counts hold for all of them. */
async function busyBeyond(host: ChatToolsHost, have: Set<string>, cursor: string | undefined): Promise<Chat[]> {
  const busy: Chat[] = [];
  for (let pages = 0; cursor && pages < SCAN_PAGES; pages++) {
    const listed = await host.chats.list({ limit: BATCH, cursor });
    busy.push(...listed.chats.filter(chat => chat.state !== "idle" && !have.has(chat.id) && !host.own(chat)));
    cursor = listed.next;
  }
  return busy;
}
function listTool(host: ChatToolsHost): Tool {
  return tool({
    name: "chats_list",
    description:
      "His chats in Elpis with their state: needs you (waits for his approval or answer), working, failed " +
      "or idle. Those that need him come first, then working ones, then the most recent. Use it to answer " +
      "what is running, what waits for him, or to find a chat's id by its title.",
    schema: z
      .object({
        show: z.enum(["open", "archived"]).default("open").describe("open: the sidebar's chats; archived: the archive."),
        search: z.string().trim().max(200).optional().describe("Words from the chat's title or first message."),
        limit: z.number().int().min(1).max(50).default(20),
        cursor: z
          .string()
          .min(1)
          .optional()
          .describe("next_cursor of the page before, to read the next one; the pages together hold every chat."),
      })
      .strict(),
    execute: async ({ show, search, limit, cursor }) => {
      allowed(host);
      const archived = show === "archived";
      const listed = await host.chats.list({ archived, search, limit, cursor });
      const page = listed.chats.filter(chat => !host.own(chat));
      const next = listed.next ? { next_cursor: listed.next } : {};
      const byNeed = (a: Chat, b: Chat) =>
        ORDER[a.state] - ORDER[b.state] || (b.updated ?? "").localeCompare(a.updated ?? "");
      // Only the first page of all his open chats can say what needs him: a search or a later page is a part.
      if (archived || search || cursor) return { chats: page.sort(byNeed), ...next };
      // A chat that works or waits for him may sit far down the list by date: the rest is read for those.
      const chats = [...page, ...(await busyBeyond(host, new Set(page.map(chat => chat.id)), listed.next))].sort(byNeed);
      const count = (state: Chat["state"]) => chats.filter(chat => chat.state === state).length;
      return { needs_you: count("needs you"), working: count("working"), failed: count("failed"), chats, ...next };
    },
  });
}

function readTool(host: ChatToolsHost): Tool {
  return tool({
    name: "chats_read",
    description:
      "The last messages of one chat, oldest first: what he asked and what the agent answered. Use it to " +
      "say what a chat concluded or what it is waiting for.",
    schema: z.object({ chat: ChatId, last: z.number().int().min(1).max(30).default(6) }).strict(),
    execute: async ({ chat, last }) => {
      const read = await readChat(host, chat, last);
      return {
        chat: read.chat,
        rename_check: renameCheck(read),
        messages: read.messages.map(message => ({ ...message, text: clip(message.text) })),
      };
    },
  });
}

function sendTool(host: ChatToolsHost): Tool {
  return tool({
    name: "chats_send",
    description:
      "Write a message in one of his chats, as he would: it starts that chat's next turn. Use it only when " +
      "he asks you to tell or ask a chat something; pass his request in his own words, with any picture he " +
      "attached for it in images.",
    schema: z.object({ chat: ChatId, text: z.string().trim().min(1).max(8000), images: Images }).strict(),
    execute: async ({ chat, text, images }, signal) => {
      const found = await target(host, chat);
      const pictures = await attachments(host, images, signal);
      await host.chats.send(found.id, text, ...(pictures ? [pictures] : []));
      return { sent: true, chat: found.title, ...(pictures ? { pictures: pictures.length } : {}) };
    },
  });
}

function startTool(host: ChatToolsHost): Tool {
  return tool({
    name: "chats_start",
    description:
      "Start a new chat with a first message, when he asks for a new chat or a new agent. It runs on its " +
      "own; its result does not come back to you, so use orchestrator_route for work whose result he wants " +
      "here.",
    schema: z
      .object({
        text: z.string().trim().min(1).max(8000).describe("The first message, in his words."),
        name: z.string().trim().min(1).max(120).optional().describe("The chat's title."),
        folder: z.string().startsWith("/").optional().describe("The project folder to work in, as an absolute path."),
        model: z.string().trim().min(1).max(200).optional().describe("A model id he named; the default otherwise."),
        effort: z.string().trim().min(1).max(20).optional().describe("A thinking level he named."),
        images: Images,
      })
      .strict(),
    execute: async ({ images, ...input }, signal) => {
      allowed(host);
      const pictures = await attachments(host, images, signal);
      const chat = await host.chats.start({ ...input, ...(pictures ? { pictures } : {}) });
      return { started: true, chat };
    },
  });
}

/**
 * Archives or restores several chats, each on its own: one the router may not touch, or one that fails, is named
 * with its reason and the others still go through.
 */
async function many(host: ChatToolsHost, ids: string[], action: "archive" | "restore") {
  // Said once, not once per chat.
  allowed(host);
  const done: string[] = [];
  const refused: { chat: string; why: string }[] = [];
  for (const id of [...new Set(ids)]) {
    try {
      const found = await target(host, id);
      if (action === "archive") await host.chats.archive(found.id);
      else await host.chats.restore(found.id);
      done.push(found.title);
    } catch (error) {
      refused.push({ chat: id, why: error instanceof Error ? error.message : String(error) });
    }
  }
  return { [action === "archive" ? "archived" : "restored"]: done.length, chats: done, refused };
}
function changeTool(host: ChatToolsHost): Tool {
  return tool({
    name: "chats_change",
    description:
      "Change one of his chats when he asks: stop its running turn, rename it, archive it (it leaves the " +
      "sidebar and can be restored) or restore it from the archive. To archive or restore many at once, as " +
      "when tidying, pass their ids in chats. File puts an unassigned chat in the existing project matching its folder. Nest places a task chat under its verified directing chat.",
    schema: z
      .object({
        chat: ChatId.optional(),
        chats: z
          .array(ChatId)
          .min(1)
          .max(BATCH)
          .optional()
          .describe(`Several chats at once, for archive and restore only, ${BATCH} at most.`),
        action: z.enum(["stop", "rename", "archive", "restore", "file", "nest"]),
        rename_check: z.string().optional().describe("Required for rename. Copy from chats_read after verifying the chat's messages."),
        parent: ChatId.optional().describe("The directing chat, for nest."),
        name: z.string().trim().min(1).max(120).optional().describe("The new title, for rename."),
      })
      .strict(),
    execute: async ({ chat, chats, action, name, parent, rename_check }) => {
      if (chats) {
        if (chat) throw new Error("Give chat or chats, not both");
        if (action !== "archive" && action !== "restore") throw new Error(`${action} takes one chat at a time`);
        return many(host, chats, action);
      }
      if (!chat) throw new Error("Give chat, the chat's id");
      if (action === "rename") {
        if (!name) throw new Error("rename needs name, the new title");
        const found = await target(host, chat, { check: rename_check });
        await host.chats.rename(found.id, name);
        return { renamed: true, from: found.title, to: name };
      }
      const found = await target(host, chat);
      if (action === "file") {
        if (!host.chats.file) throw Error("Project filing is unavailable in this workspace.");
        return { chat: found.title, project: await host.chats.file(found) };
      }
      if (action === "nest") {
        if (!parent || !host.chats.nest) throw Error("Nesting requires a directing chat and a desktop workspace.");
        const owner = await target(host, parent);
        await host.chats.nest(found, owner);
        return { chat: found.title, parent: owner.title };
      }
      if (action === "stop") await host.chats.stop(found.id);
      else if (action === "archive") await host.chats.archive(found.id);
      else await host.chats.restore(found.id);
      return { [action === "stop" ? "stopped" : action === "archive" ? "archived" : "restored"]: true, chat: found.title };
    },
  });
}

/** The chat tools of the main Session. */
export function chatTools(host: ChatToolsHost): Tool[] {
  return [listTool(host), readTool(host), sendTool(host), startTool(host), changeTool(host)];
}
