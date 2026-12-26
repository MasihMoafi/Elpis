import { readPins, savePins } from "./pins";

export const BOOKMARKS_KEY = "elpis-bookmarked-chats-v1";

/** Chats marked for reference, kept on this computer without moving them. */
export function readBookmarks(): string[] {
  return readPins(BOOKMARKS_KEY);
}

export function saveBookmarks(ids: string[]) {
  savePins(ids, BOOKMARKS_KEY);
}
