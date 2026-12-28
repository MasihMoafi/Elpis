"use client";

import { UNMEASURED, tokens, percent, levelOf, COMPACT_FROM_PERCENT, describe } from "./context-ledger";
export { UNMEASURED, tokens, share, describe } from "./context-ledger";
import { LedgerView } from "./context-ledger";
export { LedgerBar, LedgerRows, CacheRow } from "./context-ledger";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip } from "@/components/ui/tooltip";
import { Switch } from "@/components/ui/switch";
import { measureContextReminder, REMINDER_LABEL, REMINDER_TOKENS, setContextReminder, useContextReminder } from "@/lib/context-reminder";
import { ContextFiles, contextRequest, contextSaveIssue, type ContextSaveIssue } from "@/components/context-files";
import { retryableReadError } from "@/lib/api";
import { cacheUse, reconciledCategories } from "@/bridge/token-accounting.mts";
import { beginCompaction, useAwaitingCompaction, useCompactionPlan } from "@/lib/follow-ups";
import { CONTEXT_CHANGED } from "@/lib/live-events";
import { composerLabel } from "@/lib/composer-display";
import { useComposerDisplay } from "@/components/use-composer-display";
import { errorText } from "@/lib/error-text.mts";

/** The bridge's Context Ledger for a chat (bridge/elpis-features.mjs `contextLedger`): `used` and `window` are
 * measured, `categories` are estimated shares that sum to `used`; empty when attribution is unavailable. `basis` says whose
 * estimate they are: the engine's for its latest request, or the bridge's from the chat's saved transcript. */
export type Ledger = {
  used: number | null;
  window: number | null;
  categories: { id: string; label: string; tokens: number }[];
  basis?: "engine" | "transcript";
};
/** The prompt cache's share of a prompt (bridge/elpis-features.mjs `cacheUse`): disjoint parts of `prompt`. */
export type CacheShare = { prompt: number; cacheRead: number; cacheWrite: number; uncached: number; hitPercent: number };
export type CacheUse = { last: CacheShare | null; total: CacheShare | null };
/** Whether the chat can be compacted now (bridge/client.mjs `context`), and why not. */
export type Compact = { available: boolean; reason?: string; starting?: boolean };
/** GET/POST /api/context/switches: the keys the TUI ledger's switches write (bridge/elpis-features.mjs). RAG is null
 * when no `rag` MCP server is configured. */
type Switches = {
  version: string | null;
  write: { available: boolean; reason?: string };
  smartPrune: boolean;
  subagents: boolean;
  rag: boolean | null;
};
// An older or unexpected bridge answer hides the switches instead of breaking the view.
const switchesOf = (value: unknown): Switches | null => {
  const read = value as Partial<Switches> | null;
  return read &&
    typeof read.smartPrune === "boolean" &&
    typeof read.subagents === "boolean" &&
    typeof read.write?.available === "boolean" &&
    (read.rag === null || typeof read.rag === "boolean")
    ? (read as Switches)
    : null;
};

/** /context dispatches this; it opens the breakdown for the current chat. */
export const OPEN_CONTEXT_EVENT = "elpis:open-context";
/** The Ledger button under the message box dispatches this; it opens the breakdown, or closes it when it is open. */
export const TOGGLE_CONTEXT_EVENT = "elpis:toggle-context";
/** Marks that button: pressing it is its own toggle, not a click outside the open breakdown. */
export const CONTEXT_TOGGLE_ATTRIBUTE = "data-context-toggle";

/** The right-hand Context tab shares the Ledger's file rows and their editor actions. */
export function ContextPanel({ threadId }: { threadId?: string }) {
  return (
    <div className="context-panel">
      {threadId ? (
        <ContextFiles key={threadId} threadId={threadId} surface="panel" onOpenFile={() => {}} />
      ) : (
        <p className="context-ledger-note">Open a chat to see its goal and context.</p>
      )}
    </div>
  );
}

/** A thin context ring that fills clockwise in the chat accent. */
export function ContextRingIcon({ pct, size = 16 }: { pct: number; size?: number }) {
  // Use the same 24-unit grid and two-unit stroke as the neighbouring toolbar icons.
  const radius = 10,
    circumference = 2 * Math.PI * radius,
    middle = 12;
  return (
    <svg
      className="context-ring-icon"
      data-level={levelOf(pct)}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <circle cx={middle} cy={middle} r={radius} className="context-ring-track" />
      {pct > 0 && (
        <circle
          cx={middle}
          cy={middle}
          r={radius}
          className="context-ring-fill"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - pct / 100)}
          transform={`rotate(-90 ${middle} ${middle})`}
        />
      )}
    </svg>
  );
}

/** The chat's context ring, as Claude's composer has it: hovering shows "Context 73.8k / 475k (16%)", a click or Enter opens
 * the breakdown above it and a second one closes it, as does Escape or a click elsewhere. /context opens it even when the
 * ring is off (Settings → General → Show context window usage). */
export function ContextUsage({ threadId }: { threadId?: string }) {
  const preferences = useComposerDisplay();
  const { showContextUsage } = preferences;
  const triggerId = useId();
  const ringRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const commandOrigin = useRef<HTMLTextAreaElement | null>(null);
  const [read, setRead] = useState<{
    threadId: string;
    ledger: Ledger;
    compact: Compact | null;
    cache?: CacheUse | null;
    unavailable?: boolean;
  } | null>(null);
  const [opened, setOpened] = useState(false);
  const [request, setRequest] = useState<{ threadId: string; error?: string } | null>(null);
  const [filesReady, setFilesReady] = useState(false),
    [revealed, setRevealed] = useState(false);
  const markFilesReady = useCallback(() => setFilesReady(true), []);
  const [openedFor, setOpenedFor] = useState(threadId);
  if (openedFor !== threadId) {
    setOpenedFor(threadId);
    setOpened(false);
    setRequest(null);
  }
  const [expanded, setExpanded] = useState(true);
  useEffect(() => {
    const open = () => {
      const active = document.activeElement;
      commandOrigin.current = active instanceof HTMLTextAreaElement && active.closest(".composer") ? active : null;
      setOpened(true);
    };
    const toggle = () => setOpened(current => !current);
    window.addEventListener(OPEN_CONTEXT_EVENT, open);
    window.addEventListener(TOGGLE_CONTEXT_EVENT, toggle);
    return () => {
      window.removeEventListener(OPEN_CONTEXT_EVENT, open);
      window.removeEventListener(TOGGLE_CONTEXT_EVENT, toggle);
    };
  }, []);
  const plan = useCompactionPlan(threadId);
  const starting = useAwaitingCompaction(threadId ?? "");
  const compactionStatus = plan === "queued"
    ? "Compaction queued for the end of this reply."
    : typeof plan === "number" ? `Compacts once at ${plan.toLocaleString("en-US")} tokens.` : null;
  const reminder = useContextReminder(threadId);
  const watching = Boolean(threadId) && (showContextUsage || opened || reminder !== null);
  useEffect(() => {
    if (!threadId || !watching) return;
    let disposed = false,
      timer: ReturnType<typeof setTimeout>;
    let controller: AbortController | undefined;
    const poll = async () => {
      clearTimeout(timer);
      controller?.abort();
      const read = new AbortController();
      controller = read;
      if (document.visibilityState === "visible")
        try {
          const value = await contextRequest<{
            threadId: string;
            ledger?: Ledger;
            compact?: Compact;
            cache?: CacheUse | null;
          }>(`/threads/${encodeURIComponent(threadId)}/context`, { signal: read.signal });
          if (value.threadId !== threadId) throw new Error("Context reply belongs to another chat.");
          if (!disposed && !read.signal.aborted) {
            setRead({
              threadId,
              ledger: value.ledger ?? UNMEASURED,
              compact: value.compact ?? null,
              cache: value.cache ?? null,
            });
          }
        } catch {
          if (!disposed && !read.signal.aborted) {
            setRead({ threadId, ledger: UNMEASURED, compact: null, unavailable: true });
          }
        }
      if (!disposed && !read.signal.aborted)
        timer = setTimeout(() => {
          void poll();
        }, 5000);
    };
    const changed = (event: Event) => {
      const { threadId: owner, usage } = (event as CustomEvent).detail;
      if (threadId !== owner) return;
      const used = usage?.last?.totalTokens;
      // Use the measurement immediately. A poll started before it must never restore the old ring.
      if (!Number.isSafeInteger(used) || used < 0) {
        void poll();
        return;
      }
      controller?.abort();
      clearTimeout(timer);
      setRead(previous => {
        const old = previous?.threadId === owner ? previous : null;
        const capacity = Number.isSafeInteger(usage.modelContextWindow) && usage.modelContextWindow > 0
          ? usage.modelContextWindow : null;
        const categories = reconciledCategories(usage.contextAttribution, used);
        const ledger: Ledger = { used, window: capacity, categories, ...(categories.length ? { basis: "engine" } : {}) };
        return { threadId, ledger, cache: cacheUse(usage), compact: old?.compact ?? null };
      });
      // Refresh compact availability and fill any missing shares from history.
      timer = setTimeout(() => void poll(), opened ? 0 : 5000);
    };
    window.addEventListener(CONTEXT_CHANGED, changed);
    void poll();
    return () => {
      disposed = true;
      window.removeEventListener(CONTEXT_CHANGED, changed);
      controller?.abort();
      clearTimeout(timer);
    };
  }, [threadId, watching, opened]);
  const current = threadId && read?.threadId === threadId ? read : null,
    ledger = current?.ledger ?? null;
  useEffect(() => {
    if (threadId && current) measureContextReminder(threadId, current.ledger.used);
  }, [threadId, current]);
  const contentReady = !threadId || (filesReady && current !== null);
  useEffect(() => {
    if (!opened) {
      setRevealed(false);
      setFilesReady(false);
      return;
    }
    if (revealed) return;
    // Batch fast replies for a stable first paint, but never hide usable sections
    // behind the other request's ten-second timeout. Keep the card open as data arrives.
    if (!contentReady) {
      const deadline = setTimeout(() => setRevealed(true), 450);
      return () => clearTimeout(deadline);
    }
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setRevealed(true));
    });
    return () => cancelAnimationFrame(frame);
  }, [opened, contentReady, revealed]);
  // The popup mounts hidden. Enter it once on reveal, only if the command still owns focus.
  useLayoutEffect(() => {
    if (!opened) {
      commandOrigin.current = null;
      return;
    }
    const popup = popupRef.current;
    if (!revealed || !popup || document.activeElement !== commandOrigin.current) return;
    const head = popup.querySelector<HTMLButtonElement>(".context-ledger-head:enabled");
    (head ?? popup).focus({ preventScroll: true });
  }, [opened, revealed]);
  // In view on a new chat too: its ring is empty until the first message.
  if (!showContextUsage && !opened) return null;
  const { used, capacity, pct, tooltip } = describe(ledger);
  const name =
    used === null
      ? "Context window: not measured yet"
      : capacity
        ? `Context window: ${percent(used, capacity)}% used`
        : `Context window: ${tokens(used)} used`;
  const onOpenChange = (next: boolean, details: { reason: string; cancel: () => void; event?: Event }) => {
    // The Ledger button toggles it itself; counting its press as a click outside would close it just before that click reopens it.
    if (
      !next &&
      details.reason === "outside-press" &&
      (details.event?.target as Element | null)?.closest?.(`[${CONTEXT_TOGGLE_ATTRIBUTE}]`)
    ) {
      details.cancel();
      return;
    }
    // Outside clicks and opening a file have their own focus destination.
    if (!next && details.reason === "escape-key") {
      const origin = commandOrigin.current ?? (showContextUsage ? ringRef.current : null);
      origin?.focus({ preventScroll: true });
    }
    setOpened(next);
  };
  const compact = async () => {
    if (!threadId || plan === "queued" || starting || (request && !request.error)) return;
    const pending = { threadId };
    setRequest(pending);
    try {
      await beginCompaction(threadId);
      setRequest(previous => previous === pending ? null : previous);
      if (ringRef.current?.dataset.owner === threadId) setOpened(false);
    } catch (e) {
      setRequest(previous => previous === pending ? { threadId, error: errorText(e) } : previous);
    }
  };
  // Above the message box, level with the ring's right edge: the offset reaches from the ring to the composer's top.
  // Narrow composers hide the ring; anchoring to its zero rectangle makes collision sizing oscillate.
  const anchor = () => ({
    contextElement: ringRef.current?.closest(".composer") ?? undefined,
    getBoundingClientRect: () => {
      const ring = ringRef.current;
      return (
        (ring?.getClientRects().length ? ring : ring?.closest(".composer"))?.getBoundingClientRect() ?? new DOMRect()
      );
    },
  });
  const aboveComposer = ({ side }: { side: string }) => {
    const ring = ringRef.current,
      composer = ring?.closest(".composer");
    return side === "top" && ring?.getClientRects().length && composer
      ? ring.getBoundingClientRect().top - composer.getBoundingClientRect().top + 8
      : 8;
  };
  return (
    <Popover open={opened} onOpenChange={onOpenChange} triggerId={triggerId}>
      <Tooltip content={tooltip} detail={compactionStatus} suppressed={opened}>
        <PopoverTrigger
          ref={ringRef}
          id={triggerId}
          data-owner={threadId}
          className="context-ring"
          data-composer-control="context"
          aria-label={opened && !revealed ? "Loading context window…" : name}
          aria-busy={opened && !revealed}
          title={opened && !revealed ? "Loading context window…" : undefined}
        >
          {opened && !revealed ? <span aria-hidden="true">…</span> : <ContextRingIcon pct={pct} />}
          {composerLabel(preferences, "context") && <span data-control-label="">Context</span>}
        </PopoverTrigger>
      </Tooltip>
      <PopoverContent
        ref={popupRef}
        anchor={anchor}
        side="top"
        align="end"
        sideOffset={aboveComposer}
        initialFocus={false}
        finalFocus={false}
        aria-label="Context window usage"
        className="context-ledger"
        style={{ visibility: revealed ? undefined : "hidden" }}
      >
        {compactionStatus && <p className="context-ledger-note" role="status">{compactionStatus}</p>}
        <LedgerView
          ledger={ledger}
          cache={current?.cache ?? null}
          loading={Boolean(threadId) && !ledger}
          unavailable={current?.unavailable}
          expanded={expanded}
          onToggle={() => setExpanded(value => !value)}
          compact={
            ledger && used !== null && capacity && (pct >= COMPACT_FROM_PERCENT || (reminder && used >= REMINDER_TOKENS)) && current?.compact
              ? {
                  ...current.compact,
                  ...(plan === "queued" ? { available: false, reason: "Compaction is already queued." } : {}),
                  ...(starting || (request && !request.error) ? { starting: true, available: false } : {}),
                  run: () => {
                    void compact();
                  },
                }
              : null
          }
        />
        {threadId && (reminder || (capacity && capacity >= REMINDER_TOKENS)) && (
          <label className="context-ledger-reminder">
            <Switch
              size="sm"
              checked={reminder !== null}
              onCheckedChange={enabled => {
                const state = used !== null && used >= REMINDER_TOKENS ? "reached" : "armed";
                setContextReminder(threadId, enabled ? state : null);
              }}
            />
            Notify at {REMINDER_LABEL}
          </label>
        )}
        {request?.error && <p className="context-ledger-note" role="alert">{request.error}</p>}
        {opened && threadId && (
          <ContextFiles
            key={threadId}
            threadId={threadId}
            surface="popup"
            onOpenFile={() => setOpened(false)}
            onReady={markFilesReady}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}

type SwitchField = "smartPrune" | "subagents" | "rag";
/** One copy of the switches for every view of them (the ledger and the features under the message box), so a flip in
 * one shows in the other. Each view refreshes it when it appears, so a change made in the TUI shows too. */
let switchesNow: {
  state: Switches | null;
  saving: SwitchField | null;
  saveIssue: ContextSaveIssue<Switches> | null;
  readError: string;
  retryable: boolean;
} = {
  state: null,
  saving: null,
  saveIssue: null,
  readError: "",
  retryable: false,
};
const switchListeners = new Set<() => void>();
const publishSwitches = (next: Partial<typeof switchesNow>) => {
  switchesNow = { ...switchesNow, ...next };
  for (const listener of switchListeners) listener();
};
const switchPath = "/context/switches";
const firstRetryMs = 1000;
let switchRequest = 0;
async function refreshSwitches() {
  if (switchesNow.saving) return;
  const request = ++switchRequest;
  try {
    const state = switchesOf(await contextRequest(switchPath));
    if (request !== switchRequest) return;
    const { saveIssue } = switchesNow;
    publishSwitches({
      state, readError: "", retryable: false,
      saveIssue: state && saveIssue?.confirmedBy?.(state) ? null : saveIssue,
    });
  } catch (cause) {
    if (request === switchRequest) publishSwitches({
      readError: errorText(cause),
      retryable: retryableReadError(cause) || (cause instanceof DOMException && cause.name === "TimeoutError"),
    });
  }
}
const retrySwitches = () => void refreshSwitches();
async function saveSwitch(field: SwitchField, value: boolean) {
  const { state } = switchesNow;
  if (!state || switchesNow.saving) return;
  // A read started when returning to the chat can still be carrying the previous config version.
  switchRequest++;
  publishSwitches({ saving: field, saveIssue: null, readError: "", retryable: false });
  try {
    const next = switchesOf(await contextRequest(switchPath, { change: { version: state.version, [field]: value } }));
    if (next?.[field] !== value) throw new Error("Could not confirm the change. Check the current setting.");
    publishSwitches({ state: next, saving: null });
  } catch (cause) {
    const saveIssue = contextSaveIssue<Switches>(cause, current => current[field] === value);
    publishSwitches({ saving: null, saveIssue });
    void refreshSwitches();
  }
}
/** The Smart Prune, Subagents and RAG switches (config keys: every chat, from its next turn) and a way to flip each. */
export function useContextSwitches() {
  const retryDelay = useRef(firstRetryMs);
  const now = useSyncExternalStore(
    listener => {
      switchListeners.add(listener);
      return () => {
        switchListeners.delete(listener);
      };
    },
    () => switchesNow,
    () => switchesNow,
  );
  useEffect(() => {
    void refreshSwitches();
  }, []);
  useEffect(() => {
    if (!now.retryable) {
      retryDelay.current = firstRetryMs;
      return;
    }
    // The local bridge can come back without a browser network event. Retry only the read.
    const request = switchRequest;
    const timer = setTimeout(() => {
      if (request !== switchRequest || document.hidden) return;
      retryDelay.current = Math.min(retryDelay.current * 2, 30000);
      retrySwitches();
    }, retryDelay.current);
    window.addEventListener("online", retrySwitches);
    window.addEventListener("focus", retrySwitches);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("online", retrySwitches);
      window.removeEventListener("focus", retrySwitches);
    };
  }, [now]);
  return {
    state: now.state, saving: now.saving, error: now.saveIssue?.message || now.readError,
    save: saveSwitch, retry: now.retryable ? retrySwitches : undefined,
  };
}

/** The three switches as both the ledger and the features under the message box show them. */
export function switchRows(state: Switches) {
  return [
    {
      field: "smartPrune",
      label: "Smart Prune",
      on: state.smartPrune,
      detail: state.smartPrune
        ? "Before first main-model send · sent history stays stable"
        : "Tool results pass through unchanged",
      saving: "Saving setting · the active turn keeps its current policy",
    },
    {
      field: "subagents",
      label: "Subagents",
      on: state.subagents,
      detail: state.subagents ? "May delegate to other agents" : "Existing chats can exchange notes. No helpers or automatic replies.",
      saving: "Saving… · applies next turn",
    },
    {
      field: "rag",
      label: "RAG",
      on: state.rag === true,
      detail:
        state.rag === null
          ? "No rag MCP server is configured"
          : state.rag
            ? "The rag MCP server's tools are available"
            : "The rag MCP server is off",
      saving: "Saving… · applies next turn",
    },
  ] as const;
}
/** A switch can't be flipped while another is saving, when the config can't be written, or for RAG without its server. */
export const switchLocked = (state: Switches, saving: SwitchField | null, field: SwitchField) =>
  !state.write.available || saving !== null || (field === "rag" && state.rag === null);
