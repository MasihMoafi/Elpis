import { ScheduledInputs } from "./scheduled-inputs.mts";
import { InboxTurns } from "./session-mail.mts";
import type { ArchiveHistory } from "./client-archive-history.mts";
import type { CustomizePage } from "./customize-page.mts";
import type { MessageVersions } from "./message-versions.mts";
import type { RewindHistory } from "./rewind-history.mts";
import type { RewindSnapshots } from "./rewind-snapshots.mts";
import type { SpawnLinks } from "./spawn-links.mts";
import type { createGithubConnector } from "./github-connector.mts";
import type { createWorkflowHistory, createWorkflowRuns } from "./workflow-acp.mts";
import type { ElpisChatHistory } from "./router/sources/elpis-chat-history.mts";
import type { RpcResponse } from "./client-wire.mts";
import type { ElicitationParams } from "../lib/approvals.ts";
import type {
  restoredTokenUsage,
  rolloutShares,
  rolloutTurnModels,
  smartPruneSnapshot,
  tokenUsageSnapshot,
} from "./elpis-features.mts";
import { BoundedCache } from "./bounded-cache.mts";
import type { DesktopTurnOrigin } from "./client-turn-origin.mts";

type PendingRpc = {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
  method: string;
  reading: boolean;
};
export type ApprovalParams = ElicitationParams & {
  threadId?: unknown;
  turnId?: unknown;
  permissions?: unknown;
  questions?: { id: string }[] | undefined;
  availableDecisions?: unknown[] | undefined;
  [key: string]: unknown;
};
type Approval = {
  id: string;
  wireId: unknown;
  method: string;
  params: ApprovalParams;
  supported: boolean;
  ownerThreadId: unknown;
  thread?: unknown;
};
type Cached<T> = { key: string; value: T };

export type ClientSocket = {
  on(event: string, handler: (...args: unknown[]) => void): unknown;
  send(value: string): void;
  close(): void;
  terminate?(): void;
};

export type BrowserConfig = {
  forSession?: ((id: string) => Record<string, unknown>) | undefined;
  close?: ((id: string) => void) | undefined;
  bind?: ((session: string, id: string) => void) | undefined;
  [key: string]: unknown;
};

export type ClientStateOptions = {
  profileHome: string;
  chatHistory: ElpisChatHistory;
  socket: ClientSocket;
  openSocket: (() => Promise<ClientSocket>) | undefined;
  browserConfig: BrowserConfig | undefined;
  archiveHistory: ArchiveHistory;
  spawnLinks: SpawnLinks;
  rewindSnapshots: RewindSnapshots;
  rewindHistory: RewindHistory;
  versions: MessageVersions;
  githubConnector: ReturnType<typeof createGithubConnector>;
  customize: CustomizePage;
  workflowRuns: ReturnType<typeof createWorkflowRuns>;
  workflowHistory: ReturnType<typeof createWorkflowHistory>;
  reportAttempts: number;
  reportRetryMs: number;
  retryDelay: number;
  settingsConfirmMs: number;
  appHome: string;
};

// Per-client state shared by the bridge's feature modules.
export interface ClientState extends ClientStateOptions {}
export class ClientState {
  readonly scheduledInputs = new ScheduledInputs();
  readonly inbox: InboxTurns;
  constructor(options: ClientStateOptions) {
    this.inbox = new InboxTurns(options.profileHome);
    this.profileHome = options.profileHome;
    this.chatHistory = options.chatHistory;
    this.socket = options.socket;
    this.openSocket = options.openSocket;
    this.browserConfig = options.browserConfig;
    this.archiveHistory = options.archiveHistory;
    this.spawnLinks = options.spawnLinks;
    this.rewindSnapshots = options.rewindSnapshots;
    this.rewindHistory = options.rewindHistory;
    this.versions = options.versions;
    this.githubConnector = options.githubConnector;
    this.customize = options.customize;
    this.workflowRuns = options.workflowRuns;
    this.workflowHistory = options.workflowHistory;
    this.reportAttempts = options.reportAttempts;
    this.reportRetryMs = options.reportRetryMs;
    this.retryDelay = options.retryDelay;
    this.settingsConfirmMs = options.settingsConfirmMs;
    this.appHome = options.appHome;
  }
  pending = new Map<string | number, PendingRpc>();
  localAccount: Promise<RpcResponse<"account/read">> | null = null;
  owned = new Set<unknown>();
  readonly desktopTurns = new Map<unknown, DesktopTurnOrigin>();
  known = new Set<unknown>();
  models = new Set<unknown>();
  historyOnly = new Set<unknown>();
  catalog: {
    result: Promise<{ data: { model: string; serviceTiers?: { id: string }[] }[] }>;
    refreshing: boolean;
  } | null = null;
  claudeAccountsKey: string | undefined;
  approvals = new Map<unknown, Approval>();
  mutating = new Set<unknown>();
  releaseAfterMutation = new Map<unknown, () => void>();
  mutationWaiters = new Map<unknown, (() => void)[]>();
  closed = false;
  ready = false;
  attaching = new Map<unknown, Promise<{ thread: RpcResponse<"thread/read">["thread"]; followingLive?: boolean }>>();
  context: Map<
    unknown,
    { tokenUsage?: ReturnType<typeof tokenUsageSnapshot>; tokenUsageReceivedAt?: number; smartPrune?: ReturnType<typeof smartPruneSnapshot> }
  > = new BoundedCache(64);
  restored: Map<unknown, Cached<Awaited<ReturnType<typeof restoredTokenUsage>>>> = new BoundedCache(16);
  shares: Map<unknown, Cached<Awaited<ReturnType<typeof rolloutShares>>>> = new BoundedCache(16);
  turnModels: Map<unknown, Cached<Awaited<ReturnType<typeof rolloutTurnModels>>>> = new BoundedCache(16);
  readonly delegationContexts = new BoundedCache<unknown, { revision: string; model: unknown; effort: unknown }>(64);
  liveTurnModels = new Map<string, string>();
  side = new Set<unknown>();
  sideChats = new Map<
    unknown,
    { turnId: string | null | undefined; starting: boolean; pending: Promise<unknown> | null; closing: boolean }
  >();
  interviewThreads = new Set<unknown>();
  workflowTitles = new Map<unknown, { source: string; title: string; rootThreadId: string }>();
  workflowLookups = new Map<unknown, Promise<RpcResponse<"workGraph/list"> | null>>();
  endedNodes = new Set<unknown>();
  opened: string | null = null;
  checkingApprovals = new Map<unknown, object>();
  settingsWaiters = new Map<unknown, Set<(settings: unknown) => void>>();
  mcpOauth = new Map<string, { started: number; loginId?: string; url?: string;
    state: "starting" | "pending" | "completed" | "failed"; early: { loginId: string; success: boolean }[] }>();
  turnRevisions = new Map<unknown, number>();
  mediaPages = new Map<string, ReturnType<typeof import("./client-thread-read.mts").internal_itemsPage>>();
  disposed = false;
  reconnecting = false;
  retryTimer: ReturnType<typeof setTimeout> | undefined;
  retryAttempt = 0;
  connectionError: string | null = null;
  warmSpeech: {
    chatId: string;
    speech: Promise<{ id: string; voice: unknown }>;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;
}
