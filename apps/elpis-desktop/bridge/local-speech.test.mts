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

test("a linked reader resolves and validates the voice once per start, then notices a switch", async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "speech-linked-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  let voice = "juniper", lookups = 0;
  const reader = createReadAloudProvider({
    home,
    kokoro: { available: () => false, speak: async () => { throw Error("Unexpected local speech"); } },
    provider: async () => { throw Error("Unexpected provider"); },
    selectVoice: async selected => ({ available: true, voice: selected }),
    subscription: async () => {
      lookups++;
      return { available: true, voice, voices: ["juniper", "sol"] };
    },
  });
  await reader.save({ source: "chatgpt", model: null, voice });
  const { revision } = await reader.status();
  assert.equal(lookups, 1);
  assert.equal(await reader.readingVoice(revision), voice);
  assert.equal(lookups, 2);
  voice = "sol";
  await assert.rejects(reader.readingVoice(revision), /voice changed/);
  assert.equal(await reader.readingVoice(), voice);
});

test("the selected reader owns every reply, including Matilda, and a switch invalidates old tickets", async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "speech-shared-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const spoken: (string | null)[] = [];
  const reader = createReadAloudProvider({ home, kokoro: {
    available: () => true, defaultVoice: "af_ChatGPT", hasJessica: true, hasChatGPTReader: true,
    voices: async () => ["af_ChatGPT", "af_jessica", "qwen_aiden"], canStream: () => true,
    stream: async (_text, voice) => { spoken.push(voice); return Readable.from([]); },
    speak: async (_text, voice) => { spoken.push(voice); return Buffer.from("audio"); },
  }, subscription: async () => ({ available: true, voices: ["sol", "juniper"] }),
  provider: async () => { throw Error("No key-based provider expected"); } });
  assert.equal((await reader.status()).hasChatGPTReader, true);
  for (const voice of ["qwen_aiden", "af_jessica", "af_ChatGPT"]) {
    await reader.save({ source: "local", model: null, voice });
    const reply = { text: "Hello.", speaker: "matilda", revision: (await reader.status()).revision };
    const ticket = await reader.prepare(reply);
    await reader.stream(ticket.url.split("/").at(-1)!, new AbortController().signal);
    await reader.speak(reply);
    await reader.speak({ text: reply.text });
    assert.deepEqual(spoken.splice(0), [voice, voice, voice]);
    await assert.rejects(reader.prepare({ ...reply, speaker: "unknown" }), /speaker/);
  }
  const ticket = await reader.prepare({ text: "Private." });
  await reader.save({ source: "chatgpt", model: null, voice: "sol" });
  await assert.rejects(reader.stream(ticket.url.split("/").at(-1)!, new AbortController().signal), /source changed/);
  await assert.rejects(reader.speak({ text: "Private." }), /ChatGPT/);
  const sol = await reader.status();
  assert.equal(sol.source, "chatgpt");
  assert.equal(sol.voice, "sol");
  assert.equal(sol.available, true);
  await reader.save({ source: "chatgpt", model: null, voice: "juniper" });
  assert.notEqual((await reader.status()).revision, sol.revision);
  assert.deepEqual(spoken, []);
});
