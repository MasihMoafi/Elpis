"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { LOVE_SPOT_EFFORT } from "./love-spot-model.cts";
import { api, signedIn, unreadable } from "@/lib/api";
import { subscribeLoveSpotEvents } from "@/lib/love-spot-events";

export type MatildaSettings = {
  replies: boolean;
  model: string | null;
  provider: string | null;
  modelChosen: boolean;
  effort: string;
  revision: number;
};
type Change =
  | { replies: boolean }
  | { effort: string }
  | { model: string | null; provider: string | null; effort?: string }
  | { model: string; provider: string | null; ifUnchosen: true };
const path = "/love-spot/matilda";

export function useMatildaSettings() {
  const [settings, setSettings] = useState<MatildaSettings | null>(null);
  // A bootstrap, change event and save acknowledgement can arrive in any order.
  const confirm = useCallback((next: MatildaSettings) => {
    if (typeof next?.replies !== "boolean") throw unreadable("Matilda settings");
    const received = next.effort ? next : { ...next, effort: LOVE_SPOT_EFFORT };
    setSettings(current => current && current.revision > received.revision ? current : received);
  }, []);
  useEffect(() => {
    let live = true,
      stop = () => {};
    void signedIn(() => live).then(ok => {
      if (!ok || !live) return;
      void api<MatildaSettings>(path)
        .then(value => {
          if (live) confirm(value);
        })
        .catch(() => {});
      stop = subscribeLoveSpotEvents(event => {
        try {
          const data = JSON.parse(event.data);
          if (live && data?.type === "matilda" && data.matilda) confirm(data.matilda);
        } catch {
          /* not a settings update */
        }
      });
    });
    return () => {
      live = false;
      stop();
    };
  }, [confirm]);
  // Silence locally on click, even if a model save is ahead of this request.
  // Never start replying on an unconfirmed enable.
  const [quietRequests, setQuietRequests] = useState(0);
  const pending = useRef(Promise.resolve());
  const save = useCallback(async (change: Change) => {
    try {
      const snapshot = await api<{ matilda: MatildaSettings }>(path, change);
      confirm(snapshot.matilda);
    } catch (error) {
      // The write may have reached disk even if the acknowledgement failed. Never replay it.
      await api<MatildaSettings>(path).then(confirm).catch(() => {});
      throw error;
    }
  }, [confirm]);
  // Preserve the order of picks in this window even if the previous save failed.
  const update = useCallback((change: Change) => {
    const quiet = "replies" in change && !change.replies;
    if (quiet) setQuietRequests(count => count + 1);
    const next = pending.current.then(() => save(change)).finally(() => {
      if (quiet) setQuietRequests(count => count - 1);
    });
    pending.current = next.catch(() => {});
    return next;
  }, [save]);
  return { settings: quietRequests && settings ? { ...settings, replies: false } : settings, update };
}
