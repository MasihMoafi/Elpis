import { useSyncExternalStore } from "react";
import { appStorage } from "@/lib/projects";

export const REMINDER_TOKENS = 250_000;
export const REMINDER_LABEL = `${REMINDER_TOKENS / 1000}k tokens`;
const prefix = "elpis-context-reminder-v1:";
const changed = "elpis:context-reminder";
type Reminder = "armed" | "reached" | "dismissed" | null;

// Only the choice and its acknowledgement belong on this device. The reminder
// must never enter chat history, change a prompt or request compaction.
function read(threadId: string | undefined): Reminder {
  if (!threadId) return null;
  try {
    const value = appStorage().getItem(prefix + threadId);
    return value === "armed" || value === "reached" || value === "dismissed" ? value : null;
  } catch {
    return null;
  }
}

function subscribe(refresh: () => void) {
  const update = (key: string | null) => {
    if (!key || key.startsWith(prefix)) refresh();
  };
  const storage = (event: StorageEvent) => update(event.key);
  const off = window.elpisDesktop?.storage?.onChange?.(update);
  window.addEventListener("storage", storage);
  window.addEventListener(changed, refresh);
  return () => {
    off?.();
    window.removeEventListener("storage", storage);
    window.removeEventListener(changed, refresh);
  };
}

export function useContextReminder(threadId: string | undefined) {
  return useSyncExternalStore(subscribe, () => read(threadId), () => null);
}

export function setContextReminder(threadId: string, value: Reminder) {
  if (read(threadId) === value) return;
  if (value) appStorage().setItem(prefix + threadId, value);
  else appStorage().removeItem(prefix + threadId);
  window.dispatchEvent(new Event(changed));
}

export function measureContextReminder(threadId: string, used: number | null) {
  if (used === null || !Number.isSafeInteger(used) || used < 0) return;
  const previous = read(threadId);
  if (!previous) return;
  if (used < REMINDER_TOKENS) setContextReminder(threadId, "armed");
  else if (previous === "armed") setContextReminder(threadId, "reached");
}
