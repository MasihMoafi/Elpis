"use strict";

import type {
  BrowserWindow,
  ContextMenuParams,
  IpcMainEvent,
  WebContents,
  Menu as ElectronMenu,
  Event as ElectronEvent,
} from "electron";
import type { TextMenuRequest } from "../lib/desktop.ts";
import type { createWindowIpc } from "./window-ipc.cts";
const { trustedBrowserSender }: typeof import("./browser-policy.cts") = require("./browser-policy.cts");
type Entry = { type: "separator" } | {
  type?: "normal";
  label: string;
  enabled?: boolean;
  accelerator?: string;
  registerAccelerator?: boolean;
  click?: () => void;
};
type Options = {
  contents: WebContents;
  clipboard: { writeText: (text: string) => void };
  openLink?: ((url: string) => void) | undefined;
  origin: string;
  changeThis?: ((point: { x: number; y: number }) => void) | undefined;
};
type AttachOptions = Omit<Options, "contents"> & {
  Menu: typeof ElectronMenu;
  window: BrowserWindow;
  ipcMain?: ReturnType<ReturnType<typeof createWindowIpc>>;
};

const external = (url: string, origin: string) => {
  try {
    const { protocol, origin: target } = new URL(url);
    return (protocol === "https:" || protocol === "http:") && target !== origin;
  } catch {
    return false;
  }
};

/** The items for one right-click, from Electron's `context-menu` parameters. Empty when there is nothing to offer. */
function contextMenuTemplateImpl(
  params: ContextMenuParams,
  { contents, clipboard, openLink, origin, changeThis }: Options,
) {
  const flags = params.editFlags ?? {};
  const edit = (label: string, accelerator: string, enabled: boolean, click: () => void) => ({
    label,
    accelerator,
    registerAccelerator: false,
    enabled,
    click,
  });
  const groups: Entry[][] = [];
  if (params.isEditable && params.misspelledWord) {
    const word = params.misspelledWord,
      suggestions = params.dictionarySuggestions ?? [];
    groups.push([
      ...(suggestions.length
        ? suggestions.map(label => ({ label, click: () => contents.replaceMisspelling(label) }))
        : [{ label: "No guesses found", enabled: false }]),
      { type: "separator" },
      { label: "Learn spelling", click: () => contents.session.addWordToSpellCheckerDictionary(word) },
    ]);
  }
  if (params.isEditable) {
    groups.push([
      edit("Cut", "CmdOrCtrl+X", !!flags.canCut, () => contents.cut()),
      edit("Copy", "CmdOrCtrl+C", !!flags.canCopy, () => contents.copy()),
      edit("Paste", "CmdOrCtrl+V", !!flags.canPaste, () => contents.paste()),
      edit("Select all", "CmdOrCtrl+A", !!flags.canSelectAll, () => contents.selectAll()),
    ]);
  } else if (params.selectionText) groups.push([edit("Copy", "CmdOrCtrl+C", true, () => contents.copy())]);
  if (params.mediaType === "image") {
    groups.push([
      { label: "Copy image", click: () => contents.copyImageAt(params.x, params.y) },
      ...(/^(https?:|data:image\/)/i.test(params.srcURL ?? "")
        ? [{ label: "Save image as…", click: () => contents.downloadURL(params.srcURL) }]
        : []),
    ]);
  }
  if (external(params.linkURL, origin)) {
    groups.push([
      ...(openLink ? [{ label: "Open link", click: () => openLink(params.linkURL) }] : []),
      {
        label: "Copy link",
        click: () => {
          Promise.resolve(clipboard.writeText(params.linkURL)).catch(() => {
            /* The clipboard stays as it was. */
          });
        },
      },
    ]);
  }
  if (changeThis) groups.push([{ label: "Change this…", click: () => changeThis({ x: params.x, y: params.y }) }]);
  return groups.flatMap<Entry>((group, index) => (index ? [{ type: "separator" }, ...group] : group));
}

// Keep command closures in the owning window. A reply can only choose one enabled row of its current menu.
function attachContextMenuImpl(
  contents: WebContents,
  { Menu, clipboard, openLink, origin, window, changeThis, ipcMain }: AttachOptions,
) {
  let ready = false;
  let serial = 0;
  let pending: Entry[] | undefined;
  const reset = () => {
    ready = false;
    pending = undefined;
  };
  const receive = (event: IpcMainEvent, id: unknown, index: unknown) => {
    if (!trustedBrowserSender(event, contents, origin)) return;
    if (id === "ready" || id === "detach") {
      reset();
      ready = id === "ready";
      return;
    }
    if (!pending || id !== serial) return;
    const item = typeof index === "number" && Number.isInteger(index) ? pending[index] : undefined;
    pending = undefined;
    if (item && item.type !== "separator" && item.enabled !== false) item.click?.();
  };
  const show = (_event: ElectronEvent, params: ContextMenuParams) => {
    pending = undefined;
    const template = contextMenuTemplateImpl(params, { contents, clipboard, openLink, origin, changeThis });
    if (!template.length) return;
    if (!ready || !params.frame || params.frame !== contents.mainFrame) {
      Menu.buildFromTemplate(template).popup({ window });
      return;
    }
    pending = template;
    const request: TextMenuRequest = {
      id: ++serial,
      x: params.x / contents.getZoomFactor(),
      y: params.y / contents.getZoomFactor(),
      items: template.map(item => item.type === "separator" ? null : {
        label: item.label,
        enabled: item.enabled !== false,
        shortcut: item.accelerator?.replace("CmdOrCtrl", process.platform === "darwin" ? "⌘" : "Ctrl") ?? "",
      }),
    };
    contents.send("elpis:text-menu", request);
  };
  ipcMain?.on("elpis:text-menu", receive);
  contents.on("did-navigate", reset);
  contents.on("context-menu", show);
  return () => {
    reset();
    ipcMain?.removeListener("elpis:text-menu", receive);
    contents.removeListener("did-navigate", reset);
    contents.removeListener("context-menu", show);
  };
}

export declare const contextMenuTemplate: typeof contextMenuTemplateImpl;
export declare const attachContextMenu: typeof attachContextMenuImpl;
module.exports = { contextMenuTemplate: contextMenuTemplateImpl, attachContextMenu: attachContextMenuImpl };
