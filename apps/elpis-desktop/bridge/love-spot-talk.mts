import { generatedPicture } from "./generated-picture.mts";
import { createLiveConversation } from "./love-spot-talk-live.mts";
import {
  findModel,
  freshChatInput,
  messageAttachments,
  pageAttachment,
  pictureAttachment,
  turnMessages,
  validateMatildaSettings,
  validateSendBody,
  type Attachment,
  type SendBody,
} from "./love-spot-talk-send.mts";
import { finalAnswers, paintingsToRepair } from "./love-spot-talk-history.mts";
import { createTalkVoice } from "./love-spot-talk-voice.mts";
import { createTalkWriting } from "./love-spot-talk-writing.mts";
import { INSTRUCTIONS, OUTREACH_INSTRUCTIONS, drawing, SUBSCRIPTION_MODEL, SUBSCRIPTION_BLOCKED } from "./love-spot-talk-prompt.mts";
export { SUBSCRIPTION_BLOCKED } from "./love-spot-talk-prompt.mts";
import type { Store, Scene, Page, Client, Item, Entry, Thread, HeartReaction, EngineEvent } from "./love-spot-talk-types.mts";
import { BridgeError, missingThread, object, text } from "./validate.mts";
import { agentColor } from "../lib/love-spot.ts";
import { boardNoticeId } from "../lib/love-activity.ts";
import { splitPainting, withoutPainting } from "./love-spot-painting.cts";
import { LOVE_SPOT_AUDIO } from "../lib/love-spot-audio.mts";
import { loveSpotContextIndices } from "../lib/love-spot-context.mts";
import loveSpotModel from "../lib/love-spot-model.cts";
import { parsePortrait } from "./matilda-portrait.cts";
import voiceHandoff from "./voice-handoff.cts";

const { LOVE_SPOT_EFFORT, LOVE_SPOT_MODEL, loveSpotEffort, preferLoveSpotAstra } = loveSpotModel;

// Board notices can predate the linked chat or its latest history page. Keep the
// recorded copy when present, including its real turn ID and original text.
function boardNotices(scene: Scene, recorded: Entry[] = []) {
  const ids = new Set(recorded.map(entry => entry.item.id));
  const notices = scene.elements.flatMap((note): Entry[] => {
    const id = boardNoticeId(note);
    const text = note.originalText ?? note.text;
    return id && text ? [{ turnId: id, item: { type: "agentMessage", id, text } }] : [];
  });
  return notices.slice(-100).filter(entry => !ids.has(entry.item.id));
}

// The engine names an unknown thread in these ways; thread/read of a purged one answers only "rejected the operation (-32600)".
const MISSING = /thread not (found|loaded)|no rollout found|rejected the operation \(-32600\)/i;
type TalkOptions = {
  client: Client;
  store: Store;
  companion?: { command: (text: string, session: string) => Promise<unknown> } | undefined;
  audio?: { available: boolean; reason?: string };
  standalone?: boolean;
};

export function createLoveSpotTalk(options: TalkOptions) {
  const bb = createSession(options, "bb");
  let outreach: ReturnType<typeof createSession> | undefined;
  let closed = false;
  return {
    ...bb,
    get outreach() {
      if (closed) throw new BridgeError("Love Spot is closed.", 409);
      outreach ??= createSession(options, "outreach");
      // Only the pinned conversation is exposed. Board, voice and persona stay with BB.
      const { read, send, watch, stop, busy, idle } = outreach;
      return { read, send, watch, stop, busy, idle };
    },
    busy: () => bb.busy() || !!outreach?.busy(),
    async idle() {
      await Promise.all([bb.idle(), outreach?.idle()]);
    },
    close() {
      closed = true;
      bb.close();
      outreach?.close();
    },
  };
}

function createSession({
  client,
  store,
  companion,
  audio = LOVE_SPOT_AUDIO,
  standalone = process.env.LOVE_SPOT_APP === "1",
}: TalkOptions, role: "bb" | "outreach") {
  const bb = role === "bb";
  const chat = bb ? store.chat : store.outreachChat;
  let threadId: string | null = null,
    thread: Thread | null = null,
    entries: Entry[] = [],
    activeTurnId: string | null = null,
    pinnedTurnId: string | null = null,
    finishedTurnId: string | null = null,
    error = "",
    loaded = false,
    sending: Promise<void> | null = null,
    closed = false,
    stale: string | undefined;
  let noticeLookup: Awaited<ReturnType<Store["noticeLookup"]>> = () => undefined;
  let work = Promise.resolve(),
    loading: Promise<void> | null | undefined,
    sendingPage: Page | undefined,
    sendingBoardQuestion = false,
    sendingPortrait: string | undefined;
  let matilda: Awaited<ReturnType<Store["matildaSettings"]>> = {
    revision: 0,
    modelChosen: false,
    effortChosen: false,
    effort: LOVE_SPOT_EFFORT,
    replies: true,
    model: null,
    provider: null,
  };
  async function resolveModel(
    request: Pick<SendBody, "model" | "provider">,
    preferences: typeof matilda,
    purpose: "fresh" | "send",
  ) {
    const provider = request.provider ?? preferences.provider ?? undefined;
    const chosen = request.model ?? preferences.model;
    if (standalone && SUBSCRIPTION_MODEL.test(chosen ?? "")) throw new BridgeError(SUBSCRIPTION_BLOCKED, 403);
    if (purpose === "fresh" && chosen)
      return { model: chosen, provider, connection: provider, selected: undefined };
    const { main } = await client.settings();
    const fallback = chosen ?? main.model ?? undefined;
    if (standalone && SUBSCRIPTION_MODEL.test(fallback ?? "")) throw new BridgeError(SUBSCRIPTION_BLOCKED, 403);
    const preferAstra = !request.model && !request.provider && preferLoveSpotAstra(main.provider, preferences);
    const automatic = preferAstra ? await findModel(client, provider, LOVE_SPOT_MODEL, fallback) : undefined;
    const model = automatic?.model ?? fallback;
    // A fresh chat has no attachments or effort to negotiate for an explicit model.
    const selected = !preferAstra && purpose === "send" ? await findModel(client, provider, model) : automatic;
    return { model, provider, connection: provider ?? main.provider, selected };
  }
  const olderPages: string[] = [];
  const finished = new Set<string>();
  const voiceListeners = new Set<() => void>();
  const listeners = new Set<(value: ReturnType<typeof snapshot> & { heartReaction?: HeartReaction }) => void>(),
    parts = new Map<string, Map<string, Item>>(),
    turnPages = new Map<string, { page: Page; boardQuestion: boolean }>(),
    fastAsked = new Set<string>(),
    seen = new Map<string, string>();
  // Some clients forward every unknown property as a remote command.
  const receipts = () => "scheduledInputs" in client ? client.scheduledInputs : undefined;
  const internalInput = (turnId: string, item: Item) =>
    item.type === "userMessage" &&
    (voiceHandoff.isVoiceHandoff(item) || (threadId && receipts()?.hidden(threadId, turnId, item)));
  /** The panel shows her note, not the block she paints with. */
  const shown = (entry: Entry) => {
    // A board notice can warm this cache before the scheduler restores its receipts.
    if (internalInput(entry.turnId, entry.item)) return null;
    if (entry.item.type === "userMessage" && Array.isArray(entry.item.content)) {
      const context = loveSpotContextIndices(entry.item.content);
      if (context) return {
        ...entry,
        item: { ...entry.item, content: entry.item.content.filter((_, index) => !context.has(index)) },
      };
    }
    if (entry.item.type === "imageGeneration") {
      const item = bb && generatedPicture(threadId, entry.item);
      return item ? { turnId: entry.turnId, item: item as Item } : null;
    }
    if (entry.item.type !== "agentMessage") return entry.item.type === "userMessage" ? entry : null;
    if (!bb) return entry.item.id.startsWith("notice-") ? null : entry;
    const writing = writer.now();
    const buffer = writing?.id === entry.turnId && writing.items.get(entry.item.id)?.buffer;
    const raw = entry.item.text ?? "";
    const notice = entry.item.id.startsWith("notice-");
    const text = buffer && !writing!.done ? buffer.text() : withoutPainting(raw);
    const visible = notice ? store.displayNotice(text) : text;
    if (notice && !visible.trim()) return null;
    return {
      ...entry,
      item: {
        ...entry.item,
        ...(notice ? { noticeSource: noticeLookup(entry.item.id, raw) } : {}),
        portrait: parsePortrait(raw).expression,
        text: visible,
      },
    };
  };
  const snapshot = () => ({
    thread: thread && (receipts()?.project(thread) ?? thread),
    entries: entries.map(shown).filter(entry => entry !== null),
    ...(olderPages.length ? { hasEarlier: true } : {}),
    busy: !!sending || !!activeTurnId,
    activeTurnId,
    error,
    voice: talkVoice.state(),
    matilda: bb ? matilda : { ...matilda, replies: true, revision: 0 },
  });
  const publish = (heartReaction?: HeartReaction) => {
    if (closed) return;
    for (const listen of voiceListeners) listen();
    for (const listen of listeners) listen(heartReaction ? { ...snapshot(), heartReaction } : snapshot());
  };
  /** Board writes happen in order; a failed one is reported and the next still runs. */
  const queueReply = (args: Parameters<Store["reply"]>, failure = "") => {
    work = work
      .catch(() => {})
      .then(() => store.reply(...args))
      .catch(cause => {
        error = cause.message || failure;
        publish();
      });
  };
  const talkVoice = createTalkVoice({
    audio,
    store,
    client,
    threadId: () => threadId,
    publish,
  });
  const portraitOptions = () => sendingPortrait === undefined ? {} : { characterPortrait: sendingPortrait };
  const writer = createTalkWriting({
    voice: talkVoice,
    finished,
    page: () => sendingPage,
    preview: (turnId, note, page) => {
      queueReply([turnId, note, agentColor, page ?? turnPages.get(turnId)?.page, [], { preview: true, ...portraitOptions() }]);
    },
  });
  function upsert(turnId: string, item: Item) {
    const at = entries.findIndex(e =>
      e.item.id === item.id && (e.turnId === turnId || (item.id.startsWith("notice-") && e.turnId === item.id)),
    );
    const entry = { turnId, item };
    entries = at < 0 ? [...entries, entry] : entries.map((e, i) => (i === at ? entry : e));
  }
  async function load() {
    if (loaded) return;
    if (loading) return loading;
    loading = (async () => {
      if (bb) await talkVoice.refresh();
      matilda = await store.matildaSettings();
      if (bb) noticeLookup = await store.noticeLookup();
      olderPages.length = 0;
      threadId = await chat();
      // A chat deleted from the sidebar is gone for good once Elpis quits; the next message starts a new one.
      const result =
        threadId &&
        (await client.readThread(threadId, { limit: 100 }).catch(cause => {
          if (!MISSING.test(cause?.message ?? "")) throw cause;
          stale = threadId ?? undefined;
          threadId = null;
          return null;
        }));
      const scene = bb ? (await store.read()).scene : undefined;
      if (result) {
        if (result.thread.id !== threadId) throw new BridgeError("Love Spot returned another conversation.", 409);
        thread = result.thread;
        entries = [...result.data].reverse() as Entry[];
        if (bb && result.nextCursor) olderPages.push(result.nextCursor);
        if (scene) await store.repairPaintings(
          await paintingsToRepair(client, threadId!, scene, {
            entries,
            nextCursor: result.nextCursor,
          }),
        );
        const resumed = await client.resume(threadId, {});
        if (bb && !matilda.effortChosen) {
          await store.linkedEffort(threadId, { resumed: resumed.thread?.reasoningEffort ?? result.thread.reasoningEffort });
          matilda = await store.matildaSettings();
        }
        activeTurnId = resumed.activeTurnId ?? null;
      } else {
        entries = [];
      }
      if (scene) entries = [...boardNotices(scene, entries), ...entries];
      loaded = true;
    })().finally(() => {
      loading = null;
    });
    return loading;
  }
  const event = (value: EngineEvent) => {
    if (closed || value.type !== "message") return;
    const { method, params } = value.data;
    if (!threadId || params.threadId !== threadId) return;
    let heartReaction;
    if (method === "turn/started") {
      activeTurnId = params.turn.id;
      error = "";
      if (bb) {
        const writing = writer.now();
        if (!writing || writing.done) writer.begin(params.turn.id);
        else writing.id ??= params.turn.id;
      }
    }
    if (method === "item/completed" && bb && params.item && generatedPicture(threadId, params.item))
      upsert(params.turnId, params.item);
    if (method === "item/started" && params.item?.type === "agentMessage") upsert(params.turnId, params.item);
    if (method === "item/completed" && ["userMessage", "agentMessage"].includes(params.item?.type as string)) {
      // An internal input cannot acknowledge a pending message from the pin.
      if (internalInput(params.turnId, params.item)) return;
      if (params.item.type === "userMessage")
        entries = entries.filter(e => e.turnId !== params.turnId || !e.item.id.startsWith("love-prompt-"));
      upsert(params.turnId, params.item);
      if (params.item.type === "agentMessage" && !params.item.id.startsWith("notice-")) {
        if (bb) {
          writer.streamed(params.turnId, params.item);
          if (writer.now()?.id === params.turnId) writer.now()!.items.get(params.item.id)?.buffer.finish();
        }
        const turnParts = parts.get(params.turnId) ?? new Map();
        turnParts.set(params.item.id, params.item);
        parts.set(params.turnId, turnParts);
      }
    }
    if (method === "item/agentMessage/delta") {
      const previous = entries.find(e => e.turnId === params.turnId && e.item.id === params.itemId)?.item;
      const item = {
        ...previous,
        id: params.itemId,
        type: "agentMessage",
        text: (previous?.text ?? "") + params.delta,
      };
      upsert(params.turnId, item);
      if (bb) writer.streamed(params.turnId, item, params.delta);
    }
    if (method === "turn/completed") {
      const turn = params.turn;
      if (finished.has(turn.id)) return;
      finishedTurnId = turn.id;
      activeTurnId = null;
      const completed = turn.status === "completed" && !turn.error;
      const recorded = [...(parts.get(turn.id)?.values() ?? [])];
      if (bb) for (const item of turn.items ?? [])
        if (generatedPicture(threadId, item)) upsert(turn.id, item);
      const messages = turnMessages(turn, recorded, entries);
      for (const item of messages) {
        upsert(turn.id, item);
        if (bb && completed) writer.streamed(turn.id, item);
      }
      parts.delete(turn.id);
      error = turn.error?.message || (turn.status === "failed" ? "Love Spot could not get a reply. Try again." : "");
      finished.add(turn.id);
      if (finished.size > 100) finished.delete(finished.values().next().value!);
      if (!bb) return publish();
      const writing = writer.now()?.id === turn.id ? writer.now()! : undefined;
      const partial = writing
        ? [...writing.items.values()]
            .map(item => item.buffer.text())
            .join("\n\n")
            .trim()
        : "";
      if (writing) {
        writing.done = true;
        clearTimeout(writing.timer!);
        for (const item of writing.items.values()) {
          if (completed) item.buffer.finish();
          else item.buffer.cancel();
        }
      }
      talkVoice.emit({ type: completed ? "done" : "stop" });
      const answers = finalAnswers(messages);
      const final = answers
        .map(item => item.text ?? "")
        .join("\n\n")
        .trim();
      const affectionate = (completed &&
        answers.findLast(item => ["kissSoft", "kissPuckered"].includes(parsePortrait(item.text).expression))) as
        Item | undefined;
      if (affectionate?.id && threadId)
        heartReaction = {
          threadId,
          itemId: affectionate.id,
          portrait: parsePortrait(affectionate.text).expression,
        };
      const { note, shapes } = splitPainting(final);
      const origin = turnPages.get(turn.id);
      const page = origin?.page ?? sendingPage;
      if (completed && (note || shapes.length)) {
        const boardQuestion = origin?.boardQuestion ?? sendingBoardQuestion;
        const options = { ...portraitOptions(), ...(boardQuestion && threadId ? { boardAnswerThread: threadId } : {}) };
        queueReply([turn.id, note, agentColor, page, shapes, options], "The reply could not be added to the board.");
      } else if (!completed && partial) {
        queueReply([turn.id, partial, agentColor, page, [], portraitOptions()]);
      }
      turnPages.delete(turn.id);
    }
    if (method === "error" && !params.willRetry) {
      error = params.error?.message || params.message || "Love Spot could not get a reply.";
      talkVoice.emit({ type: "stop" });
      writer.cancel();
    }
    publish(heartReaction);
  };
  client.on("event", event);
  // A local notice is a display-only reply. Never submit its text as a prompt.
  if (bb) store.onNotice(async (id, body) => {
    await load();
    if (closed || activeTurnId || sending || (await store.chat()) !== (threadId ?? stale ?? null)) return false;
    const text = store.noticeText(body);
    if (!text.trim()) return true; // Consume a link-only inbox file without creating a blank reply.
    noticeLookup = await store.noticeLookup();
    if (threadId) {
      try {
        await client.appendAssistant(threadId, { id, text });
      } catch (cause) {
        if (!missingThread(cause, threadId)) throw cause;
        // The folder watcher will retry after rechecking the board's saved chat.
        loaded = false;
        thread = null;
        return false;
      }
    }
    await store.reply(id, text, agentColor);
    if (!threadId) {
      upsert(id, { type: "agentMessage", id, text });
      publish();
    }
    return true;
  });
  async function startFresh(input: Record<string, unknown>, missingId?: string) {
    const request = freshChatInput(input);
    const { sourceId, persona } = request;
    await load();
    await work;

    const currentId = await store.chat();
    if (missingId && currentId !== missingId)
      throw new BridgeError("Love Spot changed in another window. Try again.", 409);
    if (sending || (activeTurnId && threadId === currentId))
      throw new BridgeError("Love Spot is already replying. Wait for this turn.", 409);
    for (const id of new Set([currentId, sourceId].filter(Boolean))) {
      if (id === stale || id === missingId) continue;
      const live = await client.resume(id, {});
      if (id && id === currentId && live.thread?.reasoningEffort)
        await store.linkedEffort(id, { resumed: live.thread.reasoningEffort });
      if (live.activeTurnId) throw new BridgeError("Love Spot is already replying. Wait for this turn.", 409);
    }

    matilda = await store.matildaSettings();
    const { model, provider } = await resolveModel(request, matilda, "fresh");
    noticeLookup = await store.noticeLookup();
    const notices = boardNotices((await store.read()).scene);
    let made: Awaited<ReturnType<Client["createThread"]>> | undefined;
    const nextId = await store.chat(async directory => {
      made = await client.createThread({
        cwd: input.cwd ?? thread?.cwd ?? directory,
        name: "Love Spot",
        ...(model ? { model } : {}),
        ...(provider ? { provider } : {}),
        ...(input.permissions ? { permissions: input.permissions } : {}),
        instructions: `${INSTRUCTIONS}\n\nCurrent persona from Who you are.txt:\n${persona}`,
        automatic: true,
      });
      return made.thread.id;
    }, currentId ?? stale);
    const created = made as Awaited<ReturnType<Client["createThread"]>> | undefined;
    if (!created || nextId !== created.thread.id)
      throw new BridgeError("Love Spot changed in another window. Try again.", 409);

    talkVoice.emit({ type: "stop" });
    writer.cancel();
    olderPages.length = 0;
    threadId = nextId;
    thread = matilda.effortChosen ? { ...created.thread, reasoningEffort: matilda.effort } : created.thread;
    entries = notices;
    activeTurnId = null;
    finishedTurnId = null;
    error = "";
    stale = undefined;
    loaded = true;
    writer.reset();
    sendingPage = undefined;
    publish();
    return { thread, permissions: created.permissions ?? input.permissions };
  }
  return {
    busy: () => !!sending || !!activeTurnId,
    pinnedThread: () => !closed && bb && activeTurnId && activeTurnId === pinnedTurnId ? threadId : null,
    startFresh,
    async callTarget(id: string, persona: string, selected = false) {
      // A selected board agent can have its own chat. Never redirect it into Matilda's.
      if ((await store.chat()) !== id) {
        if (selected) return id;
        throw new BridgeError("Love Spot changed in another window. Try again.", 409);
      }
      try {
        await client.readThread(id, { limit: 1 });
        return id;
      } catch (cause) {
        // Only a missing chat warrants replacement. A generic rejected request is ambiguous.
        if (!missingThread(cause, id)) throw cause;
      }
      const created = await startFresh({ threadId: id, persona }, id);
      return created.thread.id;
    },
    /** Replies off: the reply she is writing stops, and her voice with it. */
    /** The one Matilda setting: on or off, and her model. Off also stops the reply she is writing. */
    async setMatilda(body: Record<string, unknown>) {
      validateMatildaSettings(body);
      matilda = await store.matildaSettings(body);
      if (!matilda.replies) await this.stop();
      publish();
      return snapshot();
    },
    async matilda() {
      matilda = await store.matildaSettings();
      return matilda;
    },
    async stop() {
      await load();
      talkVoice.emit({ type: "stop" });
      if (threadId && activeTurnId) await client.interrupt(threadId, { turnId: activeTurnId });
      return snapshot();
    },
    async read() {
      await load();
      return snapshot();
    },
    // Tool activity can fill a whole page. Keep old pages out of live snapshots
    // and speech, and accept only cursors obtained from this pinned chat.
    async earlier(id: string, index: number) {
      await load();
      const cursor = olderPages[index];
      if (!bb || !Number.isSafeInteger(index) || !cursor || threadId !== id || await chat() !== id)
        throw new BridgeError("Reopen the pinned conversation to see earlier messages.", 409);
      const page = await client.readThread(id, { cursor, limit: 100 });
      if (page.thread.id !== id || threadId !== id || olderPages[index] !== cursor)
        throw new BridgeError("The pinned conversation changed.", 409);
      if (page.nextCursor && !olderPages.includes(page.nextCursor)) olderPages[index + 1] = page.nextCursor;
      return {
        entries: ([...page.data].reverse() as Entry[]).map(shown).filter(entry => entry !== null),
        hasEarlier: !!olderPages[index + 1],
      };
    },
    async voice() {
      await load();
      return talkVoice.refresh();
    },
    async setVoice(body: Record<string, unknown>) {
      if (body.migrateMuted === true) {
        object(body, ["migrateMuted"]);
        talkVoice.requireAudio();
        await load();
        return talkVoice.migrateMuted();
      }
      object(body, ["enabled"]);
      if (typeof body.enabled !== "boolean") throw new BridgeError("Invalid Voice preference");
      talkVoice.requireAudio();
      await load();
      return talkVoice.set(body.enabled, writer.now());
    },
    async speech() {
      await load();
      return talkVoice.speech();
    },
    async conversation(persona = "") {
      if (persona) text(persona, "persona", 4000);
      await talkVoice.refresh();
      talkVoice.requireLive();
      const board = await store.read();
      return createLiveConversation({
        scene: board.scene,
        persona,
        store,
        silenced: () => talkVoice.silenced() || closed,
        saveReply: (turnId, words, preview) => {
          queueReply([turnId, words, agentColor, board.scene.page, [], { preview }]);
        },
      });
    },
    async send(raw: Record<string, unknown>) {
      let body = raw as unknown as SendBody;
      validateSendBody(body);
      if (!bb && body.pinned !== true) throw new BridgeError("Outreach is available only in the pinned chat.", 400);
      matilda = await store.matildaSettings();
      // Turning off board replies leaves the pinned chat available.
      if (!matilda.replies && body.pinned !== true)
        throw new BridgeError("Matilda is off. Turn her on to talk to her.", 409);
      const { pinned, attachments: images = [], drawingOnly, pageSession, ...rest } = body;
      body = rest;
      while (sending) {
        if (!pinned) throw new BridgeError("Love Spot is already replying. Wait for this turn.", 409);
        await sending;
        if (closed) throw new BridgeError("Matilda chat closed before sending.", 409);
      }
      const submitted = Promise.withResolvers<void>();
      sending = submitted.promise;
      error = "";
      publish();
      try {
        await load();
        await work;
        if (bb) await talkVoice.refresh();
        const pinnedEffort = pinned && bb && threadId && activeTurnId ? await store.linkedEffort(threadId) : undefined;
        if (pinned && threadId && activeTurnId) {
          const effort = body.effort ?? pinnedEffort;
          const result = await client.steer(threadId, {
            ...(effort ? { effort } : {}),
            expectedTurnId: activeTurnId,
            text: body.text,
            attachments: bb && body.appPage ? [pageAttachment(body.appPage), ...images] : images,
          }) as { compacting?: boolean; turn?: { id: string } };
          if (result.compacting) throw new BridgeError("Matilda is shortening the conversation. Try again shortly.", 409);
          // The normal steer path starts a new turn if the old one finished in transit.
          if (result.turn && result.turn.id !== finishedTurnId) activeTurnId = result.turn.id;
          pinnedTurnId = activeTurnId;
          return { ...snapshot(), busy: !!activeTurnId };
        }
        if (activeTurnId) throw new BridgeError("Love Spot is already replying. Wait for this turn.", 409);
        // Loading a legacy chat can restore its preference. A queued pin can also outlive a settings change.
        const { model, provider, connection, selected } = await resolveModel(body, await store.matildaSettings(), "send");
        matilda = await store.matildaSettings();
        const effort = loveSpotEffort(body.effort ?? matilda.effort, selected);
        // A chat keeps its provider. Switching connections starts a new Love Spot chat
        // while preserving the board.
        const board = bb ? await store.read() : undefined;
        if (threadId && thread && connection && thread.modelProvider && connection !== thread.modelProvider) {
          stale = threadId;
          olderPages.length = 0;
          threadId = null;
          thread = null;
          entries = board ? boardNotices(board.scene) : [];
        }
        if (board && pageSession !== undefined && board.scene.page.session !== pageSession)
          throw new BridgeError("The Love Spot page changed. The pending note will wait for its page.", 409);
        const drawn = board && drawing(board.scene),
          unchanged = !!threadId && seen.get(threadId) === drawn;
        const action = board && await companion?.command(body.text, board.scene.page.session);
        const attachments: Attachment[] = board ? messageAttachments(board.scene, unchanged, action, body.persona, pinned, body.appPage) : [];
        attachments.push(...images);
        // The board sends the revision it exported and must match it; the small chat elsewhere sends none and gets the
        // picture only while it still shows the drawing.
        // A picture of the drawing she last saw is checked as before but stays out of the chat.
        const exported = !board || !selected?.inputModalities?.includes("image")
          ? null
          : body.revision === undefined
            ? await store.currentPicture()
            : await store.boardPicture(body.revision);
        const picture = unchanged ? null : exported;
        if (picture) attachments.push(pictureAttachment(picture));
        // A synthetic drawing notice without a new picture gives her nothing new to look at. Wait silently;
        // actual written messages still go through, and the next changed picture can be sent normally.
        if (board && !picture && drawingOnly && body.text.trim() === "I drew something on the board.")
          return {
            ...snapshot(),
            busy: false,
            turn: null,
            waitingForPicture: true,
          };
        if (!threadId) {
          // Keep the new thread private until the store accepts its link.
          let created: Thread | undefined;
          const linkedId = await chat(
            async cwd => {
              const made = await client.createThread({
                cwd,
                name: bb ? "Love Spot" : "Love Spot · Outreach",
                model,
                ...(provider ? { provider } : {}),
                instructions: bb ? INSTRUCTIONS : OUTREACH_INSTRUCTIONS,
                automatic: true,
              });
              created = made.thread;
              return made.thread.id;
            },
            stale,
          );
          if (!linkedId) throw new BridgeError("Love Spot could not link the conversation.", 409);
          const linked = created ?? (await client.readThread(linkedId)).thread;
          if (linked.id !== linkedId) throw new BridgeError("Love Spot returned another conversation.", 409);
          thread = linked;
          threadId = linkedId;
        }
        // Request Fast once per chat. Unsupported models and accounts still respond at normal speed.
        if (!fastAsked.has(threadId!)) {
          fastAsked.add(threadId!);
          await client
            .setServiceTier(threadId, { enabled: true })
            .catch(cause => console.warn(`Love Spot stays at normal speed: ${cause.message}`));
        }
        sendingPage = board?.scene.page;
        // The editor sends a revision or, on leave, its page session. A mirrored chat has neither.
        sendingBoardQuestion = !pinned && (body.revision !== undefined || pageSession !== undefined || drawingOnly !== undefined);
        sendingPortrait = bb ? body.portrait : undefined;
        if (bb) writer.begin(null);
        const result = (await client.send(threadId, {
          text: body.text,
          model,
          ...(effort ? { effort } : {}),
          attachments,
          automatic: true,
        })) as { turn: { id: string } };
        if (picture && drawn !== undefined) seen.set(threadId!, drawn);
        if (bb) writer.now()!.id ??= result.turn.id;
        if (sendingPage && !finished.has(result.turn.id))
          turnPages.set(result.turn.id, { page: sendingPage, boardQuestion: sendingBoardQuestion });
        // Some local providers finish before send returns; do not revive their completed turn.
        if (finishedTurnId !== result.turn.id) activeTurnId = result.turn.id;
        pinnedTurnId = pinned ? activeTurnId : null;
        if (!entries.some(e => e.turnId === result.turn.id && e.item.type === "userMessage"))
          upsert(result.turn.id, {
            id: `love-prompt-${result.turn.id}`,
            type: "userMessage",
            content: [
              ...(body.text ? [{ type: "text", text: body.text }] : []),
              ...images.map(file => ({ type: "image", url: file.dataUrl })),
            ],
          });
        return { ...snapshot(), busy: !!activeTurnId, turn: result.turn };
      } catch (cause) {
        error = (cause as Error).message;
        talkVoice.emit({ type: "stop" });
        throw cause;
      } finally {
        sending = null;
        submitted.resolve();
        sendingPage = undefined;
        sendingBoardQuestion = false;
        publish();
      }
    },
    // A board subscriber needs live mute changes without loading the chat or copying its transcript.
    watchVoice(listen: (value: { type: "matilda"; voice: { muted: boolean; enabled: boolean }; activeTurnId: string | null }) => void) {
      let previous: { muted: boolean; enabled: boolean; turn: string | null } | undefined;
      const send = () => {
        const { muted, enabled } = talkVoice.state();
        if (previous?.muted === muted && previous.enabled === enabled && previous.turn === activeTurnId) return;
        previous = { muted, enabled, turn: activeTurnId };
        listen({ type: "matilda", voice: { muted, enabled }, activeTurnId });
      };
      voiceListeners.add(send);
      if (loaded) send();
      return () => voiceListeners.delete(send);
    },
    async watch(listen: (value: ReturnType<typeof snapshot> & { heartReaction?: HeartReaction }) => void) {
      await load();
      listeners.add(listen);
      listen(snapshot());
      return () => listeners.delete(listen);
    },
    idle: () => work,
    close() {
      closed = true;
      if (bb) store.onNotice(undefined);
      talkVoice.emit({ type: "stop" });
      writer.cancel();
      client.off("event", event);
      listeners.clear();
      voiceListeners.clear();
    },
  };
}
