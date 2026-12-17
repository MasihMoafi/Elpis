"use strict";
const { preloadPath }: typeof import("./preload-path.cts") = require("./preload-path.cts");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const {
  openThreadArgument,
  createThreadOpener,
  createNewChatOpener,
}: typeof import("./open-thread.cts") = require("./open-thread.cts");

const id = "019a3b2c-1111-7222-8333-444455556666";

test("the TUI names a chat with --open-thread; anything else is ignored", () => {
  assert.equal(openThreadArgument(["/opt/electron", "/opt/app", "--open-thread", id]), id);
  assert.equal(openThreadArgument(["/opt/electron", `--open-thread=${id}`]), id);
  assert.equal(openThreadArgument(["/opt/electron", "/opt/app"]), null);
  assert.equal(openThreadArgument(["--open-thread", "../../etc/passwd"]), null);
  assert.equal(openThreadArgument(["--open-thread"]), null);
});

function host() {
  const mainFrame = { url: "http://127.0.0.1:45001/" },
    sent: unknown[][] = [];
  const webContents = { mainFrame, isDestroyed: () => false, send: (...args: unknown[]) => sent.push(args) };
  return {
    host: { webContents, isDestroyed: () => false },
    event: { sender: webContents, senderFrame: mainFrame },
    sent,
  };
}

test("a chat named at start-up or by a second launch opens once in the running window", async () => {
  const handlers = new Map<string, (event: unknown) => unknown>();
  const ipcMain = {
    handle: (name: string, handler: (event: unknown) => unknown) => handlers.set(name, handler),
    removeHandler: (name: string) => handlers.delete(name),
  };
  let permitted = true;
  const threads = createThreadOpener(id, () => permitted);
  const window = host();
  const dispose = threads.attach({
    host: window.host,
    origin: "http://127.0.0.1:45001",
    ipcMain,
  } as unknown as Parameters<typeof threads.attach>[0]);
  const take = handlers.get("elpis:open-thread:take")!;
  assert.equal(await take(window.event), id, "the start-up chat waits for the page");
  assert.equal(await take(window.event), null, "and opens once");
  threads.queue("second-chat");
  assert.deepEqual(window.sent, [["elpis:open-thread"]]);
  assert.equal(await take({ sender: {}, senderFrame: {} }), null, "another page cannot read it");
  assert.equal(await take(window.event), "second-chat");
  permitted = false;
  threads.queue("background");
  assert.equal(await take(window.event), null);
  threads.queue("bad id; rm");
  assert.equal(window.sent.length, 1);
  dispose();
  assert.equal(handlers.size, 0);
});

test("the preload hands the page each chat to open, including one queued before it loaded", async () => {
  const queue = [id],
    listeners = new Map<string, () => void>();
  let api:
    | {
        onOpenThread: (callback: (value: string) => void) => () => void;
        onNewChat: (callback: (value: string) => void) => () => void;
      }
    | undefined;
  const electron = {
    contextBridge: {
      exposeInMainWorld: (_name: string, value: typeof api) => {
        api = value;
      },
    },
    ipcRenderer: {
      sendSync: () => ({}),
      invoke: async (channel: string) => (channel === "elpis:open-thread:take" ? (queue.shift() ?? null) : undefined),
      on: (name: string, listener: () => void) => listeners.set(name, listener),
      removeListener: (name: string) => listeners.delete(name),
    },
  };
  vm.runInNewContext(fs.readFileSync(preloadPath("preload"), "utf8"), { require: () => electron });
  const opened: string[] = [];
  const stop = api!.onOpenThread((thread: string) => opened.push(thread));
  await new Promise(resolve => setTimeout(resolve, 10));
  queue.push("second-chat");
  listeners.get("elpis:open-thread")!();
  await new Promise(resolve => setTimeout(resolve, 10));
  stop();
  assert.deepEqual(opened, [id, "second-chat"]);
  assert.deepEqual([...listeners.keys()], ["elpis:state:changed"], "only the shared store subscription remains");
});

test("Quick Entry and the tray hand the page a new chat to open, with its text or none", async () => {
  const queue = ["Summarise the README"],
    listeners = new Map<string, () => void>();
  let api:
    | {
        onOpenThread: (callback: (value: string) => void) => () => void;
        onNewChat: (callback: (value: string) => void) => () => void;
      }
    | undefined;
  const electron = {
    contextBridge: {
      exposeInMainWorld: (_name: string, value: typeof api) => {
        api = value;
      },
    },
    ipcRenderer: {
      sendSync: () => ({}),
      invoke: async (channel: string) => (channel === "elpis:new-chat:take" ? (queue.shift() ?? null) : undefined),
      on: (name: string, listener: () => void) => listeners.set(name, listener),
      removeListener: (name: string) => listeners.delete(name),
    },
  };
  vm.runInNewContext(fs.readFileSync(preloadPath("preload"), "utf8"), { require: () => electron });
  const opened: string[] = [];
  const stop = api!.onNewChat((text: string) => opened.push(text));
  await new Promise(resolve => setTimeout(resolve, 10));
  queue.push("");
  listeners.get("elpis:new-chat")!();
  await new Promise(resolve => setTimeout(resolve, 10));
  stop();
  assert.deepEqual(opened, ["Summarise the README", ""], "the tray's New chat opens one without text");
  assert.deepEqual([...listeners.keys()], ["elpis:state:changed"], "only the shared store subscription remains");
});

test("a new chat waits in the main process until the page takes it; only text the composer could hold is kept", async () => {
  const handlers = new Map<string, (event: unknown) => unknown>();
  const ipcMain = {
    handle: (name: string, handler: (event: unknown) => unknown) => handlers.set(name, handler),
    removeHandler: (name: string) => handlers.delete(name),
  };
  const chats = createNewChatOpener(),
    window = host();
  chats.queue("before the window");
  chats.attach({ host: window.host, origin: "http://127.0.0.1:45001", ipcMain } as unknown as Parameters<
    typeof chats.attach
  >[0]);
  const take = handlers.get("elpis:new-chat:take")!;
  assert.equal(await take(window.event), "before the window");
  chats.queue("");
  chats.queue(42);
  chats.queue("x".repeat(16385));
  assert.deepEqual(window.sent, [["elpis:new-chat"]]);
  assert.equal(await take(window.event), "");
  assert.equal(await take({ sender: {}, senderFrame: {} }), null);
});

test("Zen pins one window, follows an explicit chat change and releases the command guard", () => {
  const { createZenFocus }: typeof import("./zen-focus.cts") = require("./zen-focus.cts");
  const home = fs.mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "zen-"));
  const file = require("node:path").join(home, "zen-focus.json");
  const focus = createZenFocus(home);
  const windowFor = (focused: boolean) => ({
    fullScreen: false, isFullScreen() { return this.fullScreen; },
    setFullScreen(value: boolean) { this.fullScreen = value; },
    pinned: false, isDestroyed: () => false, isFocused: () => focused,
    setAlwaysOnTop(value: boolean) { this.pinned = value; },
  });
  const a = windowFor(true), b = windowFor(false);
  try {
    b.fullScreen = true;
    focus.update(a, true, id);
    assert.equal(a.fullScreen, true);
    focus.update(a, true, null);
    focus.update(a, true, id);
    focus.update(b, true, "background");
    assert.equal(a.pinned, true);
    assert.equal(b.pinned, false);
    assert.equal(focus.allows("background"), false);
    assert.equal(focus.allows(id), true);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { pid: process.pid, threadId: id });
    focus.focus(b);
    assert.equal(a.pinned, false);
    assert.equal(b.pinned, true);
    assert.equal(focus.allows("background"), true);
    focus.update(b, true, null);
    assert.equal(focus.allows("background"), false);
    focus.update(b, false, null);
    assert.equal(b.pinned, false);
    assert.equal(b.fullScreen, true, "Zen must preserve an existing full-screen window");
    assert.equal(focus.allows(id), true);
    assert.equal(fs.existsSync(file), false);
    focus.update(a, true, id);
    focus.release(a);
    assert.equal(a.fullScreen, false, "changing chat must preserve the initial window state");
    assert.equal(fs.existsSync(file), false);
    focus.update(a, true, id);
    a.fullScreen = false;
    assert.equal(focus.leftFullScreen(a), true);
    assert.equal(a.pinned, false);
    assert.equal(focus.leftFullScreen(a), false);
    assert.equal(fs.existsSync(file), false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
