import { useMemo, useSyncExternalStore } from "react";
import { recordChatStep } from "@/lib/chat-undo";
import { appStorage } from "@/lib/projects";

const changed = "elpis-message-visibility";
const prefix = "elpis-hidden-messages-v1:";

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

function read(raw: string | null) {
  try {
    const ids: unknown = JSON.parse(raw ?? "[]");
    if (Array.isArray(ids) && ids.every(id => typeof id === "string")) return new Set<string>(ids);
  } catch {
    // A damaged visibility list must never prevent the chat itself from opening.
  }
  return null;
}

// Keep only message identities on this device. The bridge and the model always see the full history.
async function save(key: string, id: string, hide: boolean) {
  const ids = read(appStorage().getItem(key));
  if (!ids) throw Error("The hidden message list could not be read.");
  if (hide) ids.add(id);
  else ids.delete(id);
  const raw = JSON.stringify([...ids]);
  const desktop = window.elpisDesktop?.storage;
  if (desktop?.saveItem) await desktop.saveItem(key, raw);
  else appStorage().setItem(key, raw);
  window.dispatchEvent(new Event(changed));
}

export function useHiddenMessages(threadId: string | undefined) {
  const key = threadId && prefix + threadId;
  const raw = useSyncExternalStore(subscribe, () => key ? appStorage().getItem(key) : null, () => null);
  return useMemo(() => ({
    ids: read(raw),
    async change(id: string, hide: boolean) {
      if (!key) return;
      await save(key, id, hide);
      recordChatStep({
        kind: "visibility",
        label: hide ? "hid a message on this device" : "showed a hidden message on this device",
        undo: () => save(key, id, !hide),
        redo: () => save(key, id, hide),
      });
    },
  }), [key, raw]);
}
