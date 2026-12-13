// The desktop supplies installed editors for "Open in". The saved choice is part of the persisted desktop state.
import { useEffect, useSyncExternalStore } from "react";
import { appStorage } from "./projects";

export type EditorInfo = { id: string; name: string };
const KEY = "elpis-editor-v1";
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const changed = () => {
  for (const listener of listeners) listener();
};

export function chooseEditor(id: string | null) {
  try {
    if (id) appStorage().setItem(KEY, id);
    else appStorage().removeItem(KEY);
  } catch {
    /* Opening a file still works when storage is unavailable. */
  }
}

let installed: EditorInfo[] | undefined,
  asked = false;
const NONE: EditorInfo[] = [];
/** The editors installed, read once from the desktop app (empty until it answers, and in a plain browser). */
export function useEditors(): EditorInfo[] {
  useEffect(() => {
    const ask = window.elpisDesktop?.editors;
    if (asked || !ask) return;
    asked = true;
    ask().then(
      list => {
        installed = list;
        changed();
      },
      () => {
        installed = [];
        changed();
      },
    );
  }, []);
  return useSyncExternalStore(
    subscribe,
    () => installed ?? NONE,
    () => NONE,
  );
}
