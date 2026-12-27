import test from "node:test";
import assert from "node:assert/strict";
import { required, CHAT, SPEECH, OTHER, offer, until, fixture } from "./read-aloud.fixtures.mts";

test("a speech thread warmed when a chat's reply actions show is used by its next Read aloud; another chat's is closed", async t => {
  const f = await fixture(t);
  Object.assign(f.state, { provider: "openai", model: "claude/opus" });
  assert.equal((await f.post("voice/read-aloud/warm", { threadId: CHAT })).status, 200);
  await f.post("voice/read-aloud/warm", { threadId: CHAT });
  assert.equal(f.methods("thread/start").length, 1, "one warm thread per chat, however often the actions show");
  const { controller, reader, next } = await f.open("Warm words.");
  assert.equal((await next()).type, "session");
  assert.equal((await next()).type, "sdp");
  assert.equal(f.methods("thread/start").length, 1, "Read aloud uses the warm thread");
  assert.equal(required(f.methods("thread/realtime/start")[0]).params.threadId, SPEECH);
  controller.abort();
  await reader.cancel().catch(() => {});
  await until(() => f.methods("thread/unsubscribe").length === 1);
  // A thread warmed for another chat is not used here and is closed when this chat warms its own.
  await f.post("voice/read-aloud/warm", { threadId: OTHER });
  await f.post("voice/read-aloud/warm", { threadId: CHAT });
  assert.equal(f.methods("thread/start").length, 3);
  await until(() => f.methods("thread/unsubscribe").length === 2, "the other chat's warm thread is closed");
  assert.equal((await f.post("voice/read-aloud/warm", { threadId: "not a thread" })).status, 400);
});

test("saving another voice retires a warmed reader before the next reply", async t => {
  const f = await fixture(t);
  await f.post("voice/read-aloud/warm", { threadId: CHAT });
  assert.equal((await f.client.voiceStatus()).voice, "juniper");
  assert.equal((await f.post("voice/choice", { voice: "sol" })).status, 200);
  assert.equal((await f.client.voiceStatus()).voice, "sol");
  await until(() => f.methods("thread/unsubscribe").length === 1);
  const { controller, reader, next } = await f.open("Read with Sol.");
  await next();
  assert.equal((await next()).type, "sdp");
  assert.equal(required(f.methods("thread/realtime/start")[0]).params.voice, "sol");
  controller.abort();
  await reader.cancel().catch(() => {});
});

test("the same choice controls the saved voice and each part of a growing reply", async t => {
  const f = await fixture(t);
  const choice = { source: "chatgpt", model: null, voice: "sol" };
  assert.equal((await f.post("read-aloud/settings", { ...choice, voice: "unknown" })).status, 400);
  assert.equal((await f.post("read-aloud/settings", choice)).status, 200);
  assert.equal((await f.client.voiceStatus()).voice, "sol");
  const { controller, reader, next } = await f.open("First.", { streaming: true });
  const session = await next();
  assert.equal((await next()).type, "sdp");
  assert.equal(required(f.methods("thread/realtime/start")[0]).params.voice, "sol");
  await f.post("voice/read-aloud/ready", { id: session.id });
  await until(() => f.methods("thread/realtime/appendSpeech").length === 1);
  assert.equal((await f.post("voice/read-aloud/more", { id: session.id, text: "Second." })).status, 200);
  f.notify("thread/realtime/transcript/done", { threadId: SPEECH, role: "assistant", text: "" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.methods("thread/realtime/appendSpeech").length, 1, "an empty output turn cannot consume the passage");
  f.notify("thread/realtime/transcript/delta", { threadId: SPEECH, role: "user", delta: "Read" });
  f.notify("thread/realtime/transcript/done", { threadId: SPEECH, role: "assistant", text: "Fi" });
  f.notify("thread/realtime/transcript/done", { threadId: SPEECH, role: "user", text: "Read the passage." });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.methods("thread/realtime/appendSpeech").length, 1, "an interrupted partial transcript cannot advance the queue");
  f.notify("thread/realtime/transcript/done", { threadId: SPEECH, role: "assistant", text: "First." });
  await until(() => f.methods("thread/realtime/appendSpeech").length === 2);
  assert.equal((await f.post("voice/read-aloud/more", { id: session.id, done: true })).status, 200);
  f.notify("thread/realtime/transcript/delta", { threadId: SPEECH, role: "assistant", delta: "Second." });
  f.notify("thread/realtime/transcript/done", { threadId: SPEECH, role: "assistant", text: "" });
  assert.equal((await next()).type, "complete");
  assert.deepEqual(f.methods("thread/realtime/appendSpeech").map(row => row.params.text), ["First.", "Second."]);
  assert.equal(f.methods("config/batchWrite").length, 1);
  controller.abort();
  await reader.cancel().catch(() => {});
});

test("an open Read aloud call reads a further reply without a new call; a finished call refuses it", async t => {
  const f = await fixture(t);
  const { controller, reader, next } = await f.open("First reply.");
  const session = await next();
  await next();
  await f.post("voice/read-aloud/ready", { id: session.id });
  await until(() => f.methods("thread/realtime/appendSpeech").length === 1);
  f.notify("thread/realtime/transcript/done", { threadId: SPEECH, role: "assistant", text: "First reply." });
  assert.equal((await next()).type, "complete");
  assert.equal((await f.post("voice/read-aloud/more", { id: session.id, text: "Second reply." })).status, 200);
  await until(() => f.methods("thread/realtime/appendSpeech").length === 2);
  assert.deepEqual(required(f.methods("thread/realtime/appendSpeech")[1]).params, {
    threadId: SPEECH,
    text: "Second reply.",
  });
  await until(() => f.controls.filter(e => e.type === "cue").length === 2, "the second reply is cued");
  f.notify("thread/realtime/transcript/done", { threadId: SPEECH, role: "assistant", text: "Second reply." });
  assert.equal((await next()).type, "complete", "the second reply completes on the same call");
  assert.equal(f.methods("thread/realtime/start").length, 1);
  assert.equal((await f.post("voice/read-aloud/more", { id: "stale", text: "x" })).status, 409);
  controller.abort();
  await reader.cancel().catch(() => {});
  await until(() => f.methods("thread/unsubscribe").length === 1);
  assert.equal(
    (await f.post("voice/read-aloud/more", { id: session.id, text: "Too late." })).status,
    409,
    "a closed call reads nothing more",
  );
});

test("a finished Read aloud call kept open yields to a new voice call instead of refusing it", async t => {
  const f = await fixture(t);
  const { reader, next } = await f.open("Done reading.");
  const session = await next();
  await next();
  await f.post("voice/read-aloud/ready", { id: session.id });
  await until(() => f.methods("thread/realtime/appendSpeech").length === 1);
  f.notify("thread/realtime/transcript/done", { threadId: SPEECH, role: "assistant", text: "Done reading." });
  assert.equal((await next()).type, "complete");
  assert.equal(
    (await f.post("voice", { threadId: CHAT, sdp: offer })).status,
    409,
    "its last words may still be playing",
  );
  await new Promise(resolve => setTimeout(resolve, 2100));
  const live = await f.post("voice", { threadId: CHAT, sdp: offer });
  assert.equal(live.status, 200, "an idle Read aloud call gives the speaker to the new call");
  let rest = "";
  for (;;) {
    const row = await reader.read();
    if (row.done) break;
    rest += new TextDecoder().decode(row.value);
  }
  assert.doesNotMatch(rest, /"error"/, "the idle call ends quietly");
  await until(() => f.methods("thread/unsubscribe").length >= 1);
});

test("retransmitted speech is consumed once and intentional repetition stays intact", async t => {
  const f = await fixture(t);
  const { controller, reader, next } = await f.open("Start.", { streaming: true });
  const { id } = await next();
  await next();
  const post = (key: string, text = "Again.") => f.post("voice/read-aloud/more", { id, text }, undefined, key);
  const done = (text: string) => f.notify("thread/realtime/transcript/done", { threadId: SPEECH, role: "assistant", text });
  try {
    await f.post("voice/read-aloud/ready", { id });
    await until(() => f.methods("thread/realtime/appendSpeech").length === 1);
    const deliveries = await Promise.all([post("first"), post("first"), post("second")]);
    assert.deepEqual(deliveries.map(reply => reply.status), [200, 200, 200]);
    assert.equal((await post("first", "Wrong text.")).status, 409);
    await f.post("voice/read-aloud/more", { id, done: true });
    done("Start.");
    await until(() => f.methods("thread/realtime/appendSpeech").length === 2);
    done("Again.");
    await until(() => f.methods("thread/realtime/appendSpeech").length === 3);
    done("Again.");
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(f.methods("thread/realtime/appendSpeech").map(row => row.params.text), ["Start.", "Again.", "Again."]);
    assert.equal((await next()).type, "complete");
  } finally { controller.abort(); await reader.cancel().catch(() => {}); }
});

test("a second streamed reply on the same connection waits for its own last words", async t => {
  const f = await fixture(t);
  const { controller, reader, next } = await f.open("One.", { streaming: true });
  const { id } = await next();
  assert.equal((await next()).type, "sdp");
  const post = (body: { text: string } | { done: true }) => f.post("voice/read-aloud/more", { id, ...body });
  const spoke = (text: string) => f.notify("thread/realtime/transcript/done", { threadId: SPEECH, role: "assistant", text });
  const cues = (count: number) => until(() => f.controls.filter(event => event.type === "cue").length === count);
  try {
    await f.post("voice/read-aloud/ready", { id });
    await cues(1);
    await post({ done: true });
    spoke("One.");
    assert.equal((await next()).type, "complete");
    await post({ text: "Two." });
    await cues(2);
    spoke("Two.");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.controls.filter(event => event.type === "complete").length, 1, "there is more text coming");
    await post({ text: "Three." });
    await cues(3);
    await post({ done: true });
    spoke("Three.");
    assert.equal((await next()).type, "complete");
    assert.equal(f.methods("thread/realtime/start").length, 1);
    assert.deepEqual(f.methods("thread/realtime/appendSpeech").map(row => row.params.text), ["One.", "Two.", "Three."]);
  } finally {
    controller.abort();
    await reader.cancel().catch(() => {});
  }
});
