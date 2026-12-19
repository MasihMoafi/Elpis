"use strict";
import type { AppMenuCommand, AppUpdateState, BrowserState, DocumentRequest, TextMenuRequest } from "../lib/desktop.ts";
import type { IpcRendererEvent } from "electron";
const { contextBridge, ipcRenderer }: typeof import("electron") = require("electron");
type Snapshot = { values?: Record<string, string>; revision?: number; error?: string };
type Change = { key: string; value: string | null; revision: number };
type Update =
  | { value: string | null; changes?: never; attention?: never }
  | { changes: Record<string, unknown>; value?: never; attention?: never }
  | { attention: unknown; value?: never; changes?: never };
type Pending = Update & { key: string; baseRevision: number };
type WriteResult = Change | { error: string; code?: string; snapshot?: Snapshot };
const saved: Snapshot = ipcRenderer.sendSync("elpis:state:read");
const committed: Record<string, string> = Object.assign(Object.create(null), saved.values ?? {});
const values: Record<string, string> = Object.assign(Object.create(null), committed);
let revision = saved.revision ?? 0;
const errors = new Set<(message: string) => void>(),
  listeners = new Set<(key: string) => void>(),
  pending: Pending[] = [],
  versions = new Map<string, number>();
const writes = new Set<Promise<void>>(),
  writeErrors = new Map<string, unknown>();
const failed = (error: unknown) => {
  for (const callback of errors) callback(String((error as { message?: unknown }).message || error));
};
function refresh(key: string) {
  let value = committed[key] ?? null;
  for (const patch of pending)
    if (patch.key === key) {
      if (patch.changes) {
        let current = {};
        try {
          const parsed = JSON.parse(value || "{}");
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) current = parsed;
        } catch {}
        value = JSON.stringify({ ...current, ...patch.changes });
      } else if (patch.attention === undefined) value = patch.value ?? null;
    }
  if ((values[key] ?? null) === value) return;
  if (value === null) delete values[key];
  else values[key] = value;
  for (const callback of listeners) callback(key);
}
function adopt(change: Change) {
  revision = Math.max(revision, change.revision);
  if (change.revision < (versions.get(change.key) ?? -1)) return;
  versions.set(change.key, change.revision);
  if (change.value === null) delete committed[change.key];
  else committed[change.key] = change.value;
  refresh(change.key);
}
ipcRenderer.on("elpis:state:changed", (_event, change: Change) => adopt(change));
function write(key: string, update: Update) {
  const patch: Pending = { key, baseRevision: revision, ...update };
  pending.push(patch);
  refresh(key);
  const operation: Promise<void> = ipcRenderer
    .invoke("elpis:state:write", patch)
    .then((result: WriteResult) => {
      if ("error" in result && result.error) {
        const state = result.snapshot;
        if (state?.values && typeof state.revision === "number" && state.revision >= revision) {
          const keys = new Set([...Object.keys(committed), ...Object.keys(state.values)]);
          for (const key of keys) adopt({ key, value: state.values[key] ?? null, revision: state.revision });
        }
        throw Object.assign(Error(result.error), { code: result.code });
      }
      adopt(result as Change);
      writeErrors.delete(key);
    })
    .catch(error => {
      writeErrors.set(key, error);
      throw error;
    })
    .finally(() => {
      pending.splice(pending.indexOf(patch), 1);
      refresh(key);
      writes.delete(operation);
    });
  writes.add(operation);
  return operation;
}
contextBridge.exposeInMainWorld("elpisDesktop", {
  menu: {
    onTextMenu: show => {
      const receive = (_event: IpcRendererEvent, request: TextMenuRequest) => show(request);
      ipcRenderer.on("elpis:text-menu", receive);
      ipcRenderer.send("elpis:text-menu", "ready");
      return () => {
        ipcRenderer.removeListener("elpis:text-menu", receive);
        ipcRenderer.send("elpis:text-menu", "detach");
      };
    },
    chooseTextItem: (id, index) => ipcRenderer.send("elpis:text-menu", id, index),
    command: command => ipcRenderer.invoke("elpis:menu:command", command).then(checked),
    subscribe: callback => {
      const listener = (_event: IpcRendererEvent, command: AppMenuCommand) => callback(command);
      ipcRenderer.on("elpis:menu:requested", listener);
      return () => ipcRenderer.removeListener("elpis:menu:requested", listener);
    },
  },
  improve: {
    capture: bounds => ipcRenderer.invoke("elpis:improve:capture", bounds).then(checked),
    onPoint: callback => {
      const listener = (_event: IpcRendererEvent, point: { x: number; y: number }) => callback(point);
      ipcRenderer.on("elpis:improve:point", listener);
      return () => ipcRenderer.removeListener("elpis:improve:point", listener);
    },
  },
  screenCapture: {
    setSession: threadId => ipcRenderer.invoke("elpis:screen-capture:session", threadId).then(checked),
  },
  storage: {
    getItem: key => values[key] ?? null,
    setItem: (key, value) => {
      write(key, { value: String(value) }).catch(failed);
    },
    removeItem: key => {
      write(key, { value: null }).catch(failed);
    },
    saveItem: (key, value) => write(key, { value: String(value) }),
    patchItem: (key, changes) => {
      write(key, { changes }).catch(failed);
    },
    attention: op => write("elpis-chat-attention-v1", { attention: op }),
    onChange: callback => {
      listeners.add(callback);
      return () => listeners.delete(callback);
    },
    onError: callback => {
      errors.add(callback);
      if (saved.error) callback(saved.error);
      return () => errors.delete(callback);
    },
    flush: async () => {
      while (writes.size) await Promise.allSettled([...writes]);
      if (saved.error) throw Error(saved.error);
      if (writeErrors.size) throw writeErrors.values().next().value;
    },
  },
  updates: {
    // A restart refusal is also the status of an available, retryable update.
    status: () => ipcRenderer.invoke("elpis:updates:status").then(result =>
      result && typeof result.available === "boolean" ? result : checked(result),
    ),
    restart: () => ipcRenderer.invoke("elpis:updates:restart").then(checked),
    subscribe: callback => {
      const listener = (_event: IpcRendererEvent, state: AppUpdateState) => callback(state);
      ipcRenderer.on("elpis:updates:changed", listener);
      return () => ipcRenderer.removeListener("elpis:updates:changed", listener);
    },
  },
  onZenExit: callback => {
    const listener = () => callback();
    ipcRenderer.on("elpis:zen-exit", listener);
    return () => { ipcRenderer.removeListener("elpis:zen-exit", listener); };
  },
  setZenFocus: (enabled, threadId) => ipcRenderer.send("elpis:zen-focus", enabled, threadId),
  openSessionWindow: threadId => ipcRenderer.invoke("elpis:session-window", threadId).then(checked),
  ...(typeof process !== "undefined" && process.platform === "linux" && { windowControls: {
    perform: (action: "minimize" | "toggle-maximize" | "close") => ipcRenderer.invoke("elpis:window-control", action),
    maximized: () => ipcRenderer.invoke("elpis:window-control", "state"),
    onMaximized: (listener: (maximized: boolean) => void) => {
      const receive = (_event: IpcRendererEvent, maximized: boolean) => listener(maximized);
      ipcRenderer.on("elpis:window-maximized", receive);
      return () => { ipcRenderer.removeListener("elpis:window-maximized", receive); };
    },
  } }),
  chooseFolder: () => ipcRenderer.invoke("elpis:folder"),
  addCodebaseRepository: () => ipcRenderer.invoke("elpis:codebase:add").then(checked),
  setTheme: (dark, details) =>
    ipcRenderer.send("elpis:theme", dark === true, { source: details?.source, background: details?.background }),
  resolveFolder: folder => ipcRenderer.invoke("elpis:folder:resolve", folder),
  projectFolder: (folder, action) => ipcRenderer.invoke("elpis:folder:resolve", folder, action),
  openFile: target =>
    ipcRenderer.invoke("elpis:file:open", target).then(result => {
      if (typeof result?.error === "string") throw Error(result.error);
      if (result?.opened !== true) throw Error("Could not open this file.");
    }),
  onOpenFile: callback => {
    const listener = (_event: IpcRendererEvent, target: { path: string; line?: number }) => callback(target);
    ipcRenderer.on("elpis:file:requested", listener);
    return () => ipcRenderer.removeListener("elpis:file:requested", listener);
  },
  documents: {
    subscribe: callback => {
      const listener = (_event: IpcRendererEvent, request: DocumentRequest) => {
        void Promise.resolve()
          .then(() => callback(request))
          .then(
            result => ipcRenderer.send("elpis:document:reply", { id: request.id, result }),
            error =>
              ipcRenderer.send("elpis:document:reply", {
                id: request.id,
                error: error instanceof Error ? error.message : String(error),
              }),
          );
      };
      ipcRenderer.on("elpis:document:request", listener);
      return () => ipcRenderer.removeListener("elpis:document:request", listener);
    },
  },
  openExternalFile: target =>
    ipcRenderer.invoke("elpis:file:external", target).then(result => {
      if (typeof result?.error === "string") throw Error(result.error);
      if (result?.opened !== true) throw Error("Could not open this file.");
    }),
  editors: () =>
    ipcRenderer.invoke("elpis:editors:list").then(result => {
      if (typeof result?.error === "string") throw Error(result.error);
      return Array.isArray(result?.editors) ? result.editors : [];
    }),
  openInEditor: (target, editor, line) =>
    ipcRenderer.invoke("elpis:file:edit", { target, editor, line }).then(result => {
      if (typeof result?.error === "string") throw Error(result.error);
      if (result?.opened !== true) throw Error("Could not start the editor.");
    }),
  openFolder: target =>
    ipcRenderer.invoke("elpis:folder:open", target).then(result => {
      if (typeof result?.error === "string") throw Error(result.error);
      if (result?.opened !== true) throw Error("Could not open this folder.");
    }),
  browser: {
    sessionScoped: true,
    command: (action, data = {}) =>
      ipcRenderer.invoke("elpis:browser", { action, ...data }).then(result => {
        if (typeof result?.error === "string") throw Error(result.error);
        return result;
      }),
    layout: value => ipcRenderer.send("elpis:browser:layout", value),
    subscribe: callback => {
      const listener = (_event: IpcRendererEvent, state: BrowserState) => callback(state);
      ipcRenderer.on("elpis:browser:state", listener);
      return () => ipcRenderer.removeListener("elpis:browser:state", listener);
    },
  },
  // One shell per terminal tab (desktop/terminal.cjs); the key names the tab.
  terminal: {
    open: (key, cwd, cols, rows) => ipcRenderer.invoke("elpis:terminal:open", { key, cwd, cols, rows }).then(checked),
    restart: (key, cwd, cols, rows) =>
      ipcRenderer.invoke("elpis:terminal:restart", { key, cwd, cols, rows }).then(checked),
    close: key => ipcRenderer.invoke("elpis:terminal:close", { key }).then(checked),
    tui: (key, cwd, threadId, cols, rows) =>
      ipcRenderer.invoke("elpis:terminal:tui", { key, cwd, threadId, cols, rows }).then(checked),
    input: (key, data) => ipcRenderer.send("elpis:terminal:input", key, data),
    resize: (key, cols, rows) => ipcRenderer.send("elpis:terminal:resize", key, cols, rows),
    copy: text => ipcRenderer.invoke("elpis:terminal:clipboard", String(text)).then(checked),
    paste: () =>
      ipcRenderer
        .invoke("elpis:terminal:clipboard")
        .then(checked)
        .then(result => String(result.text ?? "")),
    subscribe: (onData, onExit) => {
      const data = (_event: IpcRendererEvent, key: string, id: number, end: number, text: string) =>
          onData(key, id, end, text),
        exit = (_event: IpcRendererEvent, key: string, id: number, code: number) => onExit(key, id, code);
      ipcRenderer.on("elpis:terminal:data", data);
      ipcRenderer.on("elpis:terminal:exit", exit);
      return () => {
        ipcRenderer.removeListener("elpis:terminal:data", data);
        ipcRenderer.removeListener("elpis:terminal:exit", exit);
      };
    },
  },
  // A chat the Elpis TUI's /app (or a launch with --open-thread) asked this window to open.
  onOpenThread: callback => handoff("elpis:open-thread", callback),
  // A new chat from Quick Entry, with the text to send, or from the tray's New chat, with none.
  onNewChat: callback => handoff("elpis:new-chat", callback),
  // The screenshot thumbnail (desktop/screenshot-popup.cjs): ask for one, and hear which screenshot its click opens.
  screenshotPopup: {
    show: shot =>
      ipcRenderer.send("elpis:screenshot-popup:request", {
        id: String(shot?.id ?? ""),
        name: String(shot?.name ?? ""),
        dataURL: String(shot?.dataURL ?? ""),
        count: Number.isInteger(shot?.count) ? shot.count : 1,
        colors: shot?.colors,
      }),
    onOpen: callback => {
      const open = (_event: IpcRendererEvent, id: unknown) => {
        if (typeof id === "string") callback(id);
      };
      ipcRenderer.on("elpis:screenshot-popup:open", open);
      return () => ipcRenderer.removeListener("elpis:screenshot-popup:open", open);
    },
  },
  // Settings → General → Quick Entry keyboard shortcut (desktop/quick-entry.cjs).
  quickEntry: {
    status: () => ipcRenderer.invoke("elpis:quick-entry:status"),
    setShortcut: accelerator => ipcRenderer.invoke("elpis:quick-entry:shortcut", accelerator),
  },
} satisfies NonNullable<Window["elpisDesktop"]>);
function checked<T>(result: T) {
  if (result && typeof result === "object" && "error" in result && typeof result.error === "string")
    throw Error(result.error);
  return result;
}
/** Takes what the main process holds for this page (desktop/open-thread.cjs) at once and on each ping. */
function handoff(channel: string, callback: (value: string) => void) {
  const take = () => {
    void ipcRenderer
      .invoke(`${channel}:take`)
      .then(value => {
        if (typeof value === "string") callback(value);
      })
      .catch(() => {});
  };
  ipcRenderer.on(channel, take);
  take();
  return () => ipcRenderer.removeListener(channel, take);
}
