"use strict";
import type {} from "node:test";
type Item = {
  type?: string;
  label?: string;
  enabled?: boolean;
  accelerator?: string;
  registerAccelerator?: boolean;
  click?: () => void;
};
const test = require("node:test");
const assert = require("node:assert/strict");
const { contextMenuTemplate, attachContextMenu } = require("./context-menu.cts");

const ORIGIN = "http://127.0.0.1:45001";
const flags = (over = {}) => ({
  canCut: false,
  canCopy: false,
  canPaste: false,
  canSelectAll: true,
  canUndo: false,
  canRedo: false,
  canDelete: false,
  canEditRichly: false,
  ...over,
});
const params = (over = {}) => ({
  x: 40,
  y: 50,
  isEditable: false,
  selectionText: "",
  misspelledWord: "",
  dictionarySuggestions: [],
  linkURL: "",
  linkText: "",
  srcURL: "",
  mediaType: "none",
  editFlags: flags(),
  ...over,
});

function setup() {
  const calls: (string | (string | number)[])[] = [];
  const contents: Record<string, unknown> = {};
  for (const name of ["cut", "copy", "paste", "selectAll"]) contents[name] = () => calls.push(name);
  contents.replaceMisspelling = (word: string) => calls.push(["replaceMisspelling", word]);
  contents.copyImageAt = (x: number, y: number) => calls.push(["copyImageAt", x, y]);
  contents.downloadURL = (url: string) => calls.push(["downloadURL", url]);
  contents.session = { addWordToSpellCheckerDictionary: (word: string) => calls.push(["learn", word]) };
  const clipboard = { writeText: (text: string) => calls.push(["writeText", text]) };
  const openLink = (url: string) => calls.push(["openLink", url]);
  const template = (over: Record<string, unknown> = {}): Item[] =>
    contextMenuTemplate(params(over), { contents, clipboard, openLink, origin: ORIGIN });
  const labels = (items: Item[]) => items.map(item => (item.type === "separator" ? "|" : item.label));
  return { calls, template, labels, contents, clipboard, openLink };
}
const click = (items: Item[], label: string) => items.find(item => item.label === label)!.click!();

test("a click on plain page text with nothing selected shows no menu", () => {
  assert.deepEqual(setup().template(), []);
});

test("selected text outside a field offers Copy only", () => {
  const { template, labels, calls } = setup();
  const items = template({ selectionText: "a sentence", editFlags: flags({ canCopy: true }) });
  assert.deepEqual(labels(items), ["Copy"]);
  assert.equal(items[0]!.enabled, true);
  click(items, "Copy");
  assert.deepEqual(calls, ["copy"]);
});

test("an editable field offers Cut, Copy, Paste and Select all, enabled by what the field can do", () => {
  const { template, labels, calls } = setup();
  const empty = template({ isEditable: true, editFlags: flags({ canPaste: true }) });
  assert.deepEqual(labels(empty), ["Cut", "Copy", "Paste", "Select all"]);
  assert.deepEqual(
    empty.map(item => item.enabled),
    [false, false, true, true],
  );
  const selected = template({
    isEditable: true,
    selectionText: "abc",
    editFlags: flags({ canCut: true, canCopy: true, canPaste: true }),
  });
  assert.deepEqual(
    selected.map(item => item.enabled),
    [true, true, true, true],
  );
  for (const label of ["Cut", "Copy", "Paste", "Select all"]) click(selected, label);
  assert.deepEqual(calls, ["cut", "copy", "paste", "selectAll"]);
  assert.deepEqual(
    selected.map(item => item.accelerator),
    ["CmdOrCtrl+X", "CmdOrCtrl+C", "CmdOrCtrl+V", "CmdOrCtrl+A"],
  );
  assert.ok(
    selected.every(item => item.registerAccelerator === false),
    "the shortcut is shown; the application menu still owns it",
  );
});

test("a misspelled word lists the dictionary suggestions first, then Learn spelling", () => {
  const { template, labels, calls } = setup();
  const items = template({
    isEditable: true,
    selectionText: "teh",
    misspelledWord: "teh",
    dictionarySuggestions: ["the", "ten"],
    editFlags: flags({ canCut: true, canCopy: true, canPaste: true }),
  });
  assert.deepEqual(labels(items), ["the", "ten", "|", "Learn spelling", "|", "Cut", "Copy", "Paste", "Select all"]);
  click(items, "ten");
  click(items, "Learn spelling");
  assert.deepEqual(calls, [
    ["replaceMisspelling", "ten"],
    ["learn", "teh"],
  ]);
  const none = template({ isEditable: true, misspelledWord: "zzqx", dictionarySuggestions: [] });
  assert.deepEqual(labels(none).slice(0, 3), ["No guesses found", "|", "Learn spelling"]);
  assert.equal(none[0]!.enabled, false);
});

test("a misspelling outside an editable field is not offered a correction", () => {
  const { template, labels } = setup();
  assert.deepEqual(
    labels(
      template({
        selectionText: "teh",
        misspelledWord: "teh",
        dictionarySuggestions: ["the"],
        editFlags: flags({ canCopy: true }),
      }),
    ),
    ["Copy"],
  );
});

test("an outside link offers Open link and Copy link", () => {
  const { template, labels, calls } = setup();
  const items = template({ linkURL: "https://example.com/docs", linkText: "docs" });
  assert.deepEqual(labels(items), ["Open link", "Copy link"]);
  click(items, "Open link");
  click(items, "Copy link");
  assert.deepEqual(calls, [
    ["openLink", "https://example.com/docs"],
    ["writeText", "https://example.com/docs"],
  ]);
});

test("links into the app itself, files and scripts get no link items", () => {
  const { template } = setup();
  for (const linkURL of [`${ORIGIN}/Users/me/report.md:12`, "file:///etc/passwd", "javascript:alert(1)", "not a url"])
    assert.deepEqual(template({ linkURL }), [], linkURL);
});

test("selected text inside a link shows Copy before the link items", () => {
  const { template, labels } = setup();
  assert.deepEqual(
    labels(template({ linkURL: "https://example.com", selectionText: "example", editFlags: flags({ canCopy: true }) })),
    ["Copy", "|", "Open link", "Copy link"],
  );
});

test("an image offers Copy image and Save image as", () => {
  const { template, labels, calls } = setup();
  const items = template({ mediaType: "image", srcURL: `${ORIGIN}/api/threads/t1/media/0`, x: 12, y: 34 });
  assert.deepEqual(labels(items), ["Copy image", "Save image as…"]);
  click(items, "Copy image");
  click(items, "Save image as…");
  assert.deepEqual(calls, [
    ["copyImageAt", 12, 34],
    ["downloadURL", `${ORIGIN}/api/threads/t1/media/0`],
  ]);
  assert.deepEqual(labels(template({ mediaType: "image", srcURL: "data:image/png;base64,AAAA" })), [
    "Copy image",
    "Save image as…",
  ]);
  assert.deepEqual(
    labels(template({ mediaType: "image", srcURL: "file:///etc/passwd" })),
    ["Copy image"],
    "only a fetchable address can be saved",
  );
});

test("groups are separated once, never first, last or twice in a row", () => {
  const { template, labels } = setup();
  const items = template({
    isEditable: true,
    selectionText: "x",
    misspelledWord: "x",
    linkURL: "https://example.com",
    mediaType: "image",
    srcURL: "https://example.com/a.png",
    editFlags: flags({ canCopy: true }),
  });
  const shown = labels(items);
  assert.notEqual(shown[0], "|");
  assert.notEqual(shown.at(-1), "|");
  assert.ok(!shown.some((entry, index) => entry === "|" && shown[index + 1] === "|"));
});

test("the menu is attached to a window and pops up only when it has items", () => {
  const { openLink, clipboard } = setup();
  const listeners = new Map<string, (...args: unknown[]) => void>(),
    popups: { template: Item[]; options: unknown }[] = [];
  const contents = {
    session: {},
    on: (name: string, listener: (...args: unknown[]) => void) => listeners.set(name, listener),
    removeListener: (name: string, listener: (...args: unknown[]) => void) => {
      if (listeners.get(name) === listener) listeners.delete(name);
    },
    copy() {},
  };
  const Menu = {
    buildFromTemplate: (template: Item[]) => ({
      template,
      popup: (options: unknown) => popups.push({ template, options }),
    }),
  };
  const window = { id: 7 };
  const dispose = attachContextMenu(contents, { Menu, clipboard, openLink, origin: ORIGIN, window });
  listeners.get("context-menu")!({}, params());
  assert.deepEqual(popups, [], "nothing to show");
  listeners.get("context-menu")!({}, params({ selectionText: "x", editFlags: flags({ canCopy: true }) }));
  assert.equal(popups.length, 1);
  assert.deepEqual(popups[0]!.options, { window });
  assert.deepEqual(
    popups[0]!.template.map(item => item.label),
    ["Copy"],
  );
  dispose();
  assert.equal(listeners.size, 0);
});

test("the app can choose only an enabled item from its own latest text menu, once", () => {
  const { calls, contents, openLink, clipboard } = setup();
  const { EventEmitter } = require("node:events");
  const ipcMain = new EventEmitter();
  const frame = { url: ORIGIN + "/" };
  type Request = { id: number; x: number; items: ({ label: string; enabled: boolean } | null)[] };
  const sent: Request[] = [];
  let fallback = 0;
  const host = Object.assign(new EventEmitter(), contents, {
    mainFrame: frame,
    getZoomFactor: () => 1.25,
    send: (_name: string, request: Request) => sent.push(request),
  });
  const Menu = { buildFromTemplate: () => ({ popup: () => fallback++ }) };
  const dispose = attachContextMenu(host, { Menu, window: {}, ipcMain, clipboard, openLink, origin: ORIGIN });
  const show = () => host.emit("context-menu", {}, params({
    frame, isEditable: true, x: 125, selectionText: "private draft", misspelledWord: "teh",
    dictionarySuggestions: ["the"], editFlags: flags({ canPaste: true }),
  }));
  const send = (id: string | number, index?: number, senderFrame = frame) =>
    ipcMain.emit("elpis:text-menu", { sender: host, senderFrame }, id, index);
  show();
  assert.equal(fallback, 1);
  send("ready");
  show();
  const first = sent[0]!;
  assert.equal(first.x, 100);
  assert.equal(JSON.stringify(first).includes("private draft"), false);
  assert.equal(first.items[0]?.label, "the");
  const cut = first.items.findIndex(item => item?.label === "Cut");
  assert.equal(first.items[cut]?.enabled, false);
  send(first.id, cut);
  show();
  const next = sent[1]!;
  send(first.id, 0);
  send(next.id, 0, { ...frame });
  assert.deepEqual(calls, []);
  send(next.id, 0);
  send(next.id, 0);
  assert.deepEqual(calls, [["replaceMisspelling", "the"]]);
  show();
  host.emit("did-navigate");
  send(sent[2]!.id, 0);
  show();
  assert.equal(fallback, 2);
  assert.equal(calls.length, 1);
  dispose();
  assert.equal(ipcMain.listenerCount("elpis:text-menu"), 0);
});
