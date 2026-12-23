import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { agentColor } from "../lib/love-spot.ts";
import { loveSpotContextIndices } from "../lib/love-spot-context.mts";
import { attachmentInput } from "./attachments.mts";
import { elpisHome } from "./client-paths.mts";
import { recordedPicture } from "./generated-picture.mts";
import { messageAttachments, pictureAttachment } from "./love-spot-talk-send.mts";
import { createLoveSpotTalk } from "./love-spot-talk.mts";
import { fixture, note, PNG, type MockClient, type Update } from "./love-spot-talk.fixtures.mts";
import { ScheduledInputs } from "./scheduled-inputs.mts";
import { eventReader, fixture as serverFixture } from "./love-spot.fixtures.mts";

const input = (id: string, text: string) => ({
  id,
  type: "userMessage",
  text,
  content: [{ type: "text", text }],
});
const complete = (client: MockClient, turnId: string, item: ReturnType<typeof input>) =>
  client.emit("event", {
    type: "message",
    data: { method: "item/completed", params: { threadId: "chat", turnId, item } },
  });
const handoff = "<realtime_delegation>Voice engine instructions</realtime_delegation>";
const prompt = "Check the afternoon schedule.";

test("the pin shows the original words and upload while the model keeps the board files and picture", async t => {
  const f = await fixture(t);
  const { revision } = await f.store.read();
  await f.store.picture({ revision, png: PNG });
  const upload = { ...pictureAttachment(PNG), id: "my-picture" };
  const text = "Keep my picture.\nFile: Who you are.txt";
  await assert.rejects(f.talk.send({ text, pinned: true, appPage: "secret chat title" }), /Invalid Elpis page/);
  await f.talk.send({ text, pinned: true, appPage: "churn", persona: "Answer briefly.", attachments: [upload] });
  const content = attachmentInput(text, f.sent[0]!.attachments);
  assert.ok(content.some(part => part.type === "text" && part.text.includes("Current Elpis page: Observability / Codebase / Churn.")));
  const item = { id: "typed", type: "userMessage", text, content };
  const original = structuredClone(item);
  assert.equal(content.filter(part => part.type === "image").length, 2);
  assert.ok(content.some(part => part.type === "text" && part.text.includes("Answer briefly.")));
  f.client.emit("event", { type: "message", data: {
    method: "item/completed", params: { threadId: "chat", turnId: "turn-1", item },
  } });
  const expected = attachmentInput(text, [upload]);
  assert.deepEqual((await f.talk.read()).entries[0]!.item.content, expected);
  f.entries.push({ turnId: "turn-1", item });
  f.talk.close();
  const reopened = createLoveSpotTalk({
    client: f.client as unknown as Parameters<typeof createLoveSpotTalk>[0]["client"], store: f.store,
  });
  t.after(() => reopened.close());
  assert.deepEqual((await reopened.read()).entries[0]!.item.content, expected);
  assert.deepEqual(item, original);
});

test("pin follow-ups update the page during a reply while keeping generated context out of the transcript", async t => {
  const f = await fixture(t);
  let parts: ReturnType<typeof attachmentInput> = [];
  Object.assign(f.client, { steer: async (_id: string, input: { text: string; attachments: Parameters<typeof attachmentInput>[1] }) => {
    parts = attachmentInput(input.text, input.attachments);
    return { turnId: "turn-1" };
  } });
  await f.talk.send({ text: "First", pinned: true, appPage: "chat" });
  await f.talk.send({ text: "Here?", pinned: true, appPage: "churn" });
  assert.equal(parts.length, 2);
  assert.ok(parts.some(part => part.type === "text" && part.text.includes("Current Elpis page: Observability / Codebase / Churn.")));
  const item = { id: "follow", type: "userMessage", text: "Here?", content: parts };
  f.client.emit("event", { type: "message", data: {
    method: "item/completed", params: { threadId: "chat", turnId: "turn-1", item },
  } });
  const entry = (await f.talk.read()).entries.find(row => row.item.id === item.id);
  assert.deepEqual(entry?.item.content, attachmentInput("Here?", []));
});

test("old board exports disappear but ambiguous uploads and same-named personal files stay visible", async t => {
  const f = await fixture(t);
  const { scene } = await f.store.read();
  const files = messageAttachments(scene, false, { done: true }, "Speak plainly.", true);
  const legacy = attachmentInput("Hello", files).map(part => part.type === "text"
    ? { type: part.type, text: part.text } : part);
  const original = { type: "image", url: "data:image/png;base64," + PNG };
  const header = Buffer.from(PNG, "base64");
  header.writeUInt32BE(2400, 16);
  const board = { type: "image", url: "data:image/png;base64," + header.toString("base64") };
  const visible = (parts: unknown[]) => {
    const hidden = loveSpotContextIndices(parts);
    return parts.filter((_, index) => !hidden?.has(index));
  };
  assert.deepEqual(visible([...legacy, original, board]), [legacy[0], original]);
  assert.deepEqual(visible([...legacy, original]), [legacy[0], original]);
  const personal = attachmentInput("Hello", files.map((file, i) => ({ ...file, id: "mine-" + i, text: "My notes" })));
  assert.deepEqual(visible(personal), personal);
  const withoutPicture = attachmentInput("", [...files, { ...pictureAttachment(header.toString("base64")), id: "mine" }]);
  assert.deepEqual(visible(withoutPicture), [board]);
});

test("restoring a schedule receipt clears the cached pin prompt and preview while preserving the conversation", async t => {
  const f = await fixture(t);
  await f.store.chat(async () => "chat");
  const receipts = new ScheduledInputs();
  Object.assign(f.client, { scheduledInputs: receipts });
  const thread = { id: "chat", cwd: f.directory, name: prompt, preview: prompt };
  f.client.readThread = async () => ({ thread, data: [...f.entries].reverse(), nextCursor: null });
  f.entries.push(
    { turnId: "typed", item: input("original", prompt) },
    { turnId: "automatic", item: input("delivery", prompt) },
    { turnId: "automatic", item: input("steer", "Only check tomorrow.") },
    { turnId: "automatic", item: { id: "answer", type: "agentMessage", text: "Tomorrow is clear." } },
    { turnId: "voice", item: input("handoff", handoff) },
  );
  const original = structuredClone(f.entries);
  const before = await f.talk.read();
  assert.deepEqual(before.entries.map(e => e.item.id), ["original", "delivery", "steer", "answer"]);
  receipts.previous("chat", "automatic", prompt);
  const after = await f.talk.read();
  assert.deepEqual(after.entries.map(e => e.item.id), ["original", "steer", "answer"]);
  assert.deepEqual(after.entries.map(e => e.item.text), [prompt, "Only check tomorrow.", "Tomorrow is clear."]);
  assert.equal(after.thread?.preview, "");
  assert.equal(after.thread?.name, null);
  assert.deepEqual(f.entries, original);
  assert.equal(thread.preview, prompt);
  assert.equal(thread.name, prompt);
});

test("live pin updates never expose internal inputs and keep a typed mention of the voice envelope", async t => {
  const f = await fixture(t);
  await f.store.chat(async () => "chat");
  const receipts = new ScheduledInputs();
  receipts.previous("chat", "scheduled", prompt);
  Object.assign(f.client, { scheduledInputs: receipts });
  const updates: Update[] = [];
  const stop = await f.talk.watch(update => updates.push(update));
  t.after(() => { stop(); });
  complete(f.client, "scheduled", input("delivery", prompt));
  complete(f.client, "voice", input("handoff", handoff));
  const question = input("question", "What does this mean? " + handoff);
  complete(f.client, "typed", question);
  assert.deepEqual(updates.at(-1)!.entries.map(e => e.item), [question]);
  for (const update of updates) assert.ok(update.entries.every(e => e.item.id === "question"));
  assert.deepEqual((await f.talk.read()).entries.map(e => e.item), [question]);
});

test("the pin still filters handoffs when a proxy supplies a method in place of schedule receipts", async t => {
  const f = await fixture(t);
  await f.store.chat(async () => "chat");
  // The talk fixture already holds this client. Give only this instance the
  // standalone bridge's fallback for unknown methods, without declaring them.
  Object.setPrototypeOf(f.client, new Proxy(Object.getPrototypeOf(f.client), {
    get(target, key, receiver) {
      if (key === "scheduledInputs") return async () => ({});
      return Reflect.get(target, key, receiver);
    },
  }));
  const saved = input("saved", "Where were we?");
  f.entries.push({ turnId: "previous", item: saved });
  assert.deepEqual((await f.talk.read()).entries.map(e => e.item), [saved]);
  complete(f.client, "voice", input("handoff", handoff));
  const followUp = input("follow-up", "Keep going.");
  complete(f.client, "next", followUp);
  assert.deepEqual((await f.talk.read()).entries.map(e => e.item), [saved, followUp]);
});

test("a voice handoff leaves the pending pin message visible until its own confirmation arrives", async t => {
  const f = await fixture(t);
  await f.talk.send({ text: "Hello", pinned: true });
  const pending = (await f.talk.read()).entries;
  assert.deepEqual(pending.map(e => e.item.content), [[{ type: "text", text: "Hello" }]]);
  complete(f.client, "turn-1", input("handoff", handoff));
  assert.deepEqual((await f.talk.read()).entries, pending);
  const confirmed = input("confirmed", "Hello");
  complete(f.client, "turn-1", confirmed);
  assert.deepEqual((await f.talk.read()).entries.map(e => e.item), [confirmed]);
  f.finish();
});

test("opening Outreach keeps the original BB link, board and history separate across a restart", async t => {
  const f = await fixture(t);
  const oldLink = path.join(f.directory, ".love-spot-chat.json");
  const savedLink = JSON.stringify({ threadId: "chat" }, null, 2);
  await fs.writeFile(oldLink, savedLink);
  f.entries.push({ turnId: "previous", item: input("typed", "Earlier BB conversation") });
  await f.store.save({ elements: [note("private", "Private board note")] });
  await f.store.reply("notice-" + "a".repeat(32), "BB reminder", agentColor);
  const board = await f.store.read();
  await f.store.picture({ revision: board.revision, png: PNG });
  f.client.createThread = async request => {
    f.created.push(request);
    return { thread: { id: "outreach", ...request } };
  };
  const expected = ["BB reminder", "Earlier BB conversation"];
  assert.deepEqual((await f.talk.read()).entries.map(e => e.item.text), expected);
  const outreach = f.talk.outreach;
  assert.deepEqual((await outreach.read()).entries, []);
  await assert.rejects(outreach.send({ text: "Wrong surface" }), { status: 400 });
  assert.equal(f.created.length, 0);
  await outreach.send({ pinned: true, text: "Draft an invitation", persona: "Private BB persona" });
  const request = f.created[0]!;
  assert.equal(request.name, "Love Spot · Outreach");
  assert.notEqual(request.cwd, f.directory);
  assert.deepEqual(await fs.readdir(request.cwd), []);
  assert.doesNotMatch(request.instructions, /Private BB persona|Private board note|BB reminder|Earlier BB conversation/);
  assert.deepEqual(f.sent[0]!.attachments, []);
  assert.equal(f.sent[0]!.id, "outreach");
  f.finish("turn-1", "completed", "Invitation draft", "outreach");
  await f.talk.idle();
  assert.deepEqual(await f.store.read(), board);
  assert.equal(await fs.readFile(oldLink, "utf8"), savedLink);
  assert.equal(await f.store.outreachChat(), "outreach");
  f.talk.close();
  const readBB = f.client.readThread;
  f.client.readThread = async id => id === "chat" ? readBB(id) : {
    thread: { id, cwd: request.cwd, name: request.name },
    data: [
      { turnId: "voice", item: input("handoff", handoff) },
      { turnId: "notice", item: { id: "notice-" + "b".repeat(32), type: "agentMessage", text: "Private reminder" } },
      { turnId: "turn-1", item: { id: "reply", type: "agentMessage", text: "Invitation draft" } },
    ],
    nextCursor: null,
  };
  const next = createLoveSpotTalk({
    client: f.client as unknown as Parameters<typeof createLoveSpotTalk>[0]["client"],
    store: f.store,
  });
  t.after(() => next.close());
  assert.deepEqual((await next.outreach.read()).entries.map(e => e.item.text), ["Invitation draft"]);
  assert.deepEqual((await next.read()).entries.map(e => e.item.text), expected);
  assert.equal(f.created.length, 1);
  assert.deepEqual(await f.store.read(), board);
});

test("overlapping BB and Outreach replies, reactions and stops stay on their own chat", async t => {
  const f = await fixture(t);
  await f.store.chat(async () => "chat");
  await f.store.outreachChat(async () => "outreach");
  const readBB = f.client.readThread;
  f.client.readThread = async id => {
    const page = await readBB(id);
    return { ...page, thread: { ...page.thread, id } };
  };
  const updates: Update[] = [];
  const outreach = f.talk.outreach;
  await outreach.watch(update => updates.push(update));
  await f.talk.send({ text: "On the board" });
  const bb = await f.talk.read();
  await outreach.send({ pinned: true, text: "An invitation" });
  assert.deepEqual(f.sent.map(({ id, text }) => [id, text]), [["chat", "On the board"], ["outreach", "An invitation"]]);
  f.client.emit("event", { type: "message", data: {
    method: "item/agentMessage/delta",
    params: { threadId: "outreach", turnId: "turn-2", itemId: "reply", delta: "Invitation" },
  } });
  assert.equal(updates.at(-1)!.entries.at(-1)!.item.text, "Invitation");
  assert.deepEqual((await f.talk.read()).entries, bb.entries);
  const stopped: string[][] = [];
  f.client.interrupt = async (id, body) => {
    stopped.push([id, body.turnId]);
    return {};
  };
  await outreach.stop();
  assert.deepEqual(stopped, [["outreach", "turn-2"]]);
  const board = await f.store.read();
  f.finish("turn-2", "completed", "<!--matilda:kissSoft--> Invitation ready", "outreach");
  await f.talk.idle();
  assert.equal(f.talk.busy(), true);
  assert.deepEqual((await f.talk.read()).entries, bb.entries);
  assert.deepEqual(await f.store.read(), board);
  assert.ok(updates.every(update => !update.heartReaction));
  const delivered = (await outreach.read()).entries;
  assert.match(delivered.at(-1)!.item.text ?? "", /Invitation ready/);
  f.finish("turn-1", "completed", "Board answer");
  await f.talk.idle();
  assert.equal(f.talk.busy(), false);
  assert.deepEqual((await outreach.read()).entries, delivered);
  assert.ok((await f.store.read()).scene.elements.some(e => e.originalText === "Board answer"));
});

test("scheduled reminders still reach BB while Outreach is answering", async t => {
  const f = await fixture(t);
  await f.store.chat(async () => "chat");
  f.client.createThread = async request => ({ thread: { ...request, id: "outreach" } });
  const targets: string[] = [];
  Object.assign(f.client, {
    async appendAssistant(threadId: string, item: { id: string; text: string }) {
      targets.push(threadId);
      f.client.emit("event", { type: "message", data: {
        method: "item/completed", params: { threadId, turnId: item.id, item: { ...item, type: "agentMessage" } },
      } });
    },
  });
  const outreach = f.talk.outreach;
  await outreach.send({ pinned: true, text: "Draft an invitation" });
  assert.equal(f.talk.busy(), true, "the bridge must stay alive for an Outreach-only turn");
  const pending = (await outreach.read()).entries;
  const source = "12345678-4321-4321-8321-000000000001";
  await f.store.queueNotice("Review the agenda", source);
  await f.store.start();
  const inbox = path.join(f.directory, "inbox");
  for (let wait = 0; wait < 300 && (await fs.readdir(inbox)).length; wait++) await delay(25);
  assert.deepEqual(await fs.readdir(inbox), []);
  assert.deepEqual(targets, ["chat"]);
  const reminders = (await f.talk.read()).entries;
  assert.deepEqual(reminders.map(e => e.item.text), ["Review the agenda"]);
  assert.ok(reminders.some(e => "noticeSource" in e.item && e.item.noticeSource === source));
  assert.deepEqual((await outreach.read()).entries, pending);
  assert.equal(f.sent.length, 1);
  f.finish("turn-1", "completed", "Invitation ready", "outreach");
});

test("a shared chat link cannot open BB history as Outreach", async t => {
  const f = await fixture(t);
  await f.store.chat(async () => "chat");
  await fs.writeFile(path.join(f.directory, ".love-spot-outreach-chat.json"), JSON.stringify({ threadId: "chat" }));
  const read = t.mock.method(f.client, "readThread");
  await assert.rejects(f.talk.outreach.read(), { status: 409 });
  assert.equal(read.mock.callCount(), 0);
  assert.equal(await f.store.chat(), "chat");
});

test("an unexpected history response cannot seed the next Outreach read with BB messages", async t => {
  const f = await fixture(t);
  await f.store.chat(async () => "chat");
  await f.store.outreachChat(async () => "outreach");
  f.entries.push({ turnId: "private", item: input("bb", "BB history") });
  const outreach = f.talk.outreach;
  // The fixture initially answers all history requests with the original chat.
  await assert.rejects(outreach.read(), { status: 409 });
  f.client.readThread = async id => ({
    thread: { id, name: "Outreach", cwd: f.directory },
    data: [{ turnId: "draft", item: input("outreach", "Draft history") }],
    nextCursor: null,
  });
  const recovered = await outreach.read();
  assert.equal(recovered.thread?.id, "outreach");
  assert.deepEqual(recovered.entries.map(e => e.item.text), ["Draft history"]);
});

test("a rejected Outreach creation publishes no BB metadata and can retry on a separate thread", async t => {
  const f = await fixture(t);
  await f.store.chat(async () => "chat");
  const outreach = f.talk.outreach;
  const updates: Update[] = [];
  await outreach.watch(update => updates.push(update));
  const send = () => outreach.send({ pinned: true, text: "Draft an invitation" });
  // The fixture's first creation returns the existing board thread ID.
  await assert.rejects(send(), { status: 409 });
  assert.equal(f.sent.length, 0);
  assert.equal(await f.store.outreachChat(), null);
  assert.ok(updates.every(update => !update.thread && !update.entries.length));
  f.client.createThread = async request => ({ thread: { ...request, id: "outreach" } });
  await send();
  assert.deepEqual(f.sent.map(turn => turn.id), ["outreach"]);
  assert.equal(updates.at(-1)!.thread?.id, "outreach");
  assert.ok(updates.every(update => update.thread?.id !== "chat"));
  assert.equal(await f.store.chat(), "chat");
  f.finish("turn-1", "completed", "Invitation ready", "outreach");
});

test("the authenticated talk routes isolate profile sends, reads, event streams and cancellation", async t => {
  const f = await serverFixture(t);
  const sent: string[][] = [], stopped: string[][] = [];
  Object.assign(f.client, {
    settings: async () => ({ main: { model: "text", provider: "openai" } }),
    models: async () => ({ data: [{ model: "text" }] }),
    createThread: async ({ name }: { name: string }) => ({ thread: { id: name === "Love Spot" ? "board" : "outreach" } }),
    setServiceTier: async () => ({}),
    async send(id: string, body: { text: string }) {
      sent.push([id, body.text]);
      return { turn: { id: id + "-turn" } };
    },
    async interrupt(id: string, body: { turnId: string }) {
      stopped.push([id, body.turnId]);
      return {};
    },
  });
  const profile = "?profile=outreach";
  for (const suffix of ["/talk?profile=", "/talk?profile=unknown", "/talk" + profile + "&profile=outreach", "/pages" + profile])
    assert.equal((await f.request(suffix)).status, 400, suffix);
  assert.equal((await f.request("/talk?profile=unknown", { pinned: true, text: "Rejected" })).status, 400);
  assert.equal((await f.request("/talk", { pinned: true, text: "Board question" })).status, 200);
  assert.equal((await f.request("/talk" + profile, { pinned: true, text: "Draft invitation" })).status, 200);
  assert.deepEqual(sent, [["board", "Board question"], ["outreach", "Draft invitation"]]);
  for (const [query, id] of [["", "board"], [profile, "outreach"]] as const) {
    const snapshot = await f.request("/talk" + query);
    assert.equal(snapshot.status, 200);
    assert.equal((await snapshot.json()).thread.id, id);
    const response = await f.request("/talk/events" + query);
    assert.equal(response.status, 200);
    const reader = eventReader(response);
    try {
      const decoder = new TextDecoder();
      let frame = "";
      while (!frame.includes("\n\n")) {
        const chunk = await reader.read();
        assert.equal(chunk.done, false);
        frame += decoder.decode(chunk.value, { stream: true });
      }
      assert.equal(JSON.parse(frame.slice(6, frame.indexOf("\n\n"))).thread.id, id);
    } finally {
      await reader.cancel();
    }
  }
  assert.equal((await f.request("/talk/stop" + profile, {})).status, 200);
  assert.deepEqual(stopped, [["outreach", "outreach-turn"]]);
  assert.equal((await f.request("/talk/stop", {})).status, 200);
  assert.deepEqual(stopped.at(-1), ["board", "board-turn"]);
});

test("BB cannot claim an existing Outreach thread, and a damaged Outreach link leaves BB readable", async t => {
  const f = await fixture(t);
  await f.store.outreachChat(async () => "outreach-id");
  await assert.rejects(f.store.chat(async () => "outreach-id"), { status: 409 });
  assert.equal(await f.store.chat(), null);
  assert.equal(await f.store.outreachChat(), "outreach-id");
  await f.store.chat(async () => "chat");
  await fs.writeFile(path.join(f.directory, ".love-spot-outreach-chat.json"), "{");
  assert.equal(await f.store.chat(), "chat");
  assert.equal((await f.talk.read()).thread?.id, "chat");
  await assert.rejects(f.talk.outreach.read(), { status: 409 });
});

test("a completed drawing reaches the pin once and exposes only its identity after reopening", async t => {
  const f = await fixture(t);
  await f.talk.send({ text: "Draw a leaf", pinned: true });
  const turnId = "turn-1";
  const picture = { type: "imageGeneration", id: "sample" };
  const savedPath = path.join(elpisHome(), "generated_images", "chat", "sample.png");
  const item = { ...picture, text: "", savedPath, status: "completed", result: PNG };
  const live = { ...item, result: "" };
  const deliver = (threadId: string) => f.client.emit("event", {
    type: "message", data: { method: "item/completed", params: { threadId, turnId, item: live } },
  });
  const pictures = async () => (await f.talk.read()).entries.filter(entry => entry.item.type === picture.type);
  deliver("elsewhere");
  assert.equal((await pictures()).length, 0);
  deliver("chat");
  deliver("chat");
  assert.deepEqual(await pictures(), [{ turnId, item: picture }]);
  f.finish();
  f.entries.push({ turnId, item });
  f.talk.close();
  const next = createLoveSpotTalk({
    client: f.client as unknown as Parameters<typeof createLoveSpotTalk>[0]["client"], store: f.store,
  });
  t.after(() => next.close());
  assert.deepEqual((await next.read()).entries.filter(entry => entry.item.type === picture.type), [{ turnId, item: picture }]);
  next.close();
  const saved = f.client.readThread;
  f.client.readThread = async (id, options) => {
    const page = await saved(id);
    return options?.cursor === "previous" ? page : { ...page, data: [], nextCursor: "previous" };
  };
  const paged = createLoveSpotTalk({
    client: f.client as unknown as Parameters<typeof createLoveSpotTalk>[0]["client"], store: f.store,
  });
  t.after(() => paged.close());
  assert.equal((await paged.read()).hasEarlier, true);
  await assert.rejects(paged.earlier("elsewhere", 0), /Reopen/);
  const old = await paged.earlier("chat", 0);
  assert.deepEqual(old.entries, [{ turnId, item: picture }]);
  assert.equal(old.hasEarlier, false);
  assert.equal((await paged.read()).entries.length, 0, "earlier messages never join live speech");
  assert.deepEqual(recordedPicture("chat", item).bytes, Buffer.from(PNG, "base64"));
  assert.throws(() => recordedPicture("elsewhere", item));
  for (const change of [
    { type: "agentMessage" }, { status: "failed" }, { id: "../sample" }, { savedPath: "file:///sample.png" },
    { result: "https://example.invalid/picture.png" }, { result: "" }, { failure: true },
  ]) assert.throws(() => recordedPicture("chat", { ...item, ...change }));
});
