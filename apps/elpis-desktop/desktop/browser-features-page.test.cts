const test = require("node:test");
const assert = require("node:assert/strict");
const { preloadPath }: typeof import("./preload-path.cts") = require("./preload-path.cts");
const { fixture, pick, settle, picked }: import("./browser-features.fixtures.cts").Fixtures = require("./browser-features.fixtures.cts");

test("each tab page gets the annotation preload in a sandbox with context isolation", () => {
  const f = fixture();
  f.browser.open("https://example.com");
  const preferences = f.views[0]!.options.webPreferences;
  assert.equal(preferences.preload, preloadPath("browser-page-preload"));
  assert.equal(preferences.sandbox, true);
  assert.equal(preferences.contextIsolation, true);
  assert.equal(preferences.nodeIntegration, false);
});

test("losing the agent page keeps the selected tab and its saved audio setting", async () => {
  const f = fixture();
  try {
    const mine = f.browser.open("https://example.com/mine");
    await f.command("mute", { id: mine, value: true });
    await f.browser.agent.call("browser_open", { url: "https://example.com/agent" });
    await settle();
    assert.equal(f.browser.snapshot().agent.tabId, f.state().tabs[1]!.id);

    // Electron detaches the page from its view before delivering destroyed.
    Reflect.deleteProperty(f.views[1]!, "webContents");
    f.pages[1]!.emit("destroyed");
    assert.equal(f.browser.snapshot().agent.tabId, null);
    assert.equal(f.browser.snapshot().activeId, mine);
    assert.deepEqual(f.state().tabs.map(tab => tab.id), [mine]);
    assert.deepEqual(f.browser.saved().tabs.map(tab => [tab.id, tab.muted]), [[mine, true]]);

    await f.browser.agent.call("browser_open", { url: "https://example.com/next" });
    const next = f.state().tabs[1]!.id;
    await f.command("close", { id: next });
    assert.equal(f.browser.snapshot().agent.tabId, null, "closing in the app releases control immediately");
    assert.equal(f.browser.snapshot().activeId, mine);
  } finally {
    f.browser.dispose();
  }
});

test("theme: every tab page takes the app background when it opens and again on each theme change, so a blank tab is never white", async () => {
  const dark = "rgb(10, 11, 13)",
    light = "rgb(251, 251, 250)";
  const f = fixture();
  f.browser.open("https://example.com");
  assert.equal(f.views[0]!.background, undefined, "no colour is invented before the app reports its own");
  f.browser.setBackground(dark);
  assert.equal(f.views[0]!.background, dark, "a tab that is open follows the dark theme");
  f.browser.open();
  assert.equal(f.views[1]!.background, dark, "a new blank tab opens in the app background");
  await settle();
  assert.equal(f.pages[1]!.backgroundAtLoad, dark, "and has it before its first page loads");
  f.browser.setBackground(light);
  assert.deepEqual(
    f.views.map(view => view.background),
    [light, light],
    "every tab follows the switch to light",
  );
  f.views[0]!.background = "stale";
  f.pages[0]!.isDestroyed = () => true;
  f.browser.setBackground(dark);
  assert.equal(f.views[0]!.background, "stale", "a destroyed page is left alone");
  assert.equal(f.views[1]!.background, dark);
});

test("annotate: a click on the page becomes a numbered draft with a screenshot, then a comment the agent reads", async () => {
  const f = fixture();
  f.browser.open("https://example.com/login");
  const page = f.pages[0]!;
  f.fromPage(page, { type: "pick", pick });
  assert.equal(f.state()?.draft ?? null, null, "a page cannot start annotating by itself");
  await f.command("annotate");
  assert.equal(f.state().annotating, true);
  assert.equal(f.toPage(page, "state").at(-1)!.mode, true, "the page layer turns on");
  f.fromPage({ sender: {}, senderFrame: {} }, { type: "pick", pick });
  assert.equal(f.state().draft, null, "only the tab itself may report a selection");
  f.fromPage(page, { type: "pick", pick: { ...pick, kind: "script" } });
  assert.equal(f.state().draft, null, "malformed selections are dropped");
  const focusBefore = f.root.focused ?? 0;
  await picked(f, page);
  assert.deepEqual(f.state().draft, {
    id: "pick-1",
    number: 1,
    kind: "element",
    label: "button “Sign in”",
    body: "",
    editing: false,
  });
  assert.ok((f.root.focused ?? 0) > focusBefore, "typing goes to Elpis, not the page");
  assert.deepEqual(f.image.resized, { width: 1280, quality: "good" });
  await assert.rejects(() =>
    f.command("comment", { body: "   " }).then(result => {
      if (result.error) throw Error(result.error);
    }),
  );
  await f.command("comment", { body: "Make this the accent colour" });
  assert.equal(f.state().draft, null);
  assert.deepEqual(f.state().annotations, [
    { id: "pick-1", number: 1, kind: "element", label: "button “Sign in”", body: "Make this the accent colour" },
  ]);
  assert.equal(
    f.toPage(page, "state").at(-1)!.comments[0]!.anchor.selector,
    "#login > button.primary",
    "the page keeps a numbered marker",
  );

  await picked(f, page, {
    ...pick,
    id: "pick-2",
    kind: "region",
    name: null,
    immediateText: null,
    selector: null,
    rect: { x: 0, y: 300, width: 400, height: 100 },
  });
  await f.command("comment", { body: "Too much space" });
  await f.command("commentEdit", { id: "pick-1" });
  assert.equal(f.state().draft.editing, true);
  assert.equal(f.state().draft.body, "Make this the accent colour");
  await f.command("comment", { body: "Use the primary colour" });
  assert.equal(f.state().annotations[0]!.body, "Use the primary colour");
  assert.equal(f.state().annotations.length, 2);

  const { result } = await f.command("annotationsCollect", { value: "images" });
  assert.equal(result.count, 2);
  assert.match(result.text, /^# Browser comments:\n\n## User Comment 1\nBrowser\n/);
  assert.match(result.text, /Page URL: https:\/\/example\.com\/login\n/);
  assert.match(
    result.text,
    /## User Comment 2\n[\s\S]*Area rectangle: x=0, y=300, width=400, height=100\n[\s\S]*Comment:\nToo much space\n/,
  );
  assert.deepEqual(
    result.images.map(item => [item.number, item.dataUrl]),
    [
      [1, `data:image/jpeg;base64,${Buffer.from("jpeg-82").toString("base64")}`],
      [2, `data:image/jpeg;base64,${Buffer.from("jpeg-82").toString("base64")}`],
    ],
  );
  assert.equal(f.state().annotations.length, 2, "collecting does not lose comments if the message cannot be sent");
  await f.command("annotationsSent");
  assert.deepEqual(f.state().annotations, []);
  assert.equal(f.state().annotating, false, "sending ends annotation mode");
});

test("annotations: delete renumbers, discard clears, markers hide, Escape in the page cancels then exits", async () => {
  const f = fixture();
  f.browser.open("https://example.com");
  const page = f.pages[0]!;
  await f.command("annotate");
  for (const id of ["a", "b", "c"]) {
    await picked(f, page, { ...pick, id });
    await f.command("comment", { body: `note ${id}` });
  }
  await f.command("commentDelete", { id: "a" });
  assert.deepEqual(
    f.state().annotations.map(item => [item.id, item.number]),
    [
      ["b", 1],
      ["c", 2],
    ],
  );
  await f.command("markers");
  assert.equal(f.state().markersVisible, false);
  assert.equal(f.toPage(page, "state").at(-1)!.markersVisible, false);
  await picked(f, page, { ...pick, id: "d" });
  f.fromPage(page, { type: "cancel" });
  assert.equal(f.state().draft, null);
  assert.equal(f.state().annotating, true);
  f.fromPage(page, { type: "exit" });
  assert.equal(f.state().annotating, false);
  assert.equal(f.state().annotations.length, 2, "leaving keeps pending comments, as in ChatGPT");
  f.fromPage(page, { type: "edit", id: "b" });
  assert.equal(f.state().draft, null, "markers open comments only while annotating");
  await f.command("annotate");
  f.fromPage(page, { type: "edit", id: "b" });
  assert.equal(f.state().draft.id, "b");
  await f.command("annotationsDiscard");
  assert.deepEqual(f.state().annotations, []);
  assert.equal(f.state().draft, null);
  for (let index = 0; index < 13; index++) {
    await picked(f, page, { ...pick, id: `n${index}` }).catch(() => {});
    if (f.state().draft) await f.command("comment", { body: "x" });
  }
  assert.equal(f.state().annotations.length, 12, "twelve comments per page, one screenshot sheet");
});

test("the page menu offers links, navigation, Comment and Inspect; Comment annotates what was clicked", async () => {
  const f = fixture();
  f.browser.open("https://example.com");
  const page = f.pages[0]!;
  page.emit(
    "context-menu",
    {},
    { x: 40, y: 50, linkURL: "https://example.com/docs", editFlags: {}, selectionText: "", mediaType: "none" },
  );
  const labels = f.menus
    .at(-1)!
    .filter(item => item.label)
    .map(item => item.label);
  assert.deepEqual(labels, [
    "Open link",
    "Copy link",
    "Open link in external browser",
    "Back",
    "Forward",
    "Reload",
    "Comment",
    "Inspect",
  ]);
  const item = (label: string) => f.menus.at(-1)!.find(entry => entry.label === label)!;
  assert.equal(item("Forward").enabled, false);
  item("Copy link").click();
  await settle();
  assert.equal(f.clipboard.text, "https://example.com/docs");
  item("Open link in external browser").click();
  assert.deepEqual(f.externals, ["https://example.com/docs"]);
  item("Open link").click();
  assert.equal(f.state().tabs.length, 2);
  assert.equal(f.state().tabs[1]!.url, "https://example.com/docs");
  page.emit(
    "context-menu",
    {},
    { x: 40, y: 50, linkURL: "", editFlags: { canCopy: true }, selectionText: "hello", mediaType: "none" },
  );
  assert.deepEqual(
    f.menus
      .at(-1)!
      .filter(entry => entry.label)
      .map(entry => entry.label),
    ["Copy", "Back", "Forward", "Reload", "Comment", "Inspect"],
  );
  await f.command("select", { id: f.state().tabs[0]!.id });
  f.menus
    .at(-1)!
    .find(entry => entry.label === "Comment")!
    .click();
  assert.equal(f.state().annotating, true);
  assert.deepEqual(f.toPage(page, "pickAt").at(-1), { type: "pickAt", x: 40, y: 50 });
  f.menus
    .at(-1)!
    .find(entry => entry.label === "Inspect")!
    .click();
  assert.deepEqual(page.inspected, [40, 50]);
});

test("zoom, find in page, print, screenshots, hard reload and clearing data", async () => {
  const f = fixture();
  f.browser.open("https://example.com");
  const page = f.pages[0]!;
  await f.command("zoom", { value: "in" });
  assert.equal(page.zoom, 1.1);
  assert.equal(f.state().tabs[0]!.zoom, 110);
  page.emit(
    "before-input-event",
    { preventDefault() {} },
    { type: "keyDown", key: "=", control: true, meta: false, alt: false, shift: false },
  );
  assert.equal(page.zoom, 1.25, "Ctrl+= on the page zooms in");
  page.emit(
    "before-input-event",
    { preventDefault() {} },
    { type: "keyDown", key: "0", control: true, meta: false, alt: false, shift: false },
  );
  assert.equal(f.state().tabs[0]!.zoom, 100);

  page.emit(
    "before-input-event",
    { preventDefault() {} },
    { type: "keyDown", key: "f", control: true, meta: false, alt: false, shift: false },
  );
  assert.equal(f.state().find.open, true);
  assert.ok(f.state().find.focus > 0, "Ctrl+F on the page opens and focuses the find bar");
  await f.command("find", { text: "cache" });
  await f.command("find", { text: "cache" });
  await f.command("find", { text: "cache", value: "previous" });
  assert.deepEqual(page.finds, [
    ["cache", { forward: true, findNext: true }],
    ["cache", { forward: true, findNext: false }],
    ["cache", { forward: false, findNext: false }],
  ]);
  page.emit("found-in-page", {}, { requestId: 3, activeMatchOrdinal: 2, matches: 7, finalUpdate: true });
  assert.deepEqual({ ...f.state().find, focus: 0 }, { open: true, text: "cache", matches: 7, active: 2, focus: 0 });
  await f.command("findClose");
  assert.equal(page.stopped, "keepSelection");
  assert.equal(f.state().find.open, false);

  await f.command("print");
  assert.equal(page.printed, true);
  await f.command("screenshot", { value: "copy" });
  assert.equal(f.clipboard.image, f.image);
  const attached = await f.command("screenshot", { value: "attach" });
  assert.match(attached.result.image, /^data:image\/jpeg;base64,/);
  page.emit(
    "before-input-event",
    { preventDefault() {} },
    { type: "keyDown", key: "R", control: true, meta: false, alt: false, shift: true },
  );
  assert.equal(page.hard, true, "Ctrl+Shift+R reloads without the cache");
  page.emit(
    "before-input-event",
    { preventDefault() {} },
    { type: "keyDown", key: "ArrowLeft", control: false, meta: false, alt: true, shift: false },
  );
  assert.equal(page.back, true, "Alt+Left goes back");
  await f.command("clearData", { value: "cookies" });
  assert.deepEqual(f.browserSession.cleared, { storages: ["cookies"] });
  await f.command("clearData", { value: "cache" });
  assert.equal(f.browserSession.cacheCleared, true);
  await f.command("devtools");
  assert.deepEqual(page.devtools, { mode: "detach" });
});

test("a failed load reports its cause; a new navigation clears it; addresses carry their security", async () => {
  const f = fixture();
  f.browser.open("http://localhost:3000/");
  const page = f.pages[0]!;
  assert.equal(f.state().tabs[0]!.security, "local");
  page.emit("did-fail-load", {}, -102, "ERR_CONNECTION_REFUSED", "http://localhost:3000/", true);
  assert.equal(f.state().tabs[0]!.failure.summary, "localhost refused to connect");
  page.emit("did-start-navigation", {}, "http://localhost:3000/", false, true);
  assert.equal(f.state().tabs[0]!.failure, null);
  page.emit("did-navigate", {}, "http://example.com/");
  assert.equal(f.state().tabs[0]!.security, "insecure");
});

test("tab menu commands insert beside the target and preserve renamed/muted pages on restore", async () => {
  const f = fixture();
  f.browser.open("https://a.example/");
  f.browser.open("https://b.example/");
  const [first, second] = f.state().tabs;
  await f.command("new", { id: first!.id });
  assert.deepEqual(
    f.state().tabs.map(tab => tab.url),
    ["https://a.example/", "about:blank", "https://b.example/"],
  );
  await f.command("duplicate", { id: first!.id });
  assert.deepEqual(
    f.state().tabs.map(tab => tab.url),
    ["https://a.example/", "https://a.example/", "about:blank", "https://b.example/"],
  );
  await f.command("copyUrl", { id: first!.id });
  assert.equal(f.clipboard.text, "https://a.example/");
  await f.command("rename", { id: first!.id, text: "My reference" });
  f.pages[0]!.emit("page-title-updated", {}, "Site changed its title");
  assert.equal(f.state().tabs[0]!.title, "My reference", "the person’s label wins over later page titles");
  await f.command("mute", { id: first!.id, value: true });
  assert.equal(f.pages[0]!.muted, true);
  assert.equal(f.state().tabs[0]!.muted, true);
  assert.equal(f.state().tabs.find(tab => tab.id === second!.id)!.muted, false, "other tabs keep their audio");
  const saved = f.browser.saved(),
    restored = fixture();
  await restored.browser.restore(saved as Parameters<typeof restored.browser.restore>[0]);
  assert.equal(restored.state().tabs[0]!.title, "My reference");
  assert.equal(restored.state().tabs[0]!.muted, true);
  assert.equal(restored.pages[0]!.muted, true, "restore actually mutes the native page");
  await restored.command("rename", { id: first!.id, text: "   " });
  await restored.command("select", { id: first!.id });
  await new Promise<void>(resolve => setImmediate(resolve)); // No page can publish a title before its first load.
  restored.pages[0]!.emit("page-title-updated", {}, "Fresh page title");
  assert.equal(restored.state().tabs[0]!.title, "Fresh page title", "clearing a custom name resumes page titles");
  assert.match((await restored.command("rename", { id: first!.id, text: "x".repeat(201) })).error, /Invalid/);
  f.browser.dispose();
  restored.browser.dispose();
});

test("Ctrl+T, Ctrl+W and Ctrl+Tab in Elpis’s own window are left to the chat tabs; on a page they act on the side panel’s page tabs", () => {
  const f = fixture();
  f.browser.open("https://a.test");
  f.browser.open("https://b.test");
  assert.equal(f.state().visible, true);
  let prevented = 0;
  const event = {
    preventDefault() {
      prevented++;
    },
  };
  const key = (name: string, extra = {}) => ({
    type: "keyDown",
    key: name,
    control: true,
    meta: false,
    alt: false,
    shift: false,
    ...extra,
  });
  for (const name of ["t", "w", "Tab"]) f.root.emit("before-input-event", event, key(name));
  assert.equal(prevented, 0, "the renderer gets these keys");
  assert.equal(f.state().tabs.length, 2);
  const focused = f.state().focusAddress;
  f.root.emit("before-input-event", event, key("l"));
  assert.equal(f.state().focusAddress, focused + 1, "Ctrl+L still focuses the address bar");
  f.pages[1]!.emit("before-input-event", event, key("w"));
  assert.equal(f.state().tabs.length, 1, "Ctrl+W on a page closes that page tab");
  f.pages[0]!.emit("before-input-event", event, key("t"));
  assert.equal(f.state().tabs.length, 2, "Ctrl+T on a page opens a page tab");
});

test("Ctrl+Shift+F on a page asks the window for full view instead of opening find; in Elpis’s own window the renderer takes the key", () => {
  const f = fixture();
  f.browser.open("https://a.test");
  assert.equal(f.state().fullView, 0);
  let prevented = 0;
  const event = {
    preventDefault() {
      prevented++;
    },
  };
  const key = (name: string, extra = {}) => ({
    type: "keyDown",
    key: name,
    control: true,
    meta: false,
    alt: false,
    shift: false,
    ...extra,
  });
  f.root.emit("before-input-event", event, key("F", { shift: true }));
  assert.equal(prevented, 0, "the renderer gets the key from its own window");
  assert.equal(f.state().fullView, 0);
  f.pages[0]!.emit("before-input-event", event, key("F", { shift: true }));
  assert.equal(f.state().fullView, 1, "a request the window answers by toggling full view");
  assert.equal(prevented, 1, "the page does not get the key");
  assert.equal(f.state().find.open, false, "Ctrl+Shift+F is not Ctrl+F");
  f.pages[0]!.emit("before-input-event", event, key("f"));
  assert.equal(f.state().find.open, true, "Ctrl+F still opens find");
  assert.equal(f.state().fullView, 1);
});
