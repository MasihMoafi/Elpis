"use client";

import { useSyncExternalStore } from "react";
import { api, unconfirmedDelivery } from "@/lib/api";
import type { Attachment } from "@/lib/attachments";
import type { Mention } from "@/lib/mentions";
import { readPreferences } from "@/lib/preferences";
import { appStorage } from "@/lib/projects";
import { errorText } from "./error-text.mts";

/** Settings → General → Follow-up behavior: Queue holds messages sent during a running turn
 * and sends them, one turn each, after it completes. Steer (the default) adds them to the running turn. */
export type FollowUpOptions = { model?: string; effort?: string; mode?: "plan" | "default"; mentions?: Mention[] };
export type FollowUp = {
  id: string;
  text: string;
  attachments: Attachment[];
  unconfirmed?: boolean;
  imageRead?: { names: string[]; state: "reading" | "failed" | "interrupted" };
} & FollowUpOptions;
const EMPTY: FollowUp[] = [];
/** Queued messages are saved, so a reload or restart never loses them (R4); they still wait for a completed turn or Send now. */
const KEY = "elpis-follow-ups-v1";
function saved(): Record<string, FollowUp[]> {
  if (typeof window === "undefined") return {};
  try {
    const value: unknown = JSON.parse(appStorage().getItem(KEY) || "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value).filter(
        ([, items]) =>
          Array.isArray(items) &&
          items.every(
            item =>
              item && typeof item.id === "string" && typeof item.text === "string" && Array.isArray(item.attachments),
          ),
      ),
    );
  } catch {
    return {};
  }
}
let queues: Record<string, FollowUp[]> = saved();
// The renderer that owned the original File objects has gone away. Keep
// the draft in place, but never send just its text after a restart.
for (const items of Object.values(queues))
  for (const item of items)
    if (item.imageRead) {
      const names = Array.isArray(item.imageRead.names) ? item.imageRead.names.filter(name => typeof name === "string") : [];
      item.imageRead = { names, state: "interrupted" };
    }
const listeners = new Set<() => void>();
type Delivery = { id: string; halted: boolean; observedTurn?: string };
const pending = new Map<string, Delivery>();
// A normal completion releases one message. It can arrive before a steer says it was compacting.
const completed = new Map<string, string>();
const stopping = new Map<string, string>();
// An armed token threshold reserves nothing. Only a queued command takes
// precedence over the next follow-up, until beginCompaction takes ownership.
type CompactionPlan = "queued" | number;
const compactionPlans = new Map<string, CompactionPlan>();
export const pendingCompactions: ReadonlyMap<string, CompactionPlan> = compactionPlans;
// The start receipt can arrive before the first turn event. The chat is not idle in that gap.
const acceptedFollowUps = new Map<string, string>();
const compacting = new Map<string, symbol>();

// The ring and /compact must share a reservation. The HTTP reply only
// acknowledges the request, so keep it until the corresponding turn ends.
export async function beginCompaction(threadId: string, guidance?: string) {
  if (compacting.has(threadId)) return;
  compactionPlans.delete(threadId);
  const request = Symbol();
  compacting.set(threadId, request);
  completed.delete(threadId);
  notify();
  try {
    await api(`/threads/${encodeURIComponent(threadId)}/compact`, guidance ? { instructions: guidance } : {});
  } catch (error) {
    if (compacting.get(threadId) === request && compacting.delete(threadId)) notify();
    throw error;
  }
}

export const awaitingCompaction = (threadId: string) => compacting.has(threadId);

export function useAwaitingCompaction(threadId: string) {
  return useSyncExternalStore(subscribe, () => awaitingCompaction(threadId), () => false);
}

export function setCompactionPlan(threadId: string, plan: CompactionPlan | null) {
  if (plan === null) compactionPlans.delete(threadId);
  else compactionPlans.set(threadId, plan);
  notify();
}

export function useCompactionPlan(threadId?: string) {
  return useSyncExternalStore(subscribe, () => threadId ? compactionPlans.get(threadId) : undefined, () => undefined);
}

export const queuedCompactionLabel = "Compaction queued for the end of this reply.";

// Follow the plan itself so typing, switching chats and closing the pin cannot erase its status.
export function useCompactionNotice(threadId?: string) {
  const plan = useCompactionPlan(threadId);
  if (plan === "queued") return queuedCompactionLabel;
  return typeof plan === "number"
    ? `Compacts this chat once at ${plan.toLocaleString("en-US")} tokens this session. Use /compact cancel to cancel.`
    : "";
}

export function useNextCompaction<T extends { threadId: string }>(idle: T[]) {
  return useSyncExternalStore(subscribe, () => idle.find(({ threadId }) =>
    !pending.has(threadId) && !acceptedFollowUps.has(threadId) && !awaitingCompaction(threadId)), () => undefined);
}

export function stopQueuedDelivery(threadId: string, turnId: string) {
  stopping.set(threadId, turnId);
  completed.delete(threadId);
  const sending = pending.get(threadId);
  if (sending) sending.halted = true;
}

export function releaseQueuedStop(threadId: string, turnId: string) {
  if (stopping.get(threadId) === turnId) stopping.delete(threadId);
}

export function pauseQueuedDeliveries() {
  completed.clear();
  compacting.clear();
  acceptedFollowUps.clear();
  notify();
  for (const sending of pending.values()) sending.halted = true;
}

const notify = () => {
  for (const listener of listeners) listener();
};
// Submit each snapshot immediately, in edit order. Both desktop write methods
// share the native store's serial queue and participate in its close-time flush.
function set(threadId: string, items: FollowUp[]): void;
function set(threadId: string, items: FollowUp[], acknowledge: true): Promise<void> | void;
function set(threadId: string, items: FollowUp[], acknowledge = false) {
  queues = { ...queues, [threadId]: items };
  const raw = JSON.stringify(Object.fromEntries(Object.entries(queues).filter(([, queued]) => queued.length)));
  const storage = window.elpisDesktop?.storage;
  try {
    if (acknowledge && storage?.saveItem) return storage.saveItem(KEY, raw);
    appStorage().setItem(KEY, raw);
  } finally {
    notify();
  }
}
export const queuedFollowUps = (threadId?: string) => (threadId ? (queues[threadId] ?? EMPTY) : EMPTY);
type Receipt = { turn?: { id: string }; turnId?: string; compacting?: boolean; sendError?: string };
const sendTurn = async (threadId: string, item: FollowUp, sending: Delivery) => {
  const body = {
    text: item.text,
    ...(item.attachments.length ? { attachments: item.attachments } : {}),
    ...(item.mentions?.length ? { mentions: item.mentions } : {}),
    ...(item.model ? { model: item.model } : {}),
    ...(item.effort ? { effort: item.effort } : {}),
    ...(item.mode ? { mode: item.mode } : {}),
  };
  // The runtime can report the thread busy for a moment after the completion event.
  for (let attempt = 0; ; attempt++) {
    if (sending.halted) return;
    try {
      return await api<Receipt>(`/threads/${encodeURIComponent(threadId)}/turns`, body);
    } catch (error) {
      if (attempt >= 4 || (error as { status?: number })?.status !== 409 ||
        !/^This conversation is running\./i.test(errorText(error, ""))) throw error;
      await new Promise(resolve => setTimeout(resolve, 80 * 2 ** attempt));
    }
  }
};

/** Returns true when the message was queued (the person chose Queue, in Settings or by `choice` for this one message);
 * otherwise the caller steers. */
export function queueFollowUp(
  threadId: string,
  text: string,
  attachments: Attachment[] = [],
  options: FollowUpOptions = {},
  choice = readPreferences().followUp,
) {
  if (choice !== "queue") return false;
  set(threadId, [...(queues[threadId] ?? []), { id: crypto.randomUUID(), text, attachments, ...options }]);
  return true;
}
export function reserveQueuedImages(
  threadId: string, id: string, text: string, attachments: Attachment[], files: readonly File[], mentions: Mention[],
) {
  const imageRead = { names: files.map(file => file.name), state: "reading" as const };
  set(threadId, [...queuedFollowUps(threadId), { id, text, attachments: [...attachments], mentions, imageRead }]);
}

export function finishQueuedImages(threadId: string, id: string, attachments: Attachment[] | null, options: FollowUpOptions = {}) {
  const items = queuedFollowUps(threadId);
  const row = items.find(item => item.id === id);
  if (!row?.imageRead) return false; // Removed while decoding.
  const next: FollowUp = attachments
    ? { id, text: row.text, attachments, ...options }
    : { ...row, imageRead: { ...row.imageRead, state: "failed" } };
  set(threadId, items.map(item => item === row ? next : item));
  return true;
}

export function removeFollowUp(threadId: string, id: string) {
  set(
    threadId,
    (queues[threadId] ?? []).filter(item => item.id !== id),
  );
}
/** Takes one message out of the queue and returns it, for Edit in composer. */
export function takeFollowUp(threadId: string, id: string) {
  const item = (queues[threadId] ?? []).find(entry => entry.id === id);
  if (item) removeFollowUp(threadId, id);
  return item;
}
export function clearFollowUps(threadId: string) {
  set(threadId, []);
}

// Save the in-flight marker before posting. After a reload the server may already have the message.
function markUnconfirmed(threadId: string, id: string, unconfirmed: boolean) {
  return set(threadId, queuedFollowUps(threadId).map(item => item.id === id ? { ...item, unconfirmed } : item), true);
}

/** Manual and automatic sends share one owner per chat, including across tray remounts.
 * Keep the original queue persisted until each acknowledgement. New arrivals stay outside the batch. */
async function deliver(threadId: string, batch: FollowUp[], activeTurnId?: string) {
  const first = batch[0];
  if (!first || batch.some(item => item.imageRead) || pending.has(threadId) || awaitingCompaction(threadId) || (activeTurnId && stopping.get(threadId) === activeTurnId)) return;
  const sending: Delivery = { id: first.id, halted: false };
  pending.set(threadId, sending);
  completed.delete(threadId);
  try {
    for (const item of batch) {
      if (sending.halted) break;
      if (!queuedFollowUps(threadId).some(entry => entry.id === item.id)) continue;
      sending.id = item.id;
      try {
        await markUnconfirmed(threadId, item.id, true);
      } catch (error) {
        // Only roll back this claim. Edits made while saving still belong to the queue.
        queues = { ...queues, [threadId]: queuedFollowUps(threadId).map(entry => entry.id === item.id ? item : entry) };
        throw Error(`Queued message was not sent. Could not save the queue. Try again. ${errorText(error)}`);
      }
      if (!queuedFollowUps(threadId).some(entry => entry.id === item.id)) continue;
      if (sending.halted || awaitingCompaction(threadId)) {
        if (!item.unconfirmed) await markUnconfirmed(threadId, item.id, false);
        break;
      }
      let reply: Receipt | undefined;
      try {
        reply = activeTurnId
          ? await api<Receipt>(`/threads/${encodeURIComponent(threadId)}/steer`, {
              text: item.text,
              expectedTurnId: activeTurnId,
              ...(item.attachments.length ? { attachments: item.attachments } : {}),
              ...(item.mentions?.length ? { mentions: item.mentions } : {}),
            })
          : await sendTurn(threadId, item, sending);
      } catch (error) {
        const status = (error as { status?: number })?.status;
        if (!unconfirmedDelivery(error) && status && status < 500 && status !== 408)
          await markUnconfirmed(threadId, item.id, false);
        throw error;
      }
      if (!reply || reply.compacting || reply.sendError) {
        await markUnconfirmed(threadId, item.id, false);
        if (reply?.sendError) throw new Error(reply.sendError);
        break;
      }
      // A steer can return an empty acknowledgement. A new turn must have an identity.
      if (!activeTurnId && !reply.turn?.id)
        throw new Error("Elpis did not acknowledge the new turn. Check the conversation before retrying.");
      if (!activeTurnId && reply.turn?.id && sending.observedTurn !== reply.turn.id)
        acceptedFollowUps.set(threadId, reply.turn.id);
      activeTurnId = reply.turn?.id ?? reply.turnId ?? activeTurnId;
      try {
        await set(threadId, queuedFollowUps(threadId).filter(entry => entry.id !== item.id), true);
      } catch (error) {
        // The last durable snapshot still has the claim. Never requeue an accepted message.
        throw Error(`Message sent. Could not save its removal. Check the chat before resending. ${errorText(error)}`);
      }
    }
  } finally {
    pending.delete(threadId);
    notify();
  }
  // Match a fast completion to the acknowledged turn, never to the turn it replaced.
  if (!sending.halted && activeTurnId) await deliverAfterCompletion(threadId, activeTurnId);
}

export async function deliverAfterCompletion(threadId: string, turnId: string) {
  if (completed.get(threadId) !== turnId || pending.has(threadId)) return;
  const first = queuedFollowUps(threadId)[0];
  if (first && !first.imageRead && !first.unconfirmed) await deliver(threadId, [first]);
}

/** Only a normally completed turn advances the queue. */
export async function sendQueuedFollowUp(method: string, params: {
  threadId?: string; turn?: { id?: string; status?: string; error?: unknown };
}) {
  const { threadId, turn } = params;
  if (!threadId || !turn) return;
  if ((method === "turn/started" || method === "turn/completed") && turn.id) {
    const sending = pending.get(threadId);
    if (sending) sending.observedTurn = turn.id;
    if (acceptedFollowUps.get(threadId) === turn.id) acceptedFollowUps.delete(threadId);
  }
  if (method === "turn/started") {
    completed.delete(threadId);
    if (stopping.get(threadId) !== turn.id) stopping.delete(threadId);
    return;
  }
  if (method !== "turn/completed") return;
  if (compacting.delete(threadId)) notify();
  const id = turn.id ?? "";
  const stopped = stopping.get(threadId) === id;
  const compactNext = compactionPlans.get(threadId) === "queued";
  releaseQueuedStop(threadId, id);
  if (stopped || turn.status !== "completed" || turn.error) {
    completed.delete(threadId);
    const sending = pending.get(threadId);
    if (sending) sending.halted = true;
    return;
  }
  if (compactNext) return;
  completed.set(threadId, id);
  await deliverAfterCompletion(threadId, id);
}

export function sendFollowUpNow(threadId: string, id: string, activeTurnId?: string) {
  return deliver(threadId, queuedFollowUps(threadId).filter(item => item.id === id), activeTurnId);
}

export function sendAllFollowUps(threadId: string, activeTurnId?: string) {
  return deliver(threadId, queuedFollowUps(threadId), activeTurnId);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useSendingFollowUp(threadId: string) {
  return useSyncExternalStore(subscribe, () => pending.get(threadId)?.id, () => undefined);
}

export function useFollowUps(threadId?: string) {
  return useSyncExternalStore(subscribe, () => queuedFollowUps(threadId), () => EMPTY);
}
