"use client";

import { useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";

import type { MatildaProfile } from "./matilda-mini-voice";
export type { MatildaProfile };

// A window can keep its own conversation open without redirecting another window's draft.
const key = "elpis-matilda-profile";
let selected: MatildaProfile | undefined;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function current(): MatildaProfile {
  if (selected) return selected;
  try {
    if (sessionStorage.getItem(key) === "outreach") return "outreach";
  } catch { /* The in-memory choice still works with storage disabled. */ }
  return "bb";
}
export const useMatildaProfile = () => useSyncExternalStore(subscribe, current, (): MatildaProfile => "bb");

export function selectMatildaProfile(profile: MatildaProfile) {
  if (profile === current()) return;
  selected = profile;
  try { sessionStorage.setItem(key, profile); } catch { /* Keep this window's choice. */ }
  for (const listener of listeners) listener();
}

export function MatildaProfileSwitch({ disabled = false }: { disabled?: boolean }) {
  const profile = useMatildaProfile();
  return (
    <div role="group" aria-label="Assistant" className="segmented matilda-profile-switch">
      <Button disabled={disabled} type="button" size="sm" variant="ghost" aria-pressed={profile === "bb"}
        title="BB · Reflection, sentence stems, White Book and focus" onClick={() => selectMatildaProfile("bb")}>
        BB
      </Button>
      <Button disabled={disabled} type="button" size="sm" variant="ghost" aria-pressed={profile === "outreach"}
        aria-description="Matilda wearing sunglasses. Contacts and follow-ups."
        title="Outreach · Contacts and follow-ups" onClick={() => selectMatildaProfile("outreach")}>
        <span aria-hidden="true">😎</span> Outreach
      </Button>
    </div>
  );
}
