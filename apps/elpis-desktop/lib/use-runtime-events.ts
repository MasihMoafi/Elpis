import { updateSkillSuggestions } from "@/lib/use-skill-suggestions";
import { useEffect, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { PermissionMode } from "@/components/composer-controls";
import {
  api,
  activityOf,
  goneChat,
  isAgentRun,
  retryableSessionError,
  retryableReadError,
  unreadable,
  sessionReady,
  type Entry,
  type Item,
  type Thread,
} from "@/lib/api";
import type { Op } from "./attention-state.cts";
import { readAttention, trackCompactions } from "@/lib/attention";
import { agentParentId } from "@/lib/agent-runs.mts";
import { agentUpdates } from "@/lib/agents";
import { accountUpdates } from "@/lib/account-events";
import { activeTab, type ChatTabs } from "@/lib/chat-tabs";
import { historyPath, type HistoryPage } from "@/lib/chat-history";
import { discoverConversations } from "@/lib/conversation-page";
import { errorText } from "@/lib/error-text.mts";
import { pauseQueuedDeliveries, sendQueuedFollowUp } from "@/lib/follow-ups";
import { HEART_REACTION, nativeHeartReaction } from "@/lib/heart-reactions";
import { CONTEXT_CHANGED, liveEventItemKey, mergeLiveItem, RETRYING, retryRecovered, runtimeErrorNotice } from "@/lib/live-events";
import { notifyApproval, notifyRuntimeEvent } from "@/lib/notifications";
import { reloadSettings } from "@/lib/settings-store";
import { childPages } from "@/lib/use-child-conversations";
import type { useConversationList } from "@/lib/use-conversation-list";
import type { useOpenConversation } from "@/lib/use-open-conversation";
import type { useRuntimeState } from "@/lib/use-runtime-state";
import type { useTranscriptHistory } from "@/lib/use-transcript-history";
import { without } from "@/lib/utils";
import { refusedOffline, type View, type WorkflowReplay } from "@/lib/workspace-types";

type Setter<T> = Dispatch<SetStateAction<T>>;
type Ref<T> = RefObject<T>;
type RuntimeEvents = {
  runtime: ReturnType<typeof useRuntimeState>;
  conversations: ReturnType<typeof useConversationList>;
  history: ReturnType<typeof useTranscriptHistory>;
  selectedRef: Ref<Thread | null>;
  displayedThreadIdRef: Ref<string | null>;
  request: Ref<number>;
  tabsRef: Ref<ChatTabs>;
  refreshModels: () => Promise<void>;
  setError: Setter<string>;
  initialRestoration: Ref<{ threadId: string; promise: Promise<void> } | null>;
  resumeLive: ReturnType<typeof useOpenConversation>["resumeLive"];
  restoredTabs: Ref<boolean>;
  loadThread: (thread: Thread) => Promise<void>;
  openThread: (thread: Thread) => Promise<void>;
  viewRef: Ref<View>;
  planTurns: Ref<Map<string, string>>;
  attentionOp: (op: Op) => void;
  setRewindActions: Setter<Record<string, "undo" | "redo" | undefined>>;
  setThreadModes: Setter<Record<string, PermissionMode>>;
  rewindSwitch: Ref<string | null>;
  removeThreads: (ids: Set<string>, permanent: boolean) => void;
  setEntries: Setter<Entry[]>;
  clearApprovalDraft: (id: string) => void;
};

export function useRuntimeEvents({
  history,
  conversations,
  runtime,
  selectedRef,
  displayedThreadIdRef,
  request,
  tabsRef,
  refreshModels,
  setError,
  initialRestoration,
  resumeLive,
  restoredTabs,
  loadThread,
  openThread,
  viewRef,
  planTurns,
  attentionOp,
  setRewindActions,
  setThreadModes,
  rewindSwitch,
  removeThreads,
  setEntries,
  clearApprovalDraft,
}: RuntimeEvents) {
  const { liveRevision, liveVersions, liveKeysAfter, applyHistoryPage, noteHistoryGap } = history;
  const { refreshThreads, hidden, threadsRef, settingsOf, patchThread, upsertThread, select, statusRevisions } = conversations;
  const {
    setConnected,
    setConnectionStatus,
    setApprovals,
    setAccountRefresh,
    turnRevisions,
    modeRevisions,
    setLiveError,
    setReady,
    setReplays,
    completedTurns,
    activeTurnsRef,
    setPlans,
    setActiveTurns,
    setRuntimeNotices,
    setFailedTurns,
    setStoppedTurns,
    setActivity,
  } = runtime;
  useEffect(() => {
    let disposed = false;
    let events: EventSource | undefined;
    let wasConnected = false;
    let receivedConnection = false;
    let readingInitialModels = false;
    const compactions = trackCompactions();
    const accounts = accountUpdates(() => setAccountRefresh(n => n + 1), () => void refreshModels());
    const discovery = discoverConversations(
      id => hidden.current.has(id) || threadsRef.current.some(thread => thread.id === id),
      refreshThreads,
    );
    // A follow-up and a queue-only message both arrive as "interacted".
    // Refresh only the receiver, even when it falls beyond the first page of children.
    const interactions = new Map<string, string>();
    const finishedAgents = new Set<string>();
    async function checkInteraction(parent: string, id: string, call: string) {
      if (!id || id === parent || hidden.current.has(id)) return;
      interactions.set(id, call);
      const revision = statusRevisions.current[id];
      try {
        for await (const page of childPages(parent)) {
          if (disposed || hidden.current.has(id) || interactions.get(id) !== call ||
              statusRevisions.current[id] !== revision) return;
          const child = page.data.find(thread => thread.id === id);
          if (child) {
            if (child.status?.type === "active") patchThread(id, { status: child.status }, child);
            return;
          }
        }
      } finally {
        if (interactions.get(id) === call) interactions.delete(id);
      }
    }
    const goalRevisions = new Map<string, number>();
    const blockedGoals = new Set(readAttention().blocked);
    function recordGoal(id: string, blocked: boolean) {
      if (blocked === blockedGoals.has(id)) return;
      if (blocked) blockedGoals.add(id);
      else blockedGoals.delete(id);
      attentionOp({ kind: "goal", id, blocked });
    }
    let recovery = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined,
      retryDelay = 500;
    function disconnected() {
      pauseQueuedDeliveries();
      readingInitialModels = false;
      accounts.cancel();
      discovery.cancel();
      interactions.clear();
      wasConnected = false;
      recovery++;
      setConnected(false);
      setConnectionStatus("Elpis is disconnected. Reconnecting to Elpis… Your draft is saved.");
      setApprovals([]);
    }
    async function reconnect() {
      const attempt = ++recovery,
        thread = selectedRef.current,
        requestId = request.current;
      const ids = new Set(tabsRef.current.tabs.flatMap(tab => (tab.threadId ? [tab.threadId] : [])));
      if (thread) ids.add(thread.id);
      const current = () => !disposed && attempt === recovery;
      // A goal may have resumed while this window was away. Only check known blockers,
      // and never let a slow read overwrite a newer goal event.
      for (const id of blockedGoals) {
        const revision = goalRevisions.get(id);
        void api<{ goal?: { status: string } | null }>(`/threads/${encodeURIComponent(id)}/goal`)
          .then(({ goal }) => {
            if (current() && goalRevisions.get(id) === revision && (goal === null || (goal?.status && goal.status !== "blocked")))
              recordGoal(id, false);
          })
          .catch(() => {}); // An unavailable goal is not proof of recovery.
      }
      // Reconcile the gap between the initial reads and subscribing, without holding up navigation.
      setAccountRefresh(value => value + 1);
      // The first connection often arrives while the startup read still occupies a browser connection.
      // A genuine disconnect invalidates that read. Account changes refresh independently.
      if (!readingInitialModels) void refreshModels();
      void refreshThreads().catch(error => {
        if (current()) setError(String(error));
      });
      void reloadSettings().catch(() => null);
      // A list page can omit open chats or fail; each tab still needs its own authoritative turn state.
      await Promise.all(
        [...ids].map(async id => {
          const open = () =>
            current() &&
            !hidden.current.has(id) &&
            (selectedRef.current?.id === id || tabsRef.current.tabs.some(tab => tab.threadId === id));
          // The initial restore survives effect restarts. Its own resume must finish before this chat's recovery read.
          const restoring = initialRestoration.current;
          if (restoring?.threadId === id) await restoring.promise;
          if (!open()) return;
          const historyRevision = liveRevision.current;
          const shown = () => open() && request.current === requestId && selectedRef.current?.id === id;
          // History and resume are independent: a refused history read must not leave a finished turn running.
          const history =
            thread?.id === id
              ? (async () => {
                  const result = await api<HistoryPage & { thread: Thread }>(historyPath(id));
                  if (result.thread?.id !== id || !Array.isArray(result.data)) throw unreadable("conversation");
                  if (shown()) {
                    applyHistoryPage(id, result, historyRevision, true);
                  }
                  return !result.data.length && !result.nextCursor;
                })()
              : Promise.resolve(false);
          const resume = resumeLive(id, open);
          const results = await Promise.allSettled([history, resume]);
          if (!open()) return;
          if (results.some(result => result.status === "rejected" && goneChat(result.reason))) {
            removeThreads(new Set([id]), false);
            return;
          }
          // A saved chat reads as empty until the resume has loaded it (see loadThread): read it again.
          if (results[0].status === "fulfilled" && results[0].value && results[1].status === "fulfilled" && shown()) {
            try {
              const again = await api<HistoryPage & { thread: Thread }>(historyPath(id));
              if (again.thread?.id !== id || !Array.isArray(again.data)) throw unreadable("conversation");
              if (shown()) applyHistoryPage(id, again, historyRevision, true);
            } catch (reason) {
              if (shown() && goneChat(reason)) return removeThreads(new Set([id]), false);
              results[0] = { status: "rejected", reason };
            }
          }
          if (!open() || (thread?.id === id && !shown())) return;
          const subscription = results[1];
          const failed = subscription.status === "rejected" ? subscription : results[0];
          if (failed.status === "rejected") {
            const resumeState = subscription.status === "fulfilled" ? "ready"
              : retryableReadError(subscription.reason) ? "retry" : "refused";
            setLiveError(previous => ({
              ...previous,
              [id]: { message: failed.reason instanceof Error ? failed.reason.message : String(failed.reason), resume: resumeState },
            }));
          } else {
            setLiveError(previous => without(previous, id));
          }
        }),
      );
    }
    async function initialize() {
      if (disposed) return;
      try {
        // Bind the restored chat and its draft before waiting for the connection. loadThread's API reads already
        // wait for sessionReady; an early edit must belong to this chat rather than be replaced after sign-in.
        // The chat of the shown tab comes back; without saved tabs, the last chat does.
        const launch = new URLSearchParams(location.search);
        const last = launch.has("session")
          ? launch.get("session")
          : restoredTabs.current
            ? activeTab(tabsRef.current)!.threadId
            : window.elpisDesktop?.storage?.getItem("elpis-last-chat");
        if (last && !selectedRef.current && request.current === 0) {
          initialRestoration.current = {
            threadId: last,
            promise: loadThread({
              id: last,
              ...(restoredTabs.current && activeTab(tabsRef.current)!.title
                ? { name: activeTab(tabsRef.current)!.title }
                : {}),
            } as Thread),
          };
        }
        await sessionReady(true);
        if (disposed) return;
        setReady(true);
        // No data read gates navigation or the live connection. A busy bridge fills each part as it arrives.
        void api<{ connected: boolean; emoji?: string[] }>("/health")
          .then(health => {
            if (disposed) return;
            if (health.emoji) window.dispatchEvent(new CustomEvent("elpis:emoji", { detail: health.emoji }));
            if (receivedConnection) return;
            setConnected(health.connected);
            if (!health.connected) setConnectionStatus("Elpis is disconnected. Waiting to reconnect…");
          })
          .catch(() => {
            if (!disposed && !receivedConnection) disconnected();
          });
        readingInitialModels = true;
        void refreshModels().finally(() => { readingInitialModels = false; });
        void refreshThreads().catch(error => {
          if (!disposed) setError(String(error));
        });
        void reloadSettings().catch(() => null);
        events = new EventSource("/api/events");
        // A scheduled workflow is due: the first window to claim it replays its board (Workflows' Scheduled view).
        events.addEventListener("automationWorkflow", event => {
          const replay = JSON.parse(event.data) as WorkflowReplay;
          void api<{ granted: boolean }>(`/automations/${replay.taskId}`, { action: "claim", token: replay.token })
            .then(result => {
              if (result.granted) setReplays(previous => [...previous, replay]);
            })
            .catch(() => {});
        });
        events.addEventListener("sideChat", event =>
          window.dispatchEvent(new CustomEvent("elpis:side-chat", { detail: JSON.parse(event.data) })),
        );
        events.addEventListener("connection", event => {
          if (disposed) return;
          receivedConnection = true;
          const available = Boolean(JSON.parse(event.data).connected);
          if (!available) {
            disconnected();
            return;
          }
          const recovered = !wasConnected;
          wasConnected = true;
          setConnected(true);
          // What failed only because Elpis was away is not an error once it is back (reconnect reads it again).
          setError(previous => (refusedOffline(previous) ? "" : previous));
          if (recovered) void reconnect();
        });
        events.onerror = disconnected;
        events.addEventListener("message", event => {
          const { method, params } = JSON.parse(event.data);
          if (method === "skills/changed") updateSkillSuggestions();
          if (method === "thread/goal/updated" || method === "thread/goal/cleared") {
            const id = params.threadId;
            if (typeof id === "string" && (method === "thread/goal/cleared" || typeof params.goal?.status === "string")) {
              goalRevisions.set(id, (goalRevisions.get(id) ?? 0) + 1);
              recordGoal(id, method === "thread/goal/updated" && params.goal.status === "blocked");
            }
            window.dispatchEvent(new CustomEvent("elpis:goal-updated", { detail: { threadId: id } }));
          }
          if ((method === "item/started" || method === "item/completed") && params.turnId && params.item?.type)
            compactions.observe(params.turnId, params.item.type);
          const maintenance = method === "turn/completed" && compactions.finish(params.turn.id, params.turn.items ?? []);
          if (!maintenance || params.turn.status === "failed")
            notifyRuntimeEvent(method, params, threadsRef.current, id => void openThread({ id } as Thread));
          const threadId: string | undefined = params.threadId ?? params.thread?.id;
          if (threadId && (method === "thread/tokenUsage/updated" ||
            (method === "item/completed" && params.item?.type === "contextCompaction")))
            window.dispatchEvent(new CustomEvent(CONTEXT_CHANGED, { detail: { threadId, usage: params.tokenUsage } }));
          if (viewRef.current === "chat" && selectedRef.current?.id === threadId) {
            const reaction = nativeHeartReaction(method, params);
            if (reaction) window.dispatchEvent(new CustomEvent(HEART_REACTION, { detail: reaction }));
          }
          const currentTurn = threadId && activeTurnsRef.current[threadId];
          const finishing = method === "turn/completed";
          const repeatedFailure = finishing && params.turn.error && completedTurns.current.has(params.turn.id);
          const endsCurrent = finishing && !repeatedFailure && (!currentTurn || currentTurn === params.turn.id);
          // Late or repeated completions must not release messages belonging to a newer turn.
          if (threadId && (endsCurrent || method === "turn/started") && !completedTurns.current.has(params.turn.id))
            void sendQueuedFollowUp(method, params).catch(error =>
              setRuntimeNotices(previous => ({ ...previous, [threadId]: errorText(error) })),
            );
          if (threadId && method === "turn/started" && !completedTurns.current.has(params.turn.id)) {
            turnRevisions.current[threadId] = (turnRevisions.current[threadId] ?? 0) + 1;
            planTurns.current.delete(threadId);
            attentionOp({ kind: "clearPlan", id: threadId });
          }
          if (threadId && method === "item/completed" && params.item?.type === "plan")
            planTurns.current.set(threadId, params.turnId);
          if (
            threadId &&
            endsCurrent &&
            !maintenance &&
            !completedTurns.current.has(params.turn.id) &&
            params.turn.status === "completed" &&
            !params.turn.error &&
            !isAgentRun(threadsRef.current.find(thread => thread.id === threadId) ?? {})
          ) {
            // Each surface acknowledges only the completed turns it actually displays.
            const planReady =
              planTurns.current.get(threadId) === params.turn.id ||
              params.turn.items?.some((item: Item) => item.type === "plan");
            attentionOp({ kind: "complete", id: threadId, turn: params.turn.id, read: false, plan: !!planReady });
          }
          if (method === "turn/plan/updated" && Array.isArray(params.plan))
            setPlans(prev => ({
              ...prev,
              [params.threadId]: { turnId: params.turnId, explanation: params.explanation ?? null, steps: params.plan },
            }));
          // A new turn starts without a list; the last turn's list goes until this one makes its own.
          if (method === "turn/started") {
            setPlans(prev =>
              prev[params.threadId] && prev[params.threadId]!.turnId !== params.turn.id
                ? without(prev, params.threadId)
                : prev,
            );
            setRewindActions(prev => without(prev, params.threadId));
          }
          if (method === "turn/started" && !completedTurns.current.has(params.turn.id)) {
            setActiveTurns(prev => ({ ...prev, [params.threadId]: params.turn.id }));
            setRuntimeNotices(prev => without(prev, params.threadId));
            patchThread(params.threadId, { status: { type: "active" } });
            setStoppedTurns(prev => without(prev, params.threadId));
          }
          if (finishing) completedTurns.current.add(params.turn.id);
          // A recovered turn may report success after an earlier failure with the same id.
          // Only the unread notification is once per turn, not the correction to its state.
          if (endsCurrent) {
            turnRevisions.current[params.threadId] = (turnRevisions.current[params.threadId] ?? 0) + 1;
            // Capture list revisions first. The completion is authoritative even if
            // this refresh still sees an active row or no idle event follows it.
            refreshThreads().catch(e => setError(String(e)));
            patchThread(params.threadId, { status: { type: "idle" } });
            setStoppedTurns(prev =>
              params.turn?.status === "interrupted"
                ? { ...prev, [params.threadId]: params.turn.id }
                : without(prev, params.threadId),
            );
            setActiveTurns(prev => (prev[params.threadId] !== params.turn.id ? prev : without(prev, params.threadId)));
            if (params.turn?.error) {
              setFailedTurns(prev => ({
                ...prev,
                [params.threadId]: { turnId: params.turn.id, error: params.turn.error },
              }));
              setRuntimeNotices(prev => without(prev, params.threadId));
            } else {
              setFailedTurns(prev => without(prev, params.threadId));
              setRuntimeNotices(prev => without(prev, params.threadId));
            }
          }
          if (method === "error" && threadId) {
            const notice = runtimeErrorNotice(params);
            if (notice) setRuntimeNotices(prev => ({ ...prev, [threadId]: notice }));
          }
          // A retry that worked: the reply goes on, so "retrying…" is no longer true (3 Nov, Masih: "this says retrying
          // even when the model no longer retries!"). The first new output after it clears the notice.
          if (threadId && retryRecovered(method))
            setRuntimeNotices(prev => (prev[threadId]?.endsWith(RETRYING) ? without(prev, threadId) : prev));
          if (method === "thread/status/changed" && params.status)
            patchThread(params.threadId, { status: params.status });
          if (
            (method === "thread/started" || method === "thread/status/changed") &&
            (params.thread?.name?.startsWith("Workflows · ") ||
              threadsRef.current.some(
                thread => thread.id === params.threadId && thread.name?.startsWith("Workflows · "),
              ))
          )
            window.dispatchEvent(new Event("elpis:workflow-history"));
          // The engine's word that a chat is no longer running ends its turn here too, even if that turn's own end was
          // missed (another window, a reconnect, a dropped stream), so a finished chat never keeps offering a follow-up.
          if (method === "thread/status/changed" && params.status && params.status.type !== "active") {
            turnRevisions.current[params.threadId] = (turnRevisions.current[params.threadId] ?? 0) + 1;
            setActiveTurns(prev => without(prev, params.threadId));
          }
          // The engine's applied permission mode, from this or any other client.
          if (method === "thread/settings/updated" && params.permissions) {
            modeRevisions.current[params.threadId] = (modeRevisions.current[params.threadId] ?? 0) + 1;
            setThreadModes(prev => ({ ...prev, [params.threadId]: params.permissions }));
          }
          if (method === "thread/settings/updated" && threadId && params.threadSettings) {
            const { cwd, model, modelProvider, effort } = params.threadSettings;
            const folder = typeof cwd === "string" && cwd ? { cwd } : undefined;
            if (model) {
              const reasoningEffort = conversations.savingEfforts.current.get(threadId)?.value ?? effort ?? null;
              const settings = { model, modelProvider, reasoningEffort };
              settingsOf.current[threadId] = settings;
              patchThread(threadId, { ...settings, ...folder });
            } else if (folder) patchThread(threadId, folder);
          }
          if (method === "thread/status/changed" && threadId) discovery.track(threadId);
          if (method === "item/completed" && threadId && params.item) {
            const item = params.item;
            if (item.type === "subAgentActivity" && item.kind === "interacted" && typeof item.agentThreadId === "string")
              void checkInteraction(threadId, item.agentThreadId, item.id).catch(() => {});
            for (const { id, status, spawn } of agentUpdates(threadId, item)) {
              if (item.type === "subAgentActivity" && item.kind === "completed" &&
                  typeof item.id === "string" && item.id.startsWith("subagent-completed-")) {
                // Native completion IDs carry the child turn, even when only the parent is subscribed.
                const turn = item.id.slice("subagent-completed-".length);
                const active = activeTurnsRef.current[id];
                if (finishedAgents.has(turn) || (active && active !== turn)) continue;
                finishedAgents.add(turn);
                if (active === turn) setActiveTurns(prev => without(prev, id));
              }
              patchThread(id, { status }, spawn);
            }
          }
          if (method === "thread/started" && params.thread) {
            const parentThreadId = agentParentId(params.thread);
            if (parentThreadId) upsertThread({ ...params.thread, parentThreadId });
          }
          if (method === "thread/name/updated" || method === "thread/started")
            refreshThreads().catch(e => setError(String(e)));
          if (method === "thread/deleted" || (method === "thread/archived" && rewindSwitch.current !== params.threadId))
            removeThreads(new Set([params.threadId]), method === "thread/deleted");
          // A chat brought back (writing in it, or Unarchive anywhere) returns to the list.
          if (method === "thread/unarchived") {
            hidden.current.delete(params.threadId);
            refreshThreads().catch(e => setError(String(e)));
          }
          const line = threadId ? activityOf(method, params) : null;
          if (line && threadId) setActivity(prev => (prev[threadId] === line ? prev : { ...prev, [threadId]: line }));
          if (!threadId || threadId !== selectedRef.current?.id) return;
          const itemKey = liveEventItemKey(method, params);
          if (!itemKey) return;
          liveVersions.current.set(itemKey, ++liveRevision.current);
          if (displayedThreadIdRef.current !== threadId) return;
          setEntries(prev => {
            const merged = mergeLiveItem(prev, method, params, threadId);
            return method === "item/completed" && params.item?.type === "agentMessage"
              ? merged.map(entry =>
                  entry.turnId === params.turnId && entry.item.id === params.item.id
                    ? { ...entry, completedAtMs: typeof params.completedAtMs === "number" ? params.completedAtMs : entry.completedAtMs ?? Date.now() }
                    : entry,
                )
              : merged;
          });
        });
        events.addEventListener("approval", event => {
          const approval = JSON.parse(event.data);
          notifyApproval(approval, threadsRef.current, id => void openThread({ id } as Thread));
          setApprovals(prev => [...prev.filter(a => a.id !== approval.id), approval]);
        });
        events.addEventListener("approvalResolved", event => {
          const { id } = JSON.parse(event.data);
          setApprovals(prev => prev.filter(a => a.id !== id));
          clearApprovalDraft(id);
        });
        events.addEventListener("unsupportedApproval", event => {
          const { method } = JSON.parse(event.data);
          setError(`Elpis requested an unsupported approval (${method}). Update the app to answer this request.`);
        });
        events.addEventListener("account", event => accounts.changed(JSON.parse(event.data).method));
      } catch (e) {
        if (disposed) return;
        disconnected();
        if (retryableSessionError(e)) {
          retryTimer = setTimeout(() => void initialize(), retryDelay);
          retryDelay = Math.min(retryDelay * 2, 10000);
        } else {
          setConnectionStatus("Elpis could not connect. Your draft is saved.");
          setError(errorText(e));
        }
      }
    }
    void initialize();
    return () => {
      disposed = true;
      accounts.cancel();
      discovery.cancel();
      clearTimeout(retryTimer);
      events?.close();
    };
  }, [
    refreshThreads,
    patchThread,
    upsertThread,
    removeThreads,
    select,
    liveKeysAfter,
    applyHistoryPage,
    clearApprovalDraft,
    refreshModels,
    resumeLive,
    noteHistoryGap,
  ]);
}
