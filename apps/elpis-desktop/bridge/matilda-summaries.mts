import { summaryKey, isChatSummary } from "../lib/matilda-summary.mts";
import { chatOrigin, publicChatPreview } from "../lib/love-activity.ts";
import { object, threadId } from "./validate.mts";
import type { ChatWorkspace } from "./router/chats.mts";

type Chat = {
  id: string;
  source?: unknown;
  threadSource?: unknown;
  name?: string | null | undefined;
  cwd?: string | null | undefined;
  preview?: string | null | undefined;
  archived?: boolean | undefined;
  ephemeral?: unknown;
  parentThreadId?: string | null | undefined;
  forkedFromId?: unknown;
  desktopAccess?: { mode: string };
};

function saved(values: Record<string, string>) {
  const data: unknown = JSON.parse(values[summaryKey] ?? "{}");
  if (!data || typeof data !== "object" || Array.isArray(data)) throw Error("Invalid saved chat summaries.");
  const summaries: Record<string, string> = {};
  for (const [id, label] of Object.entries(data)) {
    if (!isChatSummary(label)) throw Error("Invalid saved chat summary.");
    summaries[threadId(id)] = label;
  }
  return summaries;
}

export function matildaSummaries(options: {
  workspace: ChatWorkspace | undefined;
  companion: () => Promise<string | null>;
  outreach: () => Promise<string | null>;
  list: (cursor?: string) => Promise<{ data: Chat[]; nextCursor?: string | null | undefined }>;
  read: (id: string) => Promise<Chat>;
  hidden: (chats: Chat[]) => Promise<Set<string>>;
}) {
  return async (owner: string, _name: string, raw: unknown) => {
    const { workspace } = options;
    if (!workspace || await options.companion() !== owner) throw Error("Only Matilda can manage sidebar summaries.");
    const args = object(raw, ["id", "summary", "cursor"]);
    if (!args || typeof args !== "object") throw Error("Invalid summary request.");
    const id = "id" in args ? threadId(args.id) : null;
    const label = "summary" in args ? args.summary : undefined;
    const cursor = "cursor" in args ? args.cursor : undefined;
    if (id ? !isChatSummary(label) || cursor !== undefined : label !== undefined || (cursor !== undefined && typeof cursor !== "string"))
      throw Error("Use one plain line of at most five words and forty characters.");
    const page = id ? { data: [await options.read(id)], nextCursor: null }
      : await options.list(typeof cursor === "string" ? cursor : undefined);
    const outreach = await options.outreach();
    const hidden = await options.hidden(page.data);
    const { values, revision } = workspace.snapshot();
    if (!values || revision === undefined) throw Error("Sidebar settings unavailable.");
    const preferences: unknown = JSON.parse(values["elpis-preferences-v1"] ?? "{}");
    const names = preferences && typeof preferences === "object" && "loveChatCharacters" in preferences
      ? preferences.loveChatCharacters : undefined;
    const characters: unknown = JSON.parse(typeof names === "string" && names ? names : "{}");
    if (!characters || typeof characters !== "object") throw Error("Private chat settings unavailable.");
    const summaries = saved(values);
    const chats = page.data.flatMap(chat => {
      if (chat.id === owner || chat.id === outreach || hidden.has(chat.id) || Object.hasOwn(characters, chat.id) ||
        chat.archived || chat.ephemeral || chat.parentThreadId || chat.forkedFromId ||
        chat.desktopAccess?.mode !== "direct" || (chat.threadSource != null && chat.threadSource !== "user") ||
        (chat.source !== "vscode" && chat.source !== "cli" && chat.source !== "appServer")) return [];
      const context = { id: chat.id, name: chat.name ?? "", preview: chat.preview ?? "", cwd: chat.cwd ?? "" };
      const topic = publicChatPreview(context);
      if (chatOrigin(context) || !topic || /(?:\b(?:sk-|bearer |password|token|secret)|data:|https?:|\/home\/|@|<[^>]+>)/iu.test(topic)) return [];
      return [{ id: chat.id, topic: topic.slice(0, 160), summary: summaries[chat.id] }];
    });
    if (!id) return { chats, nextCursor: page.nextCursor, untrusted: true };
    if (chats[0]?.id !== id || !isChatSummary(label)) throw Error("Choose an ordinary user chat.");
    await workspace.patch({ key: summaryKey, baseRevision: revision, value: JSON.stringify({ ...summaries, [id]: label }) });
    return { id, summary: label };
  };
}
