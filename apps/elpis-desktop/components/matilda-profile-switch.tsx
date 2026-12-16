"use client";

import { useSyncExternalStore } from "react";

import type { MatildaProfile } from "./matilda-mini-voice";
export type { MatildaProfile };

// Each window starts with Matilda. Only the drafts survive a reload.
let selected: MatildaProfile = "bb";
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
const current = () => selected;
export const useMatildaProfile = () => useSyncExternalStore(subscribe, current, (): MatildaProfile => "bb");

export function selectMatildaProfile(profile: MatildaProfile) {
  if (profile === current()) return;
  selected = profile;
  for (const listener of listeners) listener();
}
