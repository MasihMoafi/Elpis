import assert from "node:assert/strict";
import test from "node:test";
import { fixture, type MockClient, type Update } from "./love-spot-talk.fixtures.mts";
import { ScheduledInputs } from "./scheduled-inputs.mts";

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
