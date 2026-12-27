"use strict";

import type { BrowserWindow, Dialog, IpcMainEvent, IpcMainInvokeEvent } from "electron";
import type { Preferences } from "../lib/preferences.ts";
import type { createWindowIpc } from "./window-ipc.cts";
type Patch = { key: string; baseRevision: number; value?: string | null; changes?: Record<string, unknown>; attention?: unknown };
type Change = { key: string; value: string | null; revision: number; rebased: boolean };
type Version = { revision: number; writer: number | null | undefined };
type Listener = (change: Change) => void;
const { PREFERENCE_CHOICES }: typeof import("../lib/preference-choices.cts") = require("../lib/preference-choices.cts");
const attentionState: typeof import("../lib/attention-state.cts") = require("../lib/attention-state.cts");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

/** The keys the renderer may keep in the desktop store; anything else is refused (tests/controls.cts guards stubs with it). */
const storeKeys =
  /^(elpis-theme|elpis-chat-tabs-v1|elpis-browser-sessions-v1|elpis-browser-pins-v1|elpis-sidebar-width|elpis-matilda-summaries-v1|elpis-matilda-persona|elpis-matilda-pending-v1|elpis-matilda-read-notices|elpis-matilda-unfinished-v1|elpis-matilda-model|elpis-matilda-replies|elpis-matilda-float-v1|elpis-preferences-v1|elpis-projects-v1|elpis-codebase-project-v1|elpis-project-chats-v1|elpis-pinned-chats-v1|elpis-bookmarked-chats-v1|elpis-terminal-height|elpis-last-chat|elpis-session-manager-v1|elpis-session-manager-actions-v1|elpis-follow-ups-v1|elpis-workflow-draft-v1(?::[a-zA-Z0-9_-]{1,100})?|elpis-workflow-identities-v1|elpis-workflows-view-v1|elpis-sidebar-told-v1|elpis-editor-v1|(?:elpis-file-draft-v1|elpis-project-review-v1):[a-f0-9]{64}|elpis-chat-attention-v1|elpis-chat-groups-v1|elpis-conversation-colours-v1|elpis-sidebar-folds-v1|elpis-read-aloud-speed|elpis-pin-reader(?:-outreach)?|elpis-canvas-panel|elpis-canvas-auto|(?:elpis-draft-v1|elpis-draft-v2|elpis-attachments-v1|elpis-hidden-messages-v1|elpis-context-reminder-v1):[A-Za-z0-9_-]{1,200}|elpis:prompt-rail-bookmarks:[A-Za-z0-9_-]{1,200})$/;
const allowed = (key: unknown): key is string => typeof key === "string" && storeKeys.test(key);
const PREFERENCES_KEY = "elpis-preferences-v1";
const TEXT_JOURNAL_KEY = "elpis-draft-v1:love-spot-text-journal";
const textJournalPatch = (value: unknown) =>
  value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.entries(value).every(([id, entry]) => id.length > 0 && id.length < 500 && typeof entry === "string");
type PreferenceRule = string | readonly (string | number)[];
const preferenceTypes: Record<string, PreferenceRule> = {
  selectedCharacter: "string",
  pinnedCharacter: "string",
  loveChatCharacters: "string",
  themeFollowsLoveChat: "boolean",
  speakMatildaReplies: "boolean",
  defaultFolder: "string",
  softWrap: "boolean",
  ...PREFERENCE_CHOICES,
  showContextUsage: "boolean",
  hiddenComposerControls: "string",
  composerControlLabels: "string",
  zenComposerControls: "string",
  showAgentRuns: "boolean",
  colorfulChats: "boolean",
  sidebarSectionIcons: "boolean",
  sidebarProjects: "boolean",
  sidebarPinned: "boolean",
  sidebarRecents: "boolean",
  sidebarBrowser: "boolean",
  sidebarLove: "boolean",
  sidebarWorkflows: "boolean",
  confirmClose: "boolean",
  preventSleep: "boolean",
  closeToTray: "boolean",
  confirmDeleteChats: "boolean",
  inputNotifications: "boolean",
  zenMode: "boolean",
  notificationSound: "boolean",
  interfaceFontName: "string",
  chatFontName: "string",
  codeFont: "string",
  customThemes: "string",
  selectedPalette: "string",
  navOrder: "string",
  sidebarSectionOrder: "string",
  hiddenPages: "string",
  sidebarIconPages: "string",
  profileName: "string",
  profileAsked: "boolean",
  settingsSectionOrder: "string",
  settingsPageOrder: "string",
  settingsPageGroups: "string",
  shortcutBindings: "string",
} satisfies Record<keyof Preferences, PreferenceRule>;
function preferencePatch(value: unknown, writer: number | null | undefined) {
  return (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.entries(value).every(([key, item]) => {
      if (key === "quickEntryShortcut") return writer === null && typeof item === "string";
      const type = Object.hasOwn(preferenceTypes, key) ? preferenceTypes[key] : null;
      return (
        (Array.isArray(type) ? type.includes(item) : type && typeof item === type) &&
        (key !== "defaultFolder" || !item || (item as string).startsWith("/"))
      );
    })
  );
}

// App-owned preferences live outside the changing loopback origin. No runtime
// configuration or conversation history is written through this interface.
function createStateStoreImpl(file: string) {
  let values: Record<string, string> = {},
    error: string | undefined,
    revision = 0,
    queue: Promise<unknown> = Promise.resolve();
  const listeners = new Set<Listener>(),
    versions = new Map<string, Version>(),
    replacements = new Map<string, Version>(),
    fields = new Map<string, Version>();
  try {
    const raw = fs.readFileSync(file, "utf8");
    if (Buffer.byteLength(raw) > 8 * 1024 * 1024) throw Error("too large");
    values = JSON.parse(raw);
    if (
      !values ||
      Array.isArray(values) ||
      typeof values !== "object" ||
      Object.values(values).some(value => typeof value !== "string")
    )
      throw Error("invalid state");
    // A setting this version no longer knows is kept in the file and ignored: it must never stop the app from opening (23 Oct: removing two old Love Spot keys made every saved workspace unreadable). Writes are still limited to `allowed` keys.
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "ENOENT")
      error = "Could not read saved Elpis workspace. The original file has been preserved.";
  }
  const snapshot = () => (error ? { error } : { values: { ...values }, revision });
  async function persist(next: Record<string, string>) {
    const temp = `${file}.${randomUUID()}.pending`;
    let handle;
    try {
      await fs.promises.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      handle = await fs.promises.open(temp, "wx", 0o600);
      await handle.writeFile(JSON.stringify(next));
      await handle.sync();
      await handle.close();
      handle = undefined;
      await fs.promises.rename(temp, file);
      // Acknowledgement includes the rename's directory entry, not just file data.
      handle = await fs.promises.open(path.dirname(file), "r");
      await handle.sync();
    } catch {
      throw Error("Could not save Elpis workspace. Keep this window open or copy your unsent text.");
    } finally {
      if (handle) await handle.close().catch(() => {});
      await fs.promises.unlink(temp).catch(() => {});
    }
  }
  function patch(input: Patch | null | undefined, writer?: number | null) {
    const run = async () => {
      if (error) throw Error(error);
      const { key, baseRevision, changes } = (input ?? {}) as Partial<Patch>;
      let value = input?.value;
      const attention = input?.attention;
      if (
        !allowed(key) ||
        typeof baseRevision !== "number" ||
        !Number.isSafeInteger(baseRevision) ||
        baseRevision < 0 ||
        baseRevision > revision ||
        (attention !== undefined
          ? key !== "elpis-chat-attention-v1" || value !== undefined || changes !== undefined || !attentionState.operation(attention)
          : changes !== undefined
          ? value !== undefined ||
            !(key === PREFERENCES_KEY
              ? preferencePatch(changes, writer)
              : key === TEXT_JOURNAL_KEY && textJournalPatch(changes))
          : value !== null && typeof value !== "string")
      )
        throw Error("Unsupported workspace patch");
      let changedFields: string[] | undefined;
      if (attention !== undefined) {
        value = attentionState.apply(values[key] ?? null, attention as import("../lib/attention-state.cts").Op);
      } else if (changes !== undefined) {
        let current: Record<string, unknown> = {};
        try {
          const parsed = JSON.parse(values[key] || "{}");
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) current = parsed;
        } catch {
          /* Same defaults recovery as lib/preferences.ts. */
        }
        changedFields = Object.keys(changes).filter(field => current[field] !== changes[field]);
        value = changedFields.length ? JSON.stringify({ ...current, ...changes }) : (values[key] ?? null);
      }
      const rebased = baseRevision < revision;
      // Startup/restoration and two windows can submit the same saved value.
      // An acknowledgement that changes nothing cannot overwrite another writer.
      if (values[key] === value || (value === null && values[key] === undefined))
        return { key, value, revision, rebased };
      // Ordered in-flight edits from one renderer may share a base revision.
      // Edits from another renderer always require an observed revision.
      const stale = (version: Version | undefined) =>
        version && version.revision > baseRevision && (writer === undefined || version.writer !== writer);
      const conflict =
        attention !== undefined ? false : changes !== undefined
          ? stale(replacements.get(key)) || changedFields!.some(field => stale(fields.get(field)))
          : stale(versions.get(key));
      if (conflict)
        throw Object.assign(
          Error(
            "This setting or draft changed in another window. Your change was not saved. Check the current value and try again; copy unsent text before closing.",
          ),
          { code: "STATE_CONFLICT" },
        );
      if (
        typeof value === "string" &&
        Buffer.byteLength(value) > (key.startsWith("elpis-attachments-v1:") ? 6 * 1024 * 1024 : 1_000_000)
      )
        throw Error("Workspace value is too large");
      const next = { ...values };
      if (value === null) delete next[key];
      else next[key] = value as string;
      if (Buffer.byteLength(JSON.stringify(next)) > 8 * 1024 * 1024)
        throw Error("Saved drafts are too large. Copy or clear an older unsent draft.");
      await persist(next);
      values = next;
      ++revision;
      const version = { revision, writer };
      versions.set(key, version);
      if (changes !== undefined) for (const field of changedFields!) fields.set(field, version);
      else replacements.set(key, version);
      const change: Change = { key, value: value as string | null, revision, rebased };
      for (const listener of listeners) {
        try {
          listener(change);
        } catch {
          /* A closed window cannot invalidate a durable save. */
        }
      }
      return change;
    };
    const saved = queue.then(run);
    queue = saved.catch(() => {});
    return saved;
  }
  return {
    read: () => (error ? { error } : { ...values }),
    snapshot,
    patch,
    set: (key: string, value: string | null) => patch({ key, value, baseRevision: revision }, null),
    subscribe: (listener: Listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    flush: () => queue,
  };
}

function registerStateImpl({
  host,
  origin,
  ipcMain,
  dialog,
  store,
  commandHome,
}: {
  commandHome?: string | undefined;
  host: BrowserWindow;
  origin: string;
  ipcMain: ReturnType<ReturnType<typeof createWindowIpc>>;
  dialog: Pick<Dialog, "showOpenDialog">;
  store: ReturnType<typeof createStateStoreImpl>;
}) {
  function authorize(event: IpcMainEvent | IpcMainInvokeEvent) {
    if (
      event.sender !== host.webContents ||
      event.senderFrame !== host.webContents.mainFrame ||
      new URL(event.senderFrame!.url).origin !== origin
    )
      throw Error("Elpis application frame required");
  }
  const read = (event: IpcMainEvent) => {
    try {
      authorize(event);
      event.returnValue = store.snapshot();
    } catch {
      event.returnValue = { error: "Elpis application frame required" };
    }
  };
  ipcMain.on("elpis:state:read", read);
  ipcMain.handle("elpis:state:write", async (event, patch) => {
    authorize(event);
    try {
      return await store.patch(patch as Patch, host.webContents.id);
    } catch (error) {
      const failure = error as Error & { code?: string };
      return { error: failure.message, code: failure.code ?? "STATE_SAVE_FAILED", snapshot: store.snapshot() };
    }
  });
  const unsubscribe = store.subscribe(change => {
    if (!host.webContents.isDestroyed() && new URL(host.webContents.mainFrame.url).origin === origin)
      host.webContents.send("elpis:state:changed", change);
  });
  async function chooseFolder(event: IpcMainInvokeEvent, title: string) {
    authorize(event);
    const result = await dialog.showOpenDialog(host, { title, properties: ["openDirectory"] });
    return result.canceled ? null : result.filePaths[0] ?? null;
  }
  ipcMain.handle("elpis:folder", async event => {
    const folder = await chooseFolder(event, "Choose project folder");
    return folder ? fs.promises.realpath(folder) : null;
  });
  ipcMain.handle("elpis:codebase:add", async event => {
    const folder = await chooseFolder(event, "Add repository");
    if (!folder) return null;
    if (!commandHome) return { error: "Elpis data folder is unavailable." };
    const { addCodebaseRepository } = await import("../bridge/codebase-projects.mts");
    return addCodebaseRepository(folder, commandHome).catch((error: Error) => ({ error: error.message }));
  });
  ipcMain.handle("elpis:folder:resolve", async (event, folder, action) => {
    authorize(event);
    if (typeof folder !== "string" || folder.length > 4096 || folder.includes("\0") || !path.isAbsolute(folder))
      throw Error("Choose an absolute folder path");
    const canCreate = !folder.split(path.sep).includes("..") && path.basename(folder) !== ".";
    if (action === "create" && !canCreate) throw Error("Enter the full path of the new folder.");
    try {
      if (action === "create") {
        // Create missing parents, but never silently adopt a file or link that appeared after confirmation.
        await fs.promises.mkdir(path.dirname(folder), { recursive: true, mode: 0o700 });
        await fs.promises.mkdir(folder, { mode: 0o700 });
      }
      const resolved = await fs.promises.realpath(folder);
      if ((await fs.promises.stat(resolved)).isDirectory()) return resolved;
    } catch (error) {
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      if (code === "ENOENT" && action === "check" && canCreate) return null;
      if (code === "EACCES" || code === "EPERM" || code === "EROFS")
        throw Error("Elpis can’t access this location. Choose a folder where you can write.");
      if (code === "EEXIST") throw Error("A file or folder already exists here. Check the path and save again.");
      if (code === "ENOTDIR") throw Error("Part of this path is a file. Choose a different folder.");
      if (action === "create") throw Error("Couldn’t create the folder. Check the path and try again.");
      throw Error("This folder is unavailable. Choose an existing local folder.");
    }
    throw Error("This path points to a file. Choose a folder instead.");
  });
  return () => {
    unsubscribe();
    ipcMain.removeListener("elpis:state:read", read);
    for (const channel of ["elpis:state:write", "elpis:folder", "elpis:codebase:add", "elpis:folder:resolve"]) ipcMain.removeHandler(channel);
  };
}
export declare const createStateStore: typeof createStateStoreImpl;
export declare const registerState: typeof registerStateImpl;
export declare const STORE_KEYS: RegExp;
module.exports = { STORE_KEYS: storeKeys, createStateStore: createStateStoreImpl, registerState: registerStateImpl };
