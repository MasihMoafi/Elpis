import { publicChatPreview } from "./love-activity.ts";
import { agentParentId, agentSpawn, hasAgentSource, recordedAgentName, taskFromPath } from "./agent-runs.mts";
import { BRIDGED_PROVIDERS as SUBSCRIPTIONS, bridgedProviderOf as subscriptionOf } from "./bridged-models.mts";
import { errorText } from "./error-text.mts";
export { isAgentRun, AGENT_RUN_NOTICE, taskFromPath } from "./agent-runs.mts";
export { SUBSCRIPTIONS, subscriptionOf };
export type Thread = {
  motherAgent?: boolean;
  previousElpisChatId?: string;
  id: string;
  cwd?: string;
  name?: string | null;
  workflowTaskTitle?: string;
  preview?: string;
  model?: string | null;
  modelProvider?: string | undefined;
  reasoningEffort?: string | null;
  serviceTier?: string | null;
  parentThreadId?: string | null;
  forkedFromId?: string | null;
  updatedAt?: number;
  recencyAt?: number;
  createdAt?: number;
  archivedAt?: number | null;
  archiveReason?: string;
  agentNickname?: string | null;
  agentRole?: string | null;
  canAcceptDirectInput?: boolean | null;
  source?: string | { subAgent?: unknown; subagent?: unknown; custom?: string };
  status?: { type: string; activeFlags?: string[] } | undefined;
  desktopAccess?: { writable: boolean; mode?: "direct" | "continue" | "unavailable"; canContinue?: boolean; reason: string | null };
};
export type Item = {
  id: string;
  type: string;
  text?: string;
  content?: { type: string; text?: string }[];
  command?: string;
  aggregatedOutput?: string;
  [key: string]: unknown;
};
/** Renderer-only previews. Once decoded, the images live in item.content and files is empty. */
export type PendingImages = {
  files: readonly File[];
  state: "preparing" | "sending" | "failed";
  unconfirmed?: boolean;
  error?: string;
  retry?: () => void;
};
export type Entry = {
  turnId: string;
  item: Item;
  model?: string;
  startedAtMs?: number;
  completedAtMs?: number;
  clientKey?: string;
  clientTurnKey?: string;
  clientPending?: boolean;
  canDraftPending?: boolean;
  pendingImages?: PendingImages;
};
/** Where the bridge serves an entry's recorded pictures and sounds (`/<index>` after it); it serves only what the
 * chat's record holds. */
export const mediaUrl = (threadId: string, entry: Entry) =>
  `/api/threads/${encodeURIComponent(threadId)}/turns/${encodeURIComponent(entry.turnId)}/items/${encodeURIComponent(entry.item.id)}/media`;
export type Model = {
  id: string;
  model: string;
  displayName: string;
  description?: string;
  inputModalities?: string[];
  supportedReasoningEfforts?: { reasoningEffort: string; description?: string }[];
  defaultReasoningEffort?: string;
  serviceTiers?: { id: string; name: string; description?: string }[];
  additionalSpeedTiers?: string[];
  defaultServiceTier?: string | null;
};
export type PermissionRequirements = {
  allowedApprovalPolicies?: string[] | null;
  allowedApprovalsReviewers?: string[] | null;
  allowedSandboxModes?: string[] | null;
  allowedPermissionProfiles?: Record<string, boolean> | null;
};
export type ProviderSettings = {
  version?: string | null;
  main: { model: string | null; provider: string | null };
  providers: { id: string; displayName: string; needsKey?: boolean }[];
  options?: { defaultPermissions: string | null; serviceTier?: string | null; reasoningEffort?: string | null };
  managed?: PermissionRequirements & { modelProvider: string | null };
};
export type Approval = {
  id: string;
  ownerThreadId: string;
  thread?: Thread;
  method: string;
  supported?: boolean;
  params: import("./approvals").ElicitationParams & {
    permissions?: import("./approvals").RequestPermissionProfile;
    cwd?: string;
    availableDecisions?: unknown[];
    threadId?: string;
    turnId?: string;
    command?: string;
    reason?: string;
    changes?: unknown;
    questions?: {
      id: string;
      header: string;
      question: string;
      isOther?: boolean;
      isSecret?: boolean;
      options?: { label: string; description?: string }[] | null;
    }[];
  };
};
/** The error for a reply that is not what the app asked for (an older bridge, a proxy's page). A view checks the part it
 * reads and throws this, so it shows the failure in its own place instead of drawing from missing data. */
export const unreadable = (what: string) =>
  new Error(`Elpis sent a reply the app could not read (${what}). Update Elpis and try again.`);
/** Every bridge reply is a JSON object; anything else is refused before a view can read from it. */
const isObject = (value: unknown): value is object =>
  typeof value === "object" && value !== null && !Array.isArray(value);
class RequestError extends Error {
  readonly status: number;
  readonly refused: boolean;
  constructor(message: string, status: number, refused = false) {
    super(message);
    this.status = status;
    this.refused = refused;
  }
}
class SessionError extends Error {
  readonly retryable: boolean;
  constructor(message: string, retryable: boolean) {
    super(message);
    this.retryable = retryable;
  }
}
export const expiredReading = (error: unknown) =>
  error instanceof RequestError && error.status === 409 && error.message === "This Read aloud session has ended.";
export const goneChat = (error: unknown) => error instanceof RequestError && error.status === 410;
export const unconfirmedDelivery = (error: unknown) => error instanceof RequestError && error.status === 0;
export const retryableSessionError = (error: unknown) => error instanceof SessionError && error.retryable;
export const retryableReadError = (error: unknown) => retryableSessionError(error) ||
  (error instanceof RequestError && !error.refused && (error.status === 0 || error.status === 408 || error.status === 429 || error.status >= 500));
async function call<T>(path: string, body?: unknown, signal?: AbortSignal, writeKey?: string): Promise<T> {
  let response: Response;
  try {
    response = await fetch(
      `/api${path}`,
      body === undefined
        ? { cache: "no-store", ...(signal ? { signal } : {}) }
        : {
            method: "POST",
            headers: { "Content-Type": "application/json", ...(writeKey && { "Idempotency-Key": writeKey }) },
            body: JSON.stringify(body),
            ...(signal ? { signal } : {}),
          },
    );
  } catch {
    throw new RequestError("Could not reach Elpis. Check the connection and try again.", 0);
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail =
      typeof result?.error?.message === "string"
        ? result.error.message
        : typeof result?.error === "string"
          ? result.error
          : "";
    const unsupported = /^(?:-32601$|Elpis rejected the operation \(-32601\))/.test(detail.trim());
    const fallback = unsupported
      ? "This action is unavailable in the connected Elpis runtime. Update Elpis and try again."
      : response.status >= 500
        ? "Elpis is temporarily unavailable. Try again in a moment."
        : "Elpis could not complete this action. Try again.";
    const message =
      detail.trim() && !/^-?\d+$/.test(detail.trim()) && !/^Elpis rejected the operation \([^)]+\)/.test(detail.trim())
        ? detail
        : fallback;
    const code = typeof result?.code === "string" && /^ELPIS_[A-Z_]{1,64}$/.test(result.code) ? result.code : "";
    const requestId =
      typeof result?.requestId === "string" && /^[a-f0-9-]{36}$/.test(result.requestId) ? result.requestId : "";
    // The code and request ID stay on the message for the app's own checks (refusedOffline in components/use-workspace-controller.tsx); every notice shows
    // it through plainMessage (lib/use-workspace-notices.ts), without them (6 Nov, Masih: "I don't like to see such errors").
    throw new RequestError(
      `${message}${code ? ` (${code}${requestId ? `; request ${requestId}` : ""})` : ""}`,
      response.status,
      // The bridge translates invalid requests and unsupported methods to 502/503.
      // Neither becomes valid just because the transport reconnected.
      result?.runtimeCode === -32600 || result?.runtimeCode === -32601 || result?.runtimeCode === -32602,
    );
  }
  if (!isObject(result)) throw unreadable(path.split("?")[0] ?? path);
  return result as T;
}
/** Keep the original launch token until its exchange succeeds. Only mounted initialization retries a transient
 * failure; all other callers share that exchange, and a refused action is never sent or replayed. */
const token = typeof location === "undefined" ? null : new URLSearchParams(location.hash.slice(1)).get("token");
let mayRetrySession = false;
function exchangeSession(): Promise<void> {
  const pending = token
    ? call("/session", { token })
        .then(() => history.replaceState(null, "", location.pathname + location.search))
        .catch(error => {
          const status = error instanceof RequestError ? error.status : undefined;
          mayRetrySession = retryableReadError(error);
          throw new SessionError(
            status === 401 || status === 403
              ? "Could not sign in to Elpis. Reopen this window to refresh its connection token."
              : errorText(error),
            mayRetrySession,
          );
        })
    : Promise.resolve();
  pending.catch(() => {}); // Initialization owns reporting; do not create an unhandled rejection before it mounts.
  return pending;
}
let session = exchangeSession();
export function sessionReady(retry = false) {
  if (retry && mayRetrySession) {
    mayRetrySession = false;
    session = exchangeSession();
  }
  return session;
}
/** Resolves true once this window has signed in, waiting through the exchanges initialization retries without sending
 * anything itself; false once `live()` turns false. Views that load on their own wait for it, so nothing is read or
 * subscribed before sign-in and a refused token is reported once, by the page's banner. */
export async function signedIn(live: () => boolean) {
  while (live()) {
    try {
      await sessionReady();
      return true;
    } catch {
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }
  return false;
}
/** The bridge refuses a second action on one chat while another runs, and refuses it before doing anything, so asking again a
 * moment later is safe. A send that overlaps another action on the chat (22 Oct: annotating a page, then Enter) waits for it. */
const BUSY = /Another operation on this conversation is pending/,
  BUSY_RETRIES = 5,
  BUSY_WAIT_MS = 150;
export const DICTATION_CHANGED = "elpis:dictation-changed";
export async function api<T>(
  path: string, body?: unknown, signal?: AbortSignal, options?: { deduplicate: boolean },
): Promise<T> {
  await sessionReady();
  for (let attempt = 0; ; attempt++) {
    try {
      // The browser can retransmit a single fetch. An explicit retry after a busy response is a new attempt.
      const result = await call<T>(path, body, signal, options?.deduplicate ? crypto.randomUUID() : undefined);
      if (path === "/mcp" && body && typeof body === "object" && "name" in body && body.name === "whispertype")
        window.dispatchEvent(new Event(DICTATION_CHANGED));
      return result;
    } catch (error) {
      if (attempt >= BUSY_RETRIES || signal?.aborted || !(error instanceof Error) || !BUSY.test(error.message))
        throw error;
      await new Promise(resolve => setTimeout(resolve, BUSY_WAIT_MS));
    }
  }
}
/** The task a parent gave a spawned agent, recorded as the last segment of its agent path. */
export function taskOf(thread: Thread) {
  const spawn = agentSpawn(thread.source);
  return taskFromPath(spawn?.agent_path ?? spawn?.agentPath);
}
/** How the terminal names a helper, "Plato [worker]" (tui/src/multi_agents.rs), so the app shows the same agent. */
export function agentLabel(thread: Thread): string {
  const nickname = thread.agentNickname?.trim(),
    role = thread.agentRole?.trim();
  return nickname && role ? `${nickname} [${role}]` : nickname || (role ? `[${role}]` : "");
}
/** Use recorded task metadata before an agent's instruction preamble; an unnamed helper leads with its agent label. */
export function title(thread: Thread) {
  if (isAgent(thread)) {
    let named = recordedAgentName(thread) ?? "";
    const label = agentLabel(thread);
    for (const known of new Set([thread.agentNickname?.trim(), label])) {
      if (!known) continue;
      if (named === known) named = "";
      if (named.startsWith(`${known} · `)) named = named.slice(known.length + 3);
      if (named.endsWith(` · ${known}`)) named = named.slice(0, -known.length - 3);
    }
    const task = thread.workflowTaskTitle?.trim() || named || taskOf(thread);
    if (task) return label ? `${task} · ${label}` : task;
    if (label) return label;
    return `Untitled agent · ${thread.id.slice(-8)}`;
  } else {
    const named = thread.name?.trim();
    if (named) return named;
    if (thread.workflowTaskTitle?.trim()) return thread.workflowTaskTitle.trim();
  }
  const preview = publicChatPreview(thread).split(/\r?\n/)[0]?.slice(0, 80);
  return preview || "Untitled conversation";
}

export const isAgent = (thread: Thread) => !!agentParentId(thread) || hasAgentSource(thread.source);

const providerNames: Record<string, string> = {
  openai: "OpenAI",
  lmstudio: "LM Studio",
  ollama: "Ollama",
  openrouter: "OpenRouter",
  anthropic: "Anthropic API",
  "anthropic-credits": "Anthropic credits",
  "google-gemini": "Google Gemini",
  "amazon-bedrock": "Amazon Bedrock",
  "amazon-bedrock-runtime": "Amazon Bedrock Runtime",
};
export function providerLabel(
  model: string | null | undefined,
  provider: string | null | undefined,
  providers: ProviderSettings["providers"] = [],
) {
  const subscription = subscriptionOf(model);
  if (subscription) return subscription.label;
  if (!provider) return "";
  const saved = providers.find(item => item.id === provider)?.displayName?.trim();
  const name = providerNames[provider];
  if (name) return name;
  if (!saved) return provider;
  const sameNames = providers
    .filter(item => item.displayName?.trim() === saved)
    .sort((a, b) => a.id.localeCompare(b.id));
  return sameNames.length > 1 ? `${saved} (${sameNames.findIndex(item => item.id === provider) + 1})` : saved;
}
/** A subscription model's name without the route its bridge appends, since the provider is shown beside it. */
export const modelName = (name: string) => name.replace(/\s*\((Claude subscription|Antigravity)\)$/, "");
export function modelLabel(model: string | null | undefined, models: Model[] = []) {
  if (!model) return "Model not reported";
  return modelName(models.find(item => item.model === model)?.displayName || model);
}
export function agentModelLabel(thread: Thread, models: Model[]) {
  return thread.model ? [modelLabel(thread.model, models), thread.reasoningEffort].filter(Boolean).join(" · ") : "";
}

const firstLine = (value: unknown) =>
  typeof value === "string"
    ? (value.replace(/[`*]+/g, "").trim().split("\n")[0] ?? "").replace(/^[#>\s-]+/, "").slice(0, 120)
    : "";
/** One line saying what an agent is doing, from the native item it just started or finished. */
export function activityOf(method: string, params: Record<string, unknown>): string | null {
  const item = (params.item ?? {}) as Record<string, unknown>;
  if (method === "item/agentMessage/delta") return null;
  if (method === "turn/started") return "Thinking…";
  if (method !== "item/started" && method !== "item/completed") return null;
  const done = method === "item/completed";
  switch (item.type) {
    case "commandExecution":
      return `${done ? "Ran" : "Running"}: ${firstLine(item.command)}`;
    case "mcpToolCall":
      return `${done ? "Used" : "Using"} ${[item.server, item.tool].filter(Boolean).join(".")}`;
    case "dynamicToolCall":
      return `${done ? "Used" : "Using"} ${firstLine(item.tool) || "a tool"}`;
    case "fileChange":
      return `${done ? "Changed" : "Changing"} ${Array.isArray(item.changes) ? item.changes.length : ""} file${Array.isArray(item.changes) && item.changes.length === 1 ? "" : "s"}`;
    case "collabAgentToolCall":
      if (done) return "Agent activity ended";
      if (item.tool === "wait" || item.tool === "wait_agent") return "Waiting for agents";
      if (item.tool === "spawnAgent" || item.tool === "spawn_agent") return "Starting an agent";
      return "Using a tool";
    case "webSearch":
      return done ? "Search ended" : "Searching the web";
    case "reasoning":
      return done ? null : "Thinking…";
    case "agentMessage":
      return done ? `Said: ${firstLine(item.text)}` : "Writing…";
    default:
      return null;
  }
}

/** Where a new chat can run: the engine's provider, each subscription the bridge offers, and other configured providers.
 * Choice IDs are stable provider IDs (or subscription prefixes); an empty selection inherits the current default. */
export type ProviderChoice = {
  id: string;
  label: string;
  provider?: string;
  models: Model[];
  catalogVersion?: string | null;
  needsKey?: boolean;
};
/** Engine providers the model list leaves out: the local gpt-oss servers and Amazon Bedrock. */
const UNLISTED = new Set(["ollama", "lmstudio", "amazon-bedrock", "amazon-bedrock-runtime"]);
/** Where each connection sits in every list, by what Masih has: the OpenAI and subscription connections, then OpenRouter, then API-key providers; any other after them, by name. */
const ORDER = ["claude/", "openai", "openai-credits/", "agy/", "openrouter", "anthropic", "anthropic-credits", "google-gemini"];
const rank = (id: string) => {
  const index = ORDER.indexOf(id);
  return index < 0 ? ORDER.length : index;
};
/** Connections in list order. */
export const connectionOrder = <T extends { id: string; label: string }>(items: readonly T[]) =>
  [...items].sort((a, b) => rank(a.id) - rank(b.id) || a.label.localeCompare(b.label));
/** Whether a provider belongs in a list: Bedrock and the local servers appear only where already chosen. */
export const isListedProvider = (id: string) => !UNLISTED.has(id);
export function providerChoices(models: Model[], settings: ProviderSettings | null): ProviderChoice[] {
  const main = settings?.main.provider ?? null;
  const connection = (provider: string, id = provider): ProviderChoice => ({
    id,
    label: providerLabel(null, provider, settings?.providers),
    provider,
    models: [],
    ...(settings?.version !== undefined ? { catalogVersion: settings.version } : {}),
    ...(settings?.providers?.find(item => item.id === provider)?.needsKey ? { needsKey: true } : {}),
  });
  const others: ProviderChoice[] = [
    ...(settings?.managed?.modelProvider ? [] : SUBSCRIPTIONS).map(item => ({
      id: item.prefix,
      label: item.label,
      models: models.filter(model => model.model.startsWith(item.prefix)),
    })).filter(choice => choice.models.length),
    ...(settings?.providers ?? [])
      .filter(
        item =>
          item.id !== main &&
          !UNLISTED.has(item.id) &&
          !(settings?.managed?.modelProvider && settings.managed.modelProvider !== item.id),
      )
      .map(item => connection(item.id)),
    // ChatGPT when another connection is the default: its subscription models, listed by the engine (bridge/subscription-models.mts). Every
    // model menu builds from here, so Luna and Sol show in all of them (1 Nov: missing with the Anthropic credits default).
    ...(main &&
    main !== "openai" &&
    !(settings?.providers ?? []).some(item => item.id === "openai") &&
    !(settings?.managed?.modelProvider && settings.managed.modelProvider !== "openai")
      ? [connection("openai")]
      : []),
  ];
  return [
    // Defaults can change while model/list still belongs to the engine's startup provider.
    // API connections, including the default, get their own catalog and explicit route.
    // ChatGPT as the default too: its own live list, never the engine's startup catalog (2 Nov: started on the Anthropic
    // credits, the OpenAI tab listed Claude models).
    main && !UNLISTED.has(main)
      ? connection(main)
      : {
          id: main ?? "",
          label: providerLabel(null, main, settings?.providers) || "Configured provider",
          models: models.filter(model => !subscriptionOf(model.model)),
        },
    ...connectionOrder(others),
  ];
}
/** An unset selection inherits the default; a removed explicit connection never changes its route. */
export const choiceById = (choices: ProviderChoice[], id: string) =>
  choices.find(choice => choice.id === id) ?? (!id ? choices[0] : undefined);
/** The choice an existing chat runs under: its subscription, its own configured provider, or the engine. */
export function choiceOf(thread: Thread, choices: ProviderChoice[]) {
  const subscription = subscriptionOf(thread.model);
  return (
    choices.find(choice =>
      subscription
        ? choice.id === subscription.prefix
        : !!thread.modelProvider && (choice.id === thread.modelProvider || choice.provider === thread.modelProvider),
    ) ??
    (subscription
      ? { id: subscription.prefix, label: subscription.label, models: [] }
      : // Until provider settings arrive the engine's choice has no ID and stands for whatever provider the chat names.
        thread.modelProvider && choices[0]?.id !== ""
        ? {
            id: thread.modelProvider,
            provider: thread.modelProvider,
            label: providerLabel(thread.model, thread.modelProvider),
            models: [],
          }
        : choices[0])
  );
}
/** The provider a chat runs on, as the microphone needs it: a subscription by its model prefix, else the chat's own provider, else the engine's default (ChatGPT). */
export const chatProvider = (
  model: string | null | undefined,
  provider: string | null | undefined,
  main: string | null | undefined,
) => subscriptionOf(model)?.id ?? (provider || main || "openai");
const AGY_EFFORT_SUFFIX = /-(?:minimal|low|medium|high|xhigh|max)$/i;

/** Strips legacy trailing effort suffixes from `agy/` model IDs so older chats map to their grouped family entry. */
export const agyFamilyModel = (model: string) =>
  model.startsWith("agy/") ? model.replace(AGY_EFFORT_SUFFIX, "") : model;

export const findCatalogModel = (models: Model[], model: string | null | undefined) => {
  if (!model) return undefined;
  return (
    models.find(item => item.model === model) ??
    (model.startsWith("agy/") ? models.find(item => item.model === agyFamilyModel(model)) : undefined)
  );
};

export const effortsOf = (model: string | null | undefined, models: Model[]) =>
  findCatalogModel(models, model)?.supportedReasoningEfforts?.map(item => item.reasoningEffort) ?? [];
