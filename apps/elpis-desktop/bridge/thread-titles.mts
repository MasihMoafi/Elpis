import { isAgentRun, agentParentId } from "../lib/agent-runs.mts";
import { bridgedProviderOf } from "../lib/bridged-models.mts";
import { askBackground, backgroundConfig } from "./side-turn.mts";
import type { DesktopClient } from "./client.mts";

type TitleEvent = {
  method?: string;
  params?: {
    threadId?: unknown;
    item?: { type?: string; content?: { type?: string; text?: string }[] };
    [key: string]: unknown;
  };
};

// A chat is named when it starts, as the Elpis TUI names it (codex-rs/tui/src/app/thread_title.rs and the trigger in
// tui/src/app/thread_routing.rs): its first user message, in a hidden read-only side turn, saved only while it has no name.
const TITLE_MAX_CHARS = 36,
  TITLE_MODEL = "gpt-5.6-luna",
  PROMPT_MAX_BYTES = 960,
  TIMEOUT_MS = 30000;
const PROMPT_REQUEST_BEGIN = "## My request for Codex:";
export const TITLE_INSTRUCTIONS =
  `Name this chat with one distinctive topic word of at most ${TITLE_MAX_CHARS} characters. ` +
  "Prefer the specific feature or issue, such as scrolling or invoices. Avoid the project name alone. Use the user's language. " +
  "Preserve proper names and identifiers. Otherwise use lowercase. No spaces, quotes, markdown or trailing punctuation. Do not answer the request.";
const TITLE_SCHEMA = {
  type: "object",
  properties: { title: { type: "string", minLength: 1, maxLength: TITLE_MAX_CHARS, pattern: "^\\S+$" } },
  required: ["title"],
  additionalProperties: false,
};

/** The request part of a message an IDE wrapped in context (tui/src/ide_context/prompt.rs). */
const request = (text: string) => {
  const at = text.lastIndexOf(PROMPT_REQUEST_BEGIN);
  return at < 0 ? text : text.slice(at + PROMPT_REQUEST_BEGIN.length).trim();
};
/** The instructions and the user's message, cut to 960 bytes without splitting a character. */
export function titlePrompt(userMessage: string) {
  const prefix = `${TITLE_INSTRUCTIONS}\n\nUser prompt:\n`;
  let room = PROMPT_MAX_BYTES - Buffer.byteLength(prefix),
    kept = "";
  for (const character of userMessage.trim()) {
    room -= Buffer.byteLength(character);
    if (room < 0) break;
    kept += character;
  }
  return `${prefix}${kept}`;
}
/** Providers may ignore the schema. Never turn a sentence into an arbitrary first word. */
function parseTitle(response: string) {
  if (!response.trimStart().startsWith("{")) return null;
  let answer;
  try {
    answer = JSON.parse(response);
  } catch {
    return null;
  }
  if (!answer || typeof answer.title !== "string" || Object.keys(answer).length !== 1) return null;
  const title = answer.title
    .trim()
    .replace(/^["'`“”‘’]+|["'`“”‘’]+$/g, "")
    .replace(/[.?!]+$/, "")
    .trim();
  return title && !/\s/u.test(title) && /[\p{L}\p{N}]/u.test(title) && Array.from(title).length <= TITLE_MAX_CHARS
    ? title
    : null;
}

/** Follow engine events (`event`) to name user-created chats when their first message arrives. */
export function createThreadTitles(client: DesktopClient) {
  const pending = new Map<string, { cancelled: boolean }>();
  async function generate(id: string, message: string, ticket: { cancelled: boolean }) {
    const chat = await client.readThreadMetadata(id);
    if (chat.name?.trim() || isAgentRun(chat) || agentParentId(chat as Parameters<typeof agentParentId>[0])) return;
    // A bridged chat can still report the engine's subscription provider. Keep its
    // normal message preview rather than billing a separate subscription turn.
    if (
      bridgedProviderOf(chat.model)?.id === "openai-credits" ||
      chat.modelProvider === "openai-credits" ||
      chat.modelProvider === "elpis-credits-metadata"
    ) return;
    const catalog = await client.models().catch(() => ({ data: [] }));
    const luna = catalog.data?.some(model => model.model === TITLE_MODEL);
    const servers = await client
      .sideRpc("config/read", { includeLayers: false, ...(chat.cwd ? { cwd: chat.cwd } : {}) })
      .then(
        read => (read as { config?: { mcp_servers?: Record<string, unknown> } } | null)?.config?.mcp_servers ?? {},
        () => null,
      );
    if (servers === null) return; // as the TUI, fail closed when the MCP servers to switch off are unknown
    const answer = await askBackground(client, {
      prompt: titlePrompt(message),
      schema: TITLE_SCHEMA,
      cwd: chat.cwd,
      permissions: ":read-only",
      model: luna ? { model: TITLE_MODEL, provider: "openai" } : { model: chat.model, provider: chat.modelProvider },
      effort: luna ? "low" : undefined,
      timeoutMs: TIMEOUT_MS,
      failed: "Elpis could not name the chat",
      late: "Elpis did not name the chat in time",
      config: backgroundConfig(servers),
    });
    const title = parseTitle(answer);
    if (!title || ticket.cancelled) return;
    // The chat's own name wins over an automatic one.
    if ((await client.readThreadMetadata(id)).name?.trim() || ticket.cancelled) return;
    await client.renameThread(id, { name: title });
  }
  return {
    /** Returns the title work it started, if any, so a caller may wait for it. */
    event({ method, params }: TitleEvent = {}) {
      const id = params?.threadId;
      if (typeof id !== "string") return;
      if (method === "thread/name/updated") {
        const ticket = pending.get(id);
        if (ticket) {
          ticket.cancelled = true;
          pending.delete(id);
        }
        return;
      }
      if (method !== "item/completed" || params?.item?.type !== "userMessage" || pending.has(id)) return;
      const message = (params?.item?.content ?? [])
        .filter(part => part?.type === "text" && typeof part.text === "string")
        .map(part => request(part.text!))
        .join(" ");
      if (!message.trim()) return;
      const ticket = { cancelled: false };
      pending.set(id, ticket);
      return generate(id, message, ticket)
        .catch(() => {})
        .finally(() => {
          if (pending.get(id) === ticket) pending.delete(id);
        });
    },
  };
}
