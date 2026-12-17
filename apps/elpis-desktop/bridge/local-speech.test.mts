import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createReadAloudProvider } from "./read-aloud-provider.mts";
import { createReaderWorker } from "./qwen.mts";
import { Readable } from "node:stream";

test("the shared reader changing voices invalidates both replay keys and unplayed tickets", async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "speech-selection-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  let selected = "first";
  const reader = createReadAloudProvider({ home, kokoro: {
    get defaultVoice() { return selected; },
    available: () => true, voices: async () => ["first", "second"], canStream: () => true,
    stream: async () => { throw Error("No synthesis expected"); },
    speak: async () => { throw Error("No synthesis expected"); },
  }, provider: async () => { throw Error("No provider expected"); } });
  const { revision } = await reader.status();
  const { url } = await reader.prepare({ text: "Hello.", revision });
  selected = "second";
  assert.notEqual((await reader.status()).revision, revision);
  await assert.rejects(reader.prepare({ text: "Hello.", revision }), /source changed/);
  await assert.rejects(reader.stream(url.split("/").at(-1)!, new AbortController().signal), /source changed/);
  await reader.save({ source: "local", model: null, voice: "first" });
  assert.equal((await reader.status()).revision, revision, "explicitly returning to the same voice can reuse its audio");
});

test("streaming reads are single-use and a changed source cannot play prepared audio", async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "speech-stream-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const spoken: { text: string; speed?: number | undefined }[] = [];
  let voiceListings = 0;
  const reader = createReadAloudProvider({ home, kokoro: {
    available: () => true, voices: async () => { voiceListings++; return ["qwen_aiden"]; }, canStream: () => true,
    nativeTempo: true, preferredSpeed: 1.3,
    speak: async () => { throw Error("A streaming voice must not wait for a complete file"); },
    stream: async (text, _voice, _signal, speed) => { spoken.push({ text, speed }); return Readable.from([Buffer.from("audio")]); },
  }, provider: async () => { throw Error("No network provider should be called"); } });
  const status = await reader.status();
  assert.equal(voiceListings, 0, "passive status must not start a GPU worker to enumerate voices");
  assert.equal(spoken.length, 0);
  assert.ok("streaming" in status);
  assert.equal(status.streaming, true);
  assert.equal(status.preferredSpeed, 1.3);
  await assert.rejects(reader.prepare({ text: "Invalid speed.", speed: 0 }), /speed/);
  const prepared = await reader.prepare({ text: "First sentence.", speed: 1.3 });
  assert.equal(spoken.length, 0, "prefetch does not load the model or start unused synthesis");
  const id = prepared.url.split("/").at(-1)!;
  const stream = await reader.stream(id, new AbortController().signal);
  for await (const _ of stream) { /* drain */ }
  assert.deepEqual(spoken, [{ text: "First sentence.", speed: 1.3 }]);
  const unused = await reader.prepare({ text: "A cancelled prefetch." });
  const unusedId = unused.url.split("/").at(-1)!;
  reader.release(unusedId);
  await assert.rejects(reader.stream(unusedId, new AbortController().signal), /expired/);
  await assert.rejects(reader.stream(id, new AbortController().signal), /expired/);
  const stale = await reader.prepare({ text: "Obsolete." });
  await reader.save({ source: "local", model: null, voice: "qwen_aiden" });
  await assert.rejects(reader.stream(stale.url.split("/").at(-1)!, new AbortController().signal), /changed/);
  assert.equal(spoken.length, 1);
});

test("Qwen streams audio before synthesis ends and Stop cancels generation while retaining the warm model", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "qwen-adapter-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, "worker"));
  await fs.mkdir(path.join(root, "model/speech_tokenizer"), { recursive: true });
  await fs.writeFile(path.join(root, "model/model.safetensors"), "fixture");
  await fs.writeFile(path.join(root, "model/speech_tokenizer/model.safetensors"), "fixture");
  await fs.writeFile(path.join(root, "worker/synthesis.py"), `import time, os
def load():
    def generate(text, voice):
        with open(os.environ['QWEN_TEST_PID'], 'w') as f: f.write(str(os.getpid()))
        yield object(), 24000, None
        for _ in range(40 if text == 'Hello.' else 1):
            time.sleep(.05)
            yield object(), 24000, None
    return generate
`);
  await fs.writeFile(path.join(root, "worker/numpy.py"), `class PCM:
    def __mul__(self, _): return self
    def astype(self, _): return self
    def tobytes(self): return b'\\x01\\x00' * 2400
def clip(*_): return PCM()
`);
  const reader = createReaderWorker({
    ...process.env, ELPIS_READ_ALOUD_ROOT: root, READ_ALOUD_QWEN_PYTHON: "/usr/bin/python3",
    READ_ALOUD_QWEN_MODEL: path.join(root, "model"), QWEN_TEST_PID: path.join(root, "pid"),
  });
  t.after(() => reader.close());
  assert.equal(reader.available(), true);
  const controller = new AbortController(), started = Date.now();
  const stream = await reader.stream("Hello.", "qwen_aiden", controller.signal);
  const first = await new Promise<Buffer>((resolve, reject) => { stream.once("data", resolve); stream.once("error", reject); });
  assert.equal(first[0], 0xff, "the streaming encoder emits a decodable MPEG frame");
  assert.ok(Date.now() - started < 1500, "initial sound must precede the delayed final chunk");
  const pid = Number(await fs.readFile(path.join(root, "pid"), "utf8"));
  const closed = new Promise<void>(resolve => stream.once("close", resolve));
  stream.on("error", () => {});
  controller.abort(); await closed;
  const warm = Date.now();
  const next = await reader.stream("Warm.", "qwen_aiden");
  await new Promise<void>((resolve, reject) => { next.once("data", () => resolve()); next.once("error", reject); });
  assert.ok(Date.now() - warm < 500, "cancelled generation cannot hold up the next reading");
  next.on("error", () => {});
  reader.close();
  for (let retry = 0; retry < 30; retry++) {
    try { process.kill(pid, 0); } catch { return; }
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.fail("The stopped reading left its synthesis process running");
});

test("a missing Qwen installation rejects before starting a subprocess", async () => {
  const reader = createReaderWorker({ HOME: "/nonexistent-elpis-speech-home" });
  assert.equal(reader.available(), false);
  await assert.rejects(reader.stream("Hello.", null), /Install/);
  reader.close();
});

test("Matilda keeps a selected feminine voice and uses a file-only alternative only for file playback", async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "speech-matilda-file-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const spoken: (string | null)[] = [];
  let installed = ["qwen_aiden", "qwen_serena", "qwen_vivian", "af_heart"];
  const reader = createReadAloudProvider({ home, kokoro: {
    available: () => true, voices: async () => installed, canStream: voice => !!voice?.startsWith("qwen_"),
    stream: async (_text, voice) => { spoken.push(voice); return Readable.from([]); },
    speak: async (_text, voice) => { spoken.push(voice); return Buffer.from("audio"); },
  }, provider: async () => { throw Error("No provider expected"); } });
  const reply = { text: "Hello.", speaker: "matilda" };
  await reader.save({ source: "local", model: null, voice: "qwen_vivian" });
  await reader.speak(reply);
  assert.deepEqual(spoken, ["qwen_vivian"]);

  installed = ["qwen_aiden", "af_heart"];
  await reader.save({ source: "local", model: null, voice: "qwen_aiden" });
  await reader.speak(reply);
  const ticket = await reader.prepare(reply);
  await reader.stream(ticket.url.split("/").at(-1)!, new AbortController().signal);
  await reader.speak({ text: reply.text });
  assert.deepEqual(spoken, ["qwen_vivian", "af_heart", "qwen_aiden", "qwen_aiden"]);
});

test("Matilda's streaming and file readings use an installed feminine voice without changing the shared reader", async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "speech-matilda-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const spoken: (string | null)[] = [];
  let installed = ["qwen_aiden", "qwen_serena", "af_heart"];
  const reader = createReadAloudProvider({ home, kokoro: {
    available: () => true, voices: async () => installed, canStream: () => true,
    stream: async (_text, voice) => { spoken.push(voice); return Readable.from([]); },
    speak: async (_text, voice) => { spoken.push(voice); return Buffer.from("audio"); },
  }, provider: async () => { throw Error("No provider expected"); } });
  await reader.save({ source: "local", model: null, voice: "qwen_aiden" });
  const reply = { text: "Hello.", speaker: "matilda", revision: (await reader.status()).revision };
  const ticket = await reader.prepare(reply);
  await reader.stream(ticket.url.split("/").at(-1)!, new AbortController().signal);
  await reader.speak(reply);
  await reader.speak({ text: reply.text });
  installed = ["qwen_aiden", "af_heart"];
  await reader.speak(reply);
  installed = ["qwen_aiden"];
  await reader.speak(reply);
  assert.deepEqual(spoken, ["qwen_serena", "qwen_serena", "qwen_aiden", "af_heart", "qwen_aiden"]);
  assert.equal((await reader.read()).voice, "qwen_aiden");
  await assert.rejects(reader.prepare({ ...reply, speaker: "unknown" }), /speaker/);
});

test("a pin can stream Jessica even when the shared ChatGPT reader uses an af_ alias", async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "speech-pin-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const spoken: string[] = [];
  const defaultVoice = "af_ChatGPT";
  let jessicaAvailable = true;
  const reader = createReadAloudProvider({ home, kokoro: {
    available: () => true, defaultVoice, hasJessica: true,
    voices: async () => [defaultVoice, "af_jessica"], canStream: voice => voice !== "af_jessica" || jessicaAvailable,
    stream: async (_text, voice) => { spoken.push(voice ?? defaultVoice); return Readable.from([]); },
    speak: async () => { throw Error("Must stream"); },
  }, provider: async () => { throw Error("No provider expected"); } });
  const status = await reader.status(async () => "juniper");
  assert.ok("chatReader" in status && status.chatReader === "juniper");
  assert.ok("pinVoiceChoice" in status && status.pinVoiceChoice);
  for (const request of [{ text: "One.", speaker: "matilda" }, { text: "Two." }]) {
    const ticket = await reader.prepare(request);
    await reader.stream(ticket.url.split("/").at(-1)!, new AbortController().signal);
  }
  assert.deepEqual(spoken, ["af_jessica", "af_ChatGPT"]);
  jessicaAvailable = false;
  await assert.rejects(reader.prepare({ text: "Private.", speaker: "matilda" }), /Jessica/);
  assert.deepEqual(spoken, ["af_jessica", "af_ChatGPT"], "a failed Jessica request cannot start ChatGPT");
  const unsaved = await reader.status(async () => null);
  assert.ok("chatReader" in unsaved && unsaved.chatReader === null);
  await reader.save({ source: "local", model: null, voice: "af_ChatGPT" });
  const installed = await reader.status(async () => "sol");
  assert.ok("chatReader" in installed && installed.chatReader === null);
  await reader.save({ source: "local", model: null, voice: "af_jessica" });
  assert.equal("chatReader" in await reader.status(async () => "sol"), false);
});

test("an installation with just the ChatGPT alias cannot send a private pin reply to it as a fallback", async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "speech-pin-local-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const reader = createReadAloudProvider({ home, kokoro: {
    available: () => true, defaultVoice: "af_ChatGPT", hasJessica: false,
    voices: async () => ["af_ChatGPT"], canStream: () => true,
    stream: async () => { throw Error("Unexpected alias stream"); },
    speak: async () => { throw Error("Unexpected alias synthesis"); },
  }, provider: async () => { throw Error("Unexpected provider"); } });
  const reply = { text: "Private.", speaker: "matilda" };
  await assert.rejects(reader.prepare(reply), /No local voice/);
  await assert.rejects(reader.speak(reply), /No local voice/);
});
