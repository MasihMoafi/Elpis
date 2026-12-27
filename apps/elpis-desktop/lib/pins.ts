import { appStorage } from "./projects.ts";

export const PINS_KEY = "elpis-pinned-chats-v1";

/** Chats pinned to the top of the sidebar, kept on this computer. */
export function readPins(key = PINS_KEY, storage?: Pick<Storage, "getItem">): string[] {
  try {
    const value = JSON.parse((storage ?? appStorage()).getItem(key) || "[]");
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export function savePins(ids: string[], key = PINS_KEY) {
  appStorage().setItem(key, JSON.stringify(ids));
}
