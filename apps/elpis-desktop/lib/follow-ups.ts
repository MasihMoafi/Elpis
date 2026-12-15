"use client";

import { useSyncExternalStore } from "react";
import { api } from "@/lib/api";
import type { Attachment } from "@/lib/attachments";
import type { Mention } from "@/lib/mentions";
import { readPreferences } from "@/lib/preferences";
import { appStorage } from "@/lib/projects";
import { errorText } from "./error-text.mts";

/** Settings → General → Follow-up behavior: Queue holds messages sent during a running turn
 * and sends them, one turn each, after it completes. Steer (the default) adds them to the running turn. */
export type FollowUpOptions = { model?: string; effort?: string; mode?: "plan" | "default"; mentions?: Mention[] };
export type FollowUp = { id: string; text: string; attachments: Attachment[] } & FollowUpOptions;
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
const listeners = new Set<() => void>();
const pending = new Map<string, { id: string; completed: boolean }>();
const notify = () => {
  for (const listener of listeners) listener();
};
const set = (threadId: string, items: FollowUp[]) => {
  queues = { ...queues, [threadId]: items };
  appStorage().setItem(
    KEY,
    JSON.stringify(Object.fromEntries(Object.entries(queues).filter(([, queued]) => queued.length))),
  );
  notify();
};
export const queuedFollowUps = (threadId?: string) => (threadId ? (queues[threadId] ?? EMPTY) : EMPTY);
type Receipt = { turn?: { id: string }; turnId?: string; compacting?: boolean; sendError?: string };
const sendTurn = async (threadId: string, item: FollowUp) => {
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
    try {
      return await api<Receipt>(`/threads/${encodeURIComponent(threadId)}/turns`, body);
    } catch (error) {
      if (attempt >= 3 || !/is running/i.test(errorText(error, ""))) throw error;
      await new Promise(resolve => setTimeout(resolve, 400));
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

/** Manual and automatic sends share one owner per chat, including across tray remounts.
 * Keep the original queue persisted until each acknowledgement. New arrivals stay outside the batch. */
async function deliver(threadId: string, batch: FollowUp[], activeTurnId?: string) {
  const first = batch[0];
  if (!first || pending.has(threadId)) return;
  const sending = { id: first.id, completed: false };
  pending.set(threadId, sending);
  try {
    for (const item of batch) {
      if (!queuedFollowUps(threadId).some(entry => entry.id === item.id)) continue;
      sending.id = item.id;
      notify();
      const reply: Receipt = activeTurnId
        ? await api<Receipt>(`/threads/${encodeURIComponent(threadId)}/steer`, {
            text: item.text,
            expectedTurnId: activeTurnId,
            ...(item.attachments.length ? { attachments: item.attachments } : {}),
            ...(item.mentions?.length ? { mentions: item.mentions } : {}),
          })
        : await sendTurn(threadId, item);
      if (reply.sendError) throw new Error(reply.sendError);
      if (reply.compacting) break;
      // A steer can start a replacement turn. Completion of its predecessor
      // must not advance any extra messages added during this batch.
      if (activeTurnId && reply.turn?.id && activeTurnId !== reply.turn.id) sending.completed = false;
      activeTurnId = reply.turn?.id ?? reply.turnId ?? activeTurnId;
      removeFollowUp(threadId, item.id);
    }
  } finally {
    pending.delete(threadId);
    notify();
  }
  // A fast turn can finish before the bridge replies. Never replay a refused send.
  if (sending.completed) await deliver(threadId, queuedFollowUps(threadId).slice(0, 1));
}

/** Only a normally completed turn advances the queue. */
export async function sendQueuedFollowUp(method: string, params: { threadId?: string; turn?: { status?: string } }) {
  if (method !== "turn/completed" || params?.turn?.status !== "completed" || typeof params.threadId !== "string")
    return;
  const { threadId } = params;
  const sending = pending.get(threadId);
  if (sending) {
    sending.completed = true;
    return;
  }
  await deliver(threadId, queuedFollowUps(threadId).slice(0, 1));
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
