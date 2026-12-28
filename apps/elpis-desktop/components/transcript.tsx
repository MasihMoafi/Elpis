"use client";

import { WorkingMark } from "@/components/working-mark";
import { LoveSpotWorkingMark } from "@/components/elpis-icons";
import { useVoiceLines } from "@/components/live-voice";
import { isReply, isCompaction } from "./transcript-activity";
export { isReply, isCompaction } from "./transcript-activity";
import { Flow, LiveStep } from "./transcript-activity";
import { Disclosure, DisclosureSummary } from "@/components/ui/disclosure-summary";

import { Fragment, createContext, useContext, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { pruneOf } from "@/lib/smart-prune";
import type { Entry } from "@/lib/api";
import { compactionEntry, foldSummary, reasoningOf, summarize } from "@/lib/steps";
import { CreatedFiles } from "@/components/file-cards";

import { TurnChanges } from "@/components/edit-rows";

import { messageDomId } from "@/lib/message-reply";
import { isAsyncQuestion } from "@/lib/question-reply";
import { entryKey } from "@/lib/submitted-messages";
import { showTurnTime, turnTime } from "@/lib/turn-time";

/** The conversation as the ChatGPT app shows it: each user message, then the turn's work
 * collapsed into short activity lines, and once a turn ends everything before its final reply
 * folds into "Worked for …". `renderItem` draws one message or activity in full; `mediaOf` is where the bridge serves
 * an item's recorded pictures (lib/api.ts `mediaUrl`). */
export type Draw = {
  renderItem: (entry: Entry) => ReactNode;
  mediaOf?: ((entry: Entry) => string | undefined) | undefined;
  wrapItem?: ((entry: Entry, node: ReactNode) => ReactNode) | undefined;
};
type ObserveTurn = (element: HTMLElement, show: (visible: boolean) => boolean) => () => void;
export const HasEarlierHistory = createContext(false);
export const WorkingPlacement = createContext<{ host: HTMLElement | null; stopping: boolean; loveSpot: boolean }>({ host: null, stopping: false, loveSpot: false });
function WorkingStatus({ threadId, since }: { threadId?: string | undefined; since?: number | undefined }) {
  const { host, stopping, loveSpot } = useContext(WorkingPlacement);
  const status = (
    <div className="turn-working" role="status">
      <LiveStep label={stopping ? "Stopping…" : "Working"} since={since}
        mark={loveSpot ? <LoveSpotWorkingMark /> : <WorkingMark threadId={threadId} />} />
    </div>
  );
  return host ? createPortal(status, host) : status;
}

export function Transcript({
  entries,
  activeTurnId,
  threadId,
  onViewChanges,
  ...draw
}: { entries: Entry[]; activeTurnId: string | null; threadId?: string | undefined; onViewChanges?: () => void } & Draw) {
  const hasEarlier = useContext(HasEarlierHistory);
  const viewport = useRef<HTMLElement | null>(null);
  const targets = useRef(new Map<Element, (visible: boolean) => boolean>());
  const shown = useRef(new Set<Element>());
  const frame = useRef(0);
  const schedule = useCallback(() => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const root = viewport.current;
      if (!root || !targets.current.size) return;
      const turns = root.querySelectorAll<HTMLElement>("section.turn"),
        bounds = root.getBoundingClientRect();
      const top = bounds.top - 1600,
        bottom = bounds.bottom + 1600;
      let low = 0,
        high = turns.length;
      while (low < high) {
        const middle = Math.floor((low + high) / 2);
        const turn = turns[middle];
        if (turn && turn.getBoundingClientRect().bottom < top) low = middle + 1;
        else high = middle;
      }
      const visible = new Set<Element>();
      for (let index = low; index < turns.length; index++) {
        const turn = turns[index];
        if (!turn || turn.getBoundingClientRect().top > bottom) break;
        if (targets.current.has(turn)) visible.add(turn);
      }
      for (const turn of shown.current) if (!visible.has(turn) && targets.current.get(turn)?.(false)) visible.add(turn);
      for (const turn of visible) if (!shown.current.has(turn)) targets.current.get(turn)?.(true);
      shown.current = visible;
    });
  }, []);
  const observe = useCallback<ObserveTurn>(
    (element, show) => {
      viewport.current = element.closest<HTMLElement>(".chat-scroll");
      if (!viewport.current) {
        show(true);
        return () => {};
      }
      targets.current.set(element, show);
      schedule();
      return () => {
        targets.current.delete(element);
        shown.current.delete(element);
      };
    },
    [schedule],
  );
  useEffect(() => {
    const root = viewport.current;
    if (!root) return;
    // Visibility checks run only when the viewport or its content moves or changes size.
    root.addEventListener("scroll", schedule, { passive: true });
    root.addEventListener("focusout", schedule);
    document.addEventListener("selectionchange", schedule);
    const resize = new ResizeObserver(schedule);
    resize.observe(root);
    if (root.firstElementChild) resize.observe(root.firstElementChild);
    schedule();
    return () => {
      root.removeEventListener("scroll", schedule);
      root.removeEventListener("focusout", schedule);
      document.removeEventListener("selectionchange", schedule);
      resize.disconnect();
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, [entries.length, schedule]);
  useEffect(
    () => () => {
      targets.current.clear();
      shown.current.clear();
      viewport.current = null;
    },
    [],
  );
  const wrapped = {
    ...draw,
    renderItem: (entry: Entry) =>
      draw.wrapItem ? draw.wrapItem(entry, draw.renderItem(entry)) : draw.renderItem(entry),
  };
  const turns = turnsOf(entries);
  const voice = useVoiceLines(threadId, turns.at(-1)?.id);
  const lines = voice ? Map.groupBy(voice, line => line.after) : null;
  function spokenAfter(turnId: string | null) {
    const group = lines?.get(turnId);
    if (!group) return null;
    return (
      <div role="group" aria-label="Voice transcript">
        {group.map((line, index) => (
          <div
            key={index}
            className={line.role === "user" ? "message user" : "message agent"}
            aria-label={line.role === "user" ? "You" : "Elpis"}
            role="article"
            dir="auto"
          >
            {line.text}
          </div>
        ))}
      </div>
    );
  }
  return (
    <>
      {spokenAfter(null)}
      {turns.map((turn, index) => {
        const start = turn.entries[0]?.startedAtMs,
          before = turns[index - 1]?.entries.at(-1),
          end = before?.completedAtMs ?? before?.startedAtMs;
        const showTime = showTurnTime(turn.id, start, end);
        return (
          <Fragment key={turn.clientKey ?? turn.id}>
            {showTime && (
              <div className="turn-time">
                <time dateTime={new Date(start).toISOString()}>{turnTime(start)}</time>
              </div>
            )}
            <Turn
              turn={turn}
              mayStartEarlier={index === 0 && hasEarlier}
              threadId={threadId}
              active={turn.id === activeTurnId}
              defer={turns.length > 40 && index < turns.length - 1}
              observe={observe}
              {...(onViewChanges ? { onViewChanges } : {})}
              {...wrapped}
            />
            {spokenAfter(turn.id)}
            {turn.clientKey && turn.clientKey !== turn.id && spokenAfter(turn.clientKey)}
          </Fragment>
        );
      })}
      {activeTurnId && !turns.some(turn => turn.id === activeTurnId) && (
        <WorkingStatus key={activeTurnId} threadId={threadId} />
      )}
    </>
  );
}

type TurnEntries = { id: string; clientKey?: string; entries: Entry[] };

export function turnsOf(entries: Entry[]): TurnEntries[] {
  const turns: TurnEntries[] = [];
  const byId = new Map<string, TurnEntries>();
  for (const entry of entries) {
    // Hook feedback belongs to the runner. Keep it in history for replay, but never
    // create a chat row, disclosure, or time separator for it. Never match user text.
    if (entry.item.type === "hookPrompt") continue;
    let turn = byId.get(entry.turnId);
    if (!turn) {
      turn = { id: entry.turnId, entries: [] };
      byId.set(entry.turnId, turn);
      turns.push(turn);
    }
    turn.entries.push(entry);
    if (entry.clientTurnKey) turn.clientKey = entry.clientTurnKey;
  }
  return turns;
}

/** The files a turn created and did not delete again, in the order it made them. */
function createdFiles(entries: Entry[]): string[] {
  const made = new Set<string>();
  for (const { item } of entries)
    if (item.type === "fileChange" && Array.isArray(item.changes))
      for (const change of item.changes as { path?: unknown; kind?: { type?: unknown } }[]) {
        if (typeof change.path !== "string") continue;
        if (change.kind?.type === "add") made.add(change.path);
        else if (change.kind?.type === "delete") made.delete(change.path);
      }
  return [...made];
}

function Turn({
  turn,
  mayStartEarlier,
  threadId,
  active,
  defer,
  observe,
  onViewChanges,
  renderItem,
  mediaOf,
  wrapItem,
}: { turn: TurnEntries; mayStartEarlier: boolean; threadId?: string | undefined; active: boolean; defer: boolean; observe: ObserveTurn; onViewChanges?: () => void } & Draw) {
  const [workOpen, setWorkOpen] = useState(false);
  const [shown, setShown] = useState(!defer || active);
  const height = useRef(320);
  const section = useRef<HTMLElement>(null);
  const focusTarget = useRef<string | null>(null);
  const materialized = shown || active || !defer;
  useEffect(() => {
    const element = section.current;
    if (!element || !defer) return;
    return observe(element, visible => {
      if (!visible) {
        // Explicitly opened work, edits, keyboard focus and a selection remain mounted.
        const selection = window.getSelection();
        if (
          element.contains(document.activeElement) ||
          element.querySelector('textarea,input,[contenteditable="true"],details[open]') ||
          (selection &&
            !selection.isCollapsed &&
            Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index)).some(range =>
              range.intersectsNode(element),
            ))
        )
          return true;
        height.current = element.getBoundingClientRect().height;
      }
      setShown(visible);
      return visible;
    });
  }, [defer, observe]);
  useLayoutEffect(() => {
    if (!materialized || !focusTarget.current) return;
    const target = document.getElementById(focusTarget.current);
    focusTarget.current = null;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "center" });
  }, [materialized]);
  if (!materialized)
    return (
      <section
        ref={section}
        className="turn"
        aria-label="Turn"
        data-prompt={turn.entries.some(entry => entry.item.type === "userMessage") ? "" : undefined}
        style={{ height: height.current }}
      >
        {turn.entries
          .filter(entry => entry.item.type === "userMessage" || isReply(entry.item))
          .map(entry => (
            <div
              key={entryKey(entry)}
              id={messageDomId(entryKey(entry))}
              tabIndex={-1}
              onFocus={event => {
                focusTarget.current = event.currentTarget.id;
                setShown(true);
              }}
            >
              {entry.item.type === "userMessage" && (
                <span hidden className="message user">
                  {entry.item.content
                    ?.filter(part => part.type === "text")
                    .map(part => part.text)
                    .join("\n")}
                </span>
              )}
            </div>
          ))}
      </section>
    );
  // Empty reasoning remains in the recorded turn, but has no visible step or disclosure to open.
  const ordered = withPrunes(turn.entries).filter(entry => entry.item.type !== "reasoning" || reasoningOf(entry.item));
  // Older Claude saves represented /compact as a prompt and a synthetic tool call.
  // Its summary changes the model's context, while the conversation remains intact.
  const compact = ordered.find(entry => isCompaction(entry.item));
  const compactOnly =
    compact &&
    ordered.every(entry => {
      if (entry === compact) return true;
      if (entry.item.type === "agentMessage") return !entry.item.text;
      return (
        entry.item.type === "userMessage" &&
        entry.item.content?.every(part => part.type === "text" && /^\/compact(?:\s|$)/.test(part.text ?? ""))
      );
    });
  if (!active && compact && compactOnly) {
    return (
      <section className="turn" aria-label="Turn">
        {renderItem(compactionEntry(compact))}
      </section>
    );
  }
  // Only prompts at the start head the turn. A partial history can start with work before a later steer.
  // A router note opens its turn with the prompts, so it stays in view instead of folding into the work (router-chats R4).
  const leading = ordered.findIndex(entry => entry.item.type !== "userMessage" && entry.item.type !== "routerNote");
  const users = ordered.slice(0, leading < 0 ? ordered.length : leading);
  const work = ordered.slice(users.length);
  // A proposed plan is the turn's answer as much as its last reply, so neither folds away.
  const lastReply = findLastIndex(work, entry => isReply(entry.item)),
    plan = work.findIndex(entry => entry.item.type === "plan");
  const finalReply = active ? -1 : plan >= 0 && (lastReply < 0 || plan < lastReply) ? plan : lastReply;
  // Work before the final answer folds away, but never past a message the person sent while it ran.
  const lastSent = findLastIndex(work.slice(0, Math.max(finalReply, 0)), entry => entry.item.type === "userMessage");
  // A later answer must not bury an earlier question inside the work log.
  const firstVisible = work.findIndex(entry => isCompaction(entry.item) || isAsyncQuestion(entry.item));
  const foldEnd = Math.min(
    lastSent >= 0 ? lastSent : finalReply,
    firstVisible < 0 ? work.length : firstVisible,
  );
  const folded = foldEnd > 0 ? work.slice(0, foldEnd) : [];
  const visible = foldEnd > 0 ? work.slice(foldEnd) : work;
  return (
    <section ref={section} className="turn" aria-label="Turn" data-working={active || undefined}
      data-submitted={turn.clientKey ? "" : undefined} data-prompt={users.length > 0 ? "" : undefined}>
      {users.map(renderItem)}
      {folded.length > 0 && (
        <Disclosure
          className="worked-for"
          onToggle={event => {
            if (event.target === event.currentTarget) setWorkOpen(event.currentTarget.open);
          }}
        >
          {/* Without recorded times, the fold says what it holds, counted by kind: "2 messages, browsed the web, ran a command". */}
          <DisclosureSummary>
            <span>
              {/* A page can begin halfway through the work. Its first timestamp is not the turn start. */}
              {(!mayStartEarlier || users.some(entry => entry.item.type === "userMessage")) &&
              turn.entries.some(entry => typeof entry.startedAtMs === "number")
                ? workedFor(turn.entries)
                : foldSummary(folded.map(entry => entry.item))}
            </span>
          </DisclosureSummary>
          {workOpen && (
            <div className="worked-for-body">
              <Flow entries={folded} renderItem={renderItem} mediaOf={mediaOf} wrapItem={wrapItem} />
            </div>
          )}
        </Disclosure>
      )}
      <Flow
        entries={visible}
        renderItem={renderItem}
        mediaOf={mediaOf}
        wrapItem={wrapItem}
        live={active}
        end={finalReply >= 0 ? work[finalReply]?.item.id : undefined}
      />
      {!active && <CreatedFiles paths={createdFiles(work)} />}
      {!active && <TurnChanges items={work.map(entry => entry.item)} {...(onViewChanges ? { onViewChanges } : {})} />}
      {/* The working mark has one place, the turn's foot, for the whole turn; a running step's row keeps its sentence and
        timer without a mark (29 Oct, Masih: "you can see the working animation changes its place!"). */}
      {active && (
        <WorkingStatus since={earliest(turn.entries)} threadId={threadId} />
      )}
    </section>
  );
}

export { summarize };

/** "Worked for 14m 42s": from the user's message to the last recorded item. */
export function workedFor(entries: Entry[]): string {
  const starts = entries.map(entry => entry.startedAtMs).filter((value): value is number => typeof value === "number");
  const ends = entries
    .map(entry => entry.completedAtMs ?? entry.startedAtMs)
    .filter((value): value is number => typeof value === "number");
  if (!starts.length || !ends.length) return "Worked";
  const seconds = Math.max(0, Math.round((Math.max(...ends) - Math.min(...starts)) / 1000));
  const minutes = Math.floor(seconds / 60),
    hours = Math.floor(minutes / 60);
  const label = hours ? `${hours}h ${minutes % 60}m` : minutes ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
  return `Worked for ${label}`;
}

function earliest(entries: Entry[]): number | undefined {
  const starts = entries.map(entry => entry.startedAtMs).filter((value): value is number => typeof value === "number");
  return starts.length ? Math.min(...starts) : undefined;
}

function findLastIndex(values: Entry[], test: (value: Entry) => boolean): number {
  for (let index = values.length - 1; index >= 0; index--) {
    const value = values[index];
    if (value && test(value)) return index;
  }
  return -1;
}

/** Batch decisions arrive after all sibling outputs; display each immediately below its call. */
function withPrunes(entries: Entry[]): Entry[] {
  const prunes = entries.filter(entry => entry.item.type === "smartPrune");
  const calls = new Set(entries.filter(entry => entry.item.type !== "smartPrune").map(entry => entry.item.id));
  return entries
    .filter(entry => entry.item.type !== "smartPrune")
    .flatMap(entry => [entry, ...prunes.filter(prune => pruneOf(prune.item.prune)?.callId === entry.item.id)])
    .concat(prunes.filter(entry => !calls.has(pruneOf(entry.item.prune)?.callId ?? "")));
}
