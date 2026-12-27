import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { speechChunks, speechPassages } from "./speech-chunks.mts";
import type { DesktopClient } from "./client.mts";
import type { ServerResponse } from "node:http";
import { BridgeError, missingThread, object, text, threadId } from "./validate.mts";

type Item = { id: string; type: string; phase?: string; text?: string; handoff_id?: string; input_transcript?: string };
type Turn = { id: string; status: string; items?: Item[] };
type Params = {
  threadId?: string;
  turnId?: string;
  turn?: Turn;
  item?: Item;
  status?: { type?: string };
  role?: string;
  delta?: string;
  text?: string;
  sdp?: string;
};
type Message = { method: string; params: Params };
type Event = { type: string; data?: Partial<Message> & { connected?: boolean } };
type Source = Awaited<ReturnType<ReturnType<typeof import("./love-spot-talk.mts").createLoveSpotTalk>["speech"]>>;
type Conversation = {
  context: unknown;
  close(): void;
  transcript(params: Params): void;
  watch(callback: (context: unknown) => void, fail: (message: string) => void): Promise<() => void>;
};
type Call = {
  stopped: boolean;
  started: Promise<void> | null;
  stopping: Promise<void> | null;
  stop: () => Promise<void>;
  id: string;
  speech: { id: string; voice: unknown } | null;
  ready: boolean;
  pending: boolean;
  finished: boolean;
  complete: boolean;
  source: Source | undefined;
  conversation: Conversation | undefined;
  startComplete?: boolean;
  completedAt?: number;
  readyForSpeech?: () => void;
  more?: (value: string | null) => void;
};
type Relay = {
  turnId: string | null;
  items: Map<string | undefined, Map<string, Item>>;
  completed: Map<string | null | undefined, Turn>;
};

/** One line per call in logs/voice-calls.jsonl, sent by the window when a call ends: how long, whether it connected, how many events of each kind the call
 * sent, and how much sound came in and went out. No words, no names: it exists so that "it says Listening and never answers" can be read from the machine. */
const REPORT_KEYS = [
  "seconds",
  "listened",
  "events",
  "inboundBytes",
  "inboundPackets",
  "inboundEnergy",
  "micEnergy",
  "error",
];
export async function recordVoiceCall(home: string, body: Record<string, unknown>) {
  object(body, REPORT_KEYS);
  const number = (value: unknown, name: string) => {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1e12)
      throw new BridgeError(`Invalid ${name}`);
    return Math.round(value * 1000) / 1000;
  };
  if (typeof body.listened !== "boolean") throw new BridgeError("Invalid listened");
  if (
    !body.events ||
    typeof body.events !== "object" ||
    Array.isArray(body.events) ||
    Object.keys(body.events).length > 40
  )
    throw new BridgeError("Invalid events");
  const events = Object.fromEntries(
    Object.entries(body.events).map(([kind, count]) => {
      if (!/^[A-Za-z0-9_.-]{1,60}$/.test(kind)) throw new BridgeError("Invalid event kind");
      return [kind, number(count, "event count")];
    }),
  );
  const line = JSON.stringify({
    at: new Date().toISOString(),
    seconds: number(body.seconds, "seconds"),
    listened: body.listened,
    events,
    inboundBytes: number(body.inboundBytes, "inbound bytes"),
    inboundPackets: number(body.inboundPackets, "inbound packets"),
    inboundEnergy: number(body.inboundEnergy, "inbound energy"),
    micEnergy: number(body.micEnergy, "microphone energy"),
    error: typeof body.error === "string" ? body.error.slice(0, 200) : "",
  });
  const file = path.join(home, "logs", "voice-calls.jsonl");
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  let lines: string[] = [];
  try {
    lines = (await fs.readFile(file, "utf8")).split("\n").filter(Boolean);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
  }
  await fs.writeFile(file, [...lines.slice(-199), line].join("\n") + "\n", { mode: 0o600 });
  return { ok: true };
}

// All desktop windows share the engine. A call keeps its owner until native cleanup finishes.
let owner: Call | undefined;
export function createVoice(client: DesktopClient, readingVoice?: (revision?: unknown) => Promise<string | undefined>) {
  let call: Call | undefined;
  async function close() {
    if (call) await call.stop();
  }
  async function start(
    input: Record<string, unknown>,
    response: ServerResponse,
    {
      readAloud = false,
      source,
      conversation,
    }: { readAloud?: boolean; source?: Source; conversation?: Conversation } = {},
  ) {
    readAloud ||= !!source;
    const fields = conversation ? ["sdp"]
      : source ? ["sdp", "speaker", "revision"]
      : readAloud ? ["threadId", "sdp", "text", "revision", "streaming"]
      : ["threadId", "sdp", "speaker"];
    object(input, fields);
    if (input.speaker !== undefined && input.speaker !== "matilda") throw new BridgeError("Unknown speaker.");
    if (input.streaming !== undefined && input.streaming !== true) throw new BridgeError("Invalid streaming request.");
    const chatId = conversation ? undefined : threadId(source?.threadId ?? input.threadId);
    const sdp = text(input.sdp, "voice offer", 64000);
    if (readAloud && !source) text(input.text, "speech text", 2_000_000);
    if (!sdp.startsWith("v=0\r\n") || !sdp.includes("\n")) throw new BridgeError("Invalid voice offer");
    if (readAloud) {
      const audio = sdp.split(/\r?\nm=/).filter(section => section.startsWith("audio "));
      // The window sends generated silence, never the microphone: the voice model only runs while audio comes in.
      if (audio.length !== 1 || !/\r?\na=sendrecv(?:\r?\n|$)/.test(audio[0]!))
        throw new BridgeError("Read aloud needs one two-way audio channel.");
    }
    // A Read aloud call kept open after it finished speaking (its last words had two seconds to play) gives way.
    if (owner?.more && owner.complete && Date.now() - owner.completedAt! > 2000) await owner.stop();
    if (owner) throw new BridgeError("Voice is already open. End that call first.", 409);
    const current: Call = {
      stopped: false,
      started: null,
      stopping: null,
      stop: () => Promise.resolve(),
      id: randomUUID(),
      speech: null,
      ready: false,
      pending: false,
      finished: !source && !input.streaming,
      complete: false,
      source,
      conversation,
    };
    const chunks: string[] = [];
    const readings = readAloud && !source ? [speechPassages(input.text as string)] : [];
    // Keep the next passage ready while the current one plays. The voice
    // service treats a second active append as an interruption.
    const prepareNext = () => {
      while (!current.stopped && !chunks.length && readings.length) {
        const next = readings[0]!.next();
        if (next.done) readings.shift();
        else chunks.push(next.value);
      }
    };
    const handoffs: string[] = [],
      seenHandoffs = new Set<string>();
    let relay: Relay | null = null,
      idleRevision = 0;
    let unsubscribe: (() => void) | undefined;
    owner = call = current;
    const send = (value: unknown) => {
      if (!current.stopped && !response.destroyed) response.write(JSON.stringify(value) + "\n");
    };
    let timeout: NodeJS.Timeout;
    const timers: { heartbeat?: NodeJS.Timeout } = {};
    const stop = () => {
      if (current.stopping) return current.stopping;
      current.stopped = true;
      clearTimeout(timeout);
      clearInterval(timers.heartbeat);
      unsubscribe?.();
      conversation?.close();
      client.off("event", onEvent);
      client.off("side", onSide);
      current.stopping = (async () => {
        // End may arrive while authentication or native startup is still pending.
        let started = false;
        try {
          await current.started;
          started = true;
        } catch {}
        try {
          if (current.speech) await client.closeSpeechThread(current.speech.id);
          else if (!readAloud && started && current.started) await client.stopVoice(chatId);
        } catch {
        } finally {
          if (owner === current) owner = undefined;
          if (call === current) call = undefined;
          response.end();
        }
      })();
      return current.stopping;
    };
    current.stop = stop;
    const fail = (message: string) => {
      if (current.stopped) return;
      send({ type: "error", message });
      source?.fail(message);
      void stop();
    };
    const finishRelay = () => {
      const turn = relay?.completed.get(relay.turnId);
      if (!turn || current.stopped) return;
      if (turn.status !== "completed")
        return fail("The chat could not finish this voice request. Check its reply before trying again.");
      const items = turn.items?.length ? turn.items : [...(relay!.items.get(turn.id)?.values() ?? [])];
      const reply =
        items.findLast(item => item.type === "agentMessage" && (!item.phase || item.phase === "final_answer"))?.text ??
        "";
      if (!reply.trim()) return fail("The chat finished without a reply to read aloud.");
      relay = null;
      chunks.push(...speechChunks(reply));
      append();
    };
    const relayNext = async () => {
      if (
        current.stopped ||
        !current.startComplete ||
        !current.speech ||
        relay ||
        current.pending ||
        chunks.length ||
        !handoffs.length
      )
        return;
      const pending: Relay = (relay = { turnId: null, items: new Map(), completed: new Map() });
      const revision = idleRevision;
      try {
        const thread = await client.readThreadMetadata(chatId);
        if (current.stopped) return;
        if (thread.status?.type === "active") {
          relay = null;
          if (idleRevision !== revision) void relayNext();
          return;
        }
        const result = await client.send(chatId, { text: handoffs[0] });
        if (current.stopped) return;
        if (!("turn" in result) || !result.turn?.id)
          return fail("The voice request was not confirmed. Check the chat before trying again.");
        pending.turnId = result.turn.id;
        handoffs.shift();
        finishRelay();
      } catch (cause) {
        if (current.stopped) return;
        relay = null;
        // A typed turn may have won the race; wait for it instead of steering it.
        if (
          (cause as BridgeError).status === 409 &&
          (cause as BridgeError).message === "This conversation is running. Use Steer with its active turn ID."
        ) {
          if (idleRevision !== revision) void relayNext();
          return;
        }
        fail(
          cause instanceof BridgeError && cause.status < 500
            ? cause.message
            : "The voice request could not be sent. Check the chat before trying again.",
        );
      }
    };
    const append = () => {
      if (current.stopped || !current.ready || !current.speech || !current.startComplete || current.pending) return;
      prepareNext();
      if (!chunks.length) {
        clearTimeout(timeout);
        if (readAloud && current.finished && !current.complete) {
          current.complete = true;
          current.completedAt = Date.now();
          send({ type: "complete" });
        }
        if (!readAloud) void relayNext();
        return;
      }
      current.pending = true;
      clearTimeout(timeout);
      timeout = setTimeout(() => fail("Read aloud timed out waiting for speech. Retry explicitly."), 300000).unref();
      void client
        .appendSpeech(current.speech.id, chunks.shift())
        .then(() => {
          if (readAloud) send({ type: "cue" });
          prepareNext();
        })
        .catch(() => fail("Read aloud delivery is uncertain. Stop and try again explicitly."));
    };
    if (readAloud)
      current.readyForSpeech = () => {
        if (!current.ready) {
          current.ready = true;
          append();
        }
      };
    // An open call reads a further reply (the window keeps it open a minute after a read) without a new call.
    if (readAloud && !source)
      current.more = value => {
        if (value === null) current.finished = true;
        else {
          // A reused live call has a new end marker. A gap between sentences is not the end of the reply.
          if (current.complete && input.streaming) current.finished = false;
          readings.push(speechPassages(value));
          prepareNext();
        }
        current.complete = false;
        append();
      };
    let hearingCue = false, hasSpokenWords = false;
    const onSide = (message: Message) => {
      const { method, params } = message;
      if (params?.threadId !== current.speech?.id || current.stopped) return;
      onEvent({ type: "message", data: message });
      // app-server maps RealtimeEvent::HandoffRequested to this item notification.
      const item = params.item;
      if (conversation && method === "thread/realtime/itemAdded" && item?.type === "handoff_request")
        return fail("Live voice requested a tool it cannot use. End the call and write the request on the board.");
      if (conversation && /^thread\/realtime\/transcript\/(delta|done)$/.test(method)) {
        conversation.transcript(params);
        send({
          type: "transcript",
          role: params.role,
          ...(params.delta !== undefined ? { delta: params.delta } : { text: params.text }),
        });
      }
      if (
        !readAloud &&
        !conversation &&
        method === "thread/realtime/itemAdded" &&
        item?.type === "handoff_request" &&
        typeof item.handoff_id === "string" &&
        item.handoff_id &&
        typeof item.input_transcript === "string" &&
        item.input_transcript.trim() &&
        !seenHandoffs.has(item.handoff_id)
      ) {
        seenHandoffs.add(item.handoff_id);
        handoffs.push(item.input_transcript);
        void relayNext();
      }
      // The generated cue can interrupt a partial answer. A transcript ending
      // mid-cue does not finish the passage or release the next queued one.
      if (readAloud && params.role === "user") {
        if (method === "thread/realtime/transcript/delta") hearingCue = true;
        if (method === "thread/realtime/transcript/done") hearingCue = false;
      }
      if (params.role !== "assistant" || !current.pending) return;
      if (method === "thread/realtime/transcript/delta" && params.delta?.trim()) hasSpokenWords = true;
      if (method === "thread/realtime/transcript/done") {
        // A final transcript can be empty after streamed words. Only a wholly empty turn leaves the passage pending.
        const emptyTurn = !hasSpokenWords && params.text !== undefined && !params.text.trim();
        hasSpokenWords = false;
        if (hearingCue || (readAloud && emptyTurn)) return;
        current.pending = false;
        append();
      }
    };
    const onEvent = (event: Event) => {
      if (event.type === "connection" && !event.data?.connected)
        return fail("Elpis disconnected. Reconnect before starting voice again.");
      const { method, params = {} } = event.data ?? {};
      if (current.stopped || event.type !== "message") return;
      if (!readAloud && current.speech && params?.threadId === chatId) {
        if (method === "turn/completed" || (method === "thread/status/changed" && params.status?.type !== "active"))
          idleRevision++;
        const turnId = params.turnId ?? params.turn?.id;
        // A fast provider can finish before turn/start returns its turn ID.
        if (relay && (!relay.turnId || relay.turnId === turnId)) {
          if (method === "item/completed" && params.item?.type === "agentMessage") {
            if (!relay.items.has(turnId)) relay.items.set(turnId, new Map());
            relay.items.get(turnId)!.set(params.item.id, params.item);
          }
          if (method === "turn/completed") relay.completed.set(turnId, params.turn!);
          finishRelay();
        }
        if (method === "turn/completed" || method === "thread/status/changed") void relayNext();
        if (method === "thread/closed" || method === "thread/deleted" || method === "thread/archived") {
          send({ type: "ended" });
          void stop();
        }
      }
      if (params?.threadId !== (current.speech?.id ?? chatId)) return;
      if (method === "thread/realtime/sdp") {
        clearTimeout(timeout);
        send({ type: "sdp", sdp: params.sdp });
      }
      if (method === "thread/realtime/error")
        fail("Voice could not connect. Check your ChatGPT connection and try again.");
      if (
        method === "thread/realtime/closed" ||
        method === "thread/closed" ||
        method === "thread/deleted" ||
        method === "thread/archived"
      ) {
        send({ type: "ended" });
        void stop();
      }
    };
    response.writeHead(200, { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" });
    response.flushHeaders();
    response.once("close", () => {
      void stop();
    });
    client.on("event", onEvent);
    client.on("side", onSide);
    timeout = setTimeout(() => fail("Voice connection timed out. Try again."), 30000).unref();
    timers.heartbeat = setInterval(() => send({ type: "ping" }), 15000).unref();
    if (readAloud) send({ type: "session", id: current.id });
    current.started = conversation
      ? Promise.resolve().then(async () => {
          if (current.stopped) return;
          current.speech = await client.createSpeechThread();
          if (current.stopped) return;
          await client.startSpeechThread(current.speech, input.sdp, { conversation: conversation.context });
          if (current.stopped) return;
          unsubscribe = await conversation.watch(context => {
            void client
              .updateSpeechContext(current.speech!.id, context)
              .catch(() => fail("Live voice could not read the updated board. End the call and start again."));
          }, fail);
          if (current.stopped) unsubscribe();
        })
      : readAloud
        ? Promise.resolve().then(async () => {
            if (current.stopped) return;
            const selected = await readingVoice?.(input.revision);
            if (current.stopped) return;
            current.speech = await client.takeSpeechThread(chatId);
            if (current.stopped) return;
            if (selected) current.speech.voice = selected;
            await client.startSpeechThread(current.speech, input.sdp);
            current.startComplete = true;
            append();
          })
        : client
            .startVoice(chatId, input.sdp, {
              onSpeech: speech => {
                current.speech = speech;
              },
            })
            .then(() => {
              current.startComplete = true;
              current.ready = true;
              append();
            });
    current.started.catch(error =>
      fail(
        chatId && missingThread(error, chatId)
          ? "This chat is no longer available. Open another chat to start voice."
          : error instanceof BridgeError && error.status < 500
            ? error.message
            : "Voice could not start. Check your ChatGPT connection and try again.",
      ),
    );
    if (source) {
      try {
        unsubscribe = source.subscribe(event => {
          if (current.stopped) return;
          if (event.type === "stop") {
            send({ type: "stopped" });
            return stop();
          }
          if (event.type === "text") {
            chunks.push(...speechChunks(event.text));
            if (chunks.length > 256 || chunks.reduce((n, chunk) => n + chunk.length, 0) > 262144)
              return fail("Voice fell behind. Stop and retry explicitly.");
          }
          if (event.type === "done") current.finished = true;
          append();
        });
        if (current.stopped) unsubscribe();
      } catch (cause) {
        fail((cause as Error).message);
      }
    }
  }
  function ready(input: Record<string, unknown>) {
    object(input, ["id"]);
    text(input.id, "speech session", 64);
    if (!call || call.stopped || !call.readyForSpeech || call.id !== input.id)
      throw new BridgeError("This Read aloud session has ended.", 409);
    call.readyForSpeech();
    return { ok: true };
  }
  function more(input: Record<string, unknown>) {
    object(input, input.done === true ? ["id", "done"] : ["id", "text"]);
    text(input.id, "speech session", 64);
    if (input.done !== true) text(input.text, "speech text", 2_000_000);
    if (!call || call.stopped || !call.more || call.id !== input.id)
      throw new BridgeError("This Read aloud session has ended.", 409);
    call.more(input.done === true ? null : input.text as string);
    return { ok: true };
  }
  return {
    start,
    ready,
    more,
    close,
    closeStream: async () => {
      if (call?.source || call?.conversation) await call.stop();
    },
    busy: () => !!call,
  };
}
