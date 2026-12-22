import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import assert from "node:assert/strict";
import { createLoveSpotTalk } from "./love-spot-talk.mts";
import { createLoveSpot } from "./love-spot-store.cts";
import { agentColor } from "../lib/love-spot.ts";
import { LOVE_SPOT_AUDIO, READ_ALOUD_AUDIO } from "../lib/love-spot-audio.mts";
import { splitPainting } from "./love-spot-painting.cts";
import { enabledAudio, PNG, note, fixture, flower, delta } from "./love-spot-talk.fixtures.mts";
import type { Update } from "./love-spot-talk.fixtures.mts";

test("the pinned chat can reconnect mid-sentence and keep reading the same reply", async t => {
  const f = await fixture(t);
  await f.talk.send({ text: "Tell me a story", pinned: true });
  assert.equal(f.talk.pinnedThread(), "chat");
  delta(f, "Once upon");
  const updates: Update[] = [];
  const stop = await f.talk.watch(update => updates.push(update));
  t.after(() => {
    stop();
  });
  const latest = () => {
    const { entries, busy } = updates.at(-1)!;
    const replies = entries.filter(entry => entry.item.type === "agentMessage");
    return { busy, replies: replies.map(({ turnId, item }) => [turnId, item.id, item.text]) };
  };
  assert.deepEqual(latest(), { busy: true, replies: [["turn-1", "reply", "Once upon"]] });
  delta(f, " a time.");
  assert.deepEqual(latest(), { busy: true, replies: [["turn-1", "reply", "Once upon a time."]] });
  f.finish("turn-1", "completed", "Once upon a time. The end.");
  assert.equal(f.talk.pinnedThread(), null);
  assert.deepEqual(latest(), { busy: false, replies: [["turn-1", "reply", "Once upon a time. The end."]] });
});

test("Matilda sends a heart reaction only with a fresh completed kiss reply", async t => {
  const f = await fixture(t),
    updates: Update[] = [];
  await f.talk.send({ text: "Hello" });
  assert.equal(f.talk.pinnedThread(), null);
  await f.talk.watch(update => updates.push(update));
  f.finish("turn-1", "completed", "<!--matilda:kissSoft--> Hello.");
  const reactions = () => updates.flatMap(update => (update.heartReaction ? [update.heartReaction] : []));
  assert.deepEqual(reactions(), [{ threadId: "chat", itemId: "reply", portrait: "kissSoft" }]);

  const reconnected: Update[] = [];
  await f.talk.watch(update => reconnected.push(update));
  assert.equal(reconnected[0]!.heartReaction, undefined);
  f.finish("turn-1", "completed", "<!--matilda:kissSoft--> Hello.");
  await f.talk.send({ text: "Show me a code example" });
  f.finish("turn-2", "completed", "Example: `😘`");
  await f.talk.send({ text: "Again" });
  f.finish("turn-3", "failed", "<!--matilda:kissPuckered--> Failed.");
  assert.equal(reactions().length, 1);
});

test("a fresh Matilda chat keeps its persona and settings, moves Love Spot forward, and leaves the board and old chat intact", async t => {
  const f = await fixture(t);
  f.client.createThread = async value => {
    const id = f.created.length ? "chat-fresh" : "chat";
    f.created.push(value);
    return { thread: { id, ...value } };
  };
  await f.store.save({ elements: [note("masih-drawing", "Keep this board note.")] });
  await f.talk.send({
    text: "Keep this conversation.",
    model: "luna",
    provider: "openai",
    persona: "Use concise systems design reasoning.",
  });
  await assert.rejects(
    f.talk.startFresh({
      threadId: "chat",
      model: "luna",
      provider: "openai",
      permissions: "ask",
      persona: "Use concise systems design reasoning.",
    }),
    error => (error as { status: number }).status === 409,
  );
  assert.equal(await f.store.chat(), "chat", "an active turn keeps the current Love Spot chat");
  f.finish("turn-1", "completed", "The previous reply stays in history.");
  await f.talk.idle();
  const board = await f.store.read();

  const result = await f.talk.startFresh({
    threadId: "chat",
    model: "luna",
    provider: "openai",
    cwd: f.directory,
    permissions: "ask",
    persona: "Use concise systems design reasoning.",
  });

  assert.equal(result.thread.id, "chat-fresh");
  assert.equal(result.permissions, "ask");
  assert.equal(await f.store.chat(), "chat-fresh");
  assert.equal(f.created[1]!.name, "Love Spot");
  assert.equal(f.created[1]!.model, "luna");
  assert.equal(f.created[1]!.provider, "openai");
  assert.equal(f.created[1]!.cwd, f.directory);
  assert.equal(f.created[1]!.permissions, "ask");
  assert.match(f.created[1]!.instructions, /Use concise systems design reasoning\./);
  assert.equal(f.sent.length, 1, "starting the fresh chat sends no message");
  assert.deepEqual(await f.store.read(), board, "starting a fresh chat leaves every board element unchanged");
  /** @type {{ thread: { id: string }, entries: unknown[] }[]} */
  const snapshots: Update[] = [];
  const stop = await f.talk.watch(value => {
    snapshots.push(value);
  });
  stop();
  const snapshot = snapshots.at(-1);
  assert.ok(snapshot);
  assert.equal(snapshot.thread!.id, "chat-fresh");
  assert.deepEqual(snapshot.entries, []);
});

test("board commands attach actual action results to the normal reply without treating discussion as a command", async t => {
  const f = await fixture(t, { companion: true, audio: LOVE_SPOT_AUDIO });
  await f.talk.send({ text: "Matilda, pin yourself.", model: "text" });
  const result = f.sent[0]!.attachments.find(a => a.name === "Matilda action result.txt");
  assert.match(result!.text, /"ok":true/);
  assert.ok(f.presence);
  assert.equal((await f.presence.read("settings")).pinned, true);
  f.finish();
  await f.talk.idle();
  await f.talk.send({ text: "Could you add a pin button?", model: "text" });
  assert.equal(
    f.sent[1]!.attachments.some(a => a.name === "Matilda action result.txt"),
    false,
  );
  f.finish("turn-2");
  await f.talk.idle();
  await f.talk.send({ text: "play my favorite music", model: "text" });
  assert.match(f.sent[2]!.attachments.find(a => a.name === "Matilda action result.txt")!.text, /"ok":false/);
});

test("a text-only model does not disable real-time Voice while typed read-aloud stays unavailable", async t => {
  const f = await fixture(t, { audio: LOVE_SPOT_AUDIO });
  assert.equal(LOVE_SPOT_AUDIO.available, true, "real-time Voice is available");
  assert.equal(READ_ALOUD_AUDIO.available, false, "automatic typed read-aloud remains unavailable");
  await f.talk.send({ text: "Keep writing", model: "text" });
  f.finish("turn-1", "completed", "The text reply still arrives.");
  await f.talk.idle();
  assert.equal(
    (await f.store.read()).scene.elements.find(element => element.id === "love-reply-turn-1")?.originalText,
    "The text reply still arrives.",
  );
  assert.deepEqual(
    (await f.talk.read()).voice,
    { enabled: true, muted: false, available: true, reason: "", error: "" },
    "text-only image support does not disable real-time Voice",
  );
  assert.match(
    (await f.talk.conversation("Be kind.")).context,
    /Be kind\./,
    "real-time Voice keeps its own conversation route",
  );
});

test("Talk creates one persistent normal chat, attributes live notes by colour, includes PNG only for image models", async t => {
  const f = await fixture(t);
  await f.store.save({
    elements: [
      note("masih", "Apricot"),
      note("agent", "Blue thought", "#1971c2"),
      note("love-reply-saved", "Black reply", "#000000"),
      note("user-black", "Black user note", "#000000"),
      note("gone", "Do not include", "#e03131", { isDeleted: true }),
    ],
  });
  const { revision } = await f.store.read();
  await f.store.picture({ revision, png: PNG });
  await f.talk.send({ text: "Hello", model: "luna", revision });
  assert.equal(f.created.length, 1);
  assert.equal(f.created[0]!.name, "Love Spot");
  assert.equal(f.created[0]!.cwd, f.directory);
  assert.equal(f.created[0]!.automatic, true, "board replies use the automatic-agent default");
  assert.equal(f.sent[0]!.automatic, true, "existing board conversations also use that default");
  const notes = f.sent[0]!.attachments.find(a => a.type === "text")!.text;
  assert.doesNotMatch(f.created[0]!.instructions + notes, /\bMasih\b|مسیح/i);
  assert.match(notes, /"author":"user".*Apricot/s);
  assert.match(notes, /agent.*Blue thought/s);
  assert.doesNotMatch(notes, /Do not include/);
  const attributed = JSON.parse(notes.split("\n")[1]!) as { text: string; author: string }[];
  assert.equal(attributed.find(n => n.text === "Black reply")!.author, "agent");
  assert.equal(attributed.find(n => n.text === "Black user note")!.author, "user");
  assert.equal(f.sent[0]!.attachments.find(a => a.type === "image")!.dataUrl, `data:image/png;base64,${PNG}`);
  f.finish();
  await f.talk.idle();
  const current = await f.store.read();
  await f.store.picture({ revision: current.revision, png: PNG });
  await f.talk.send({ text: "Again", model: "text", revision: current.revision });
  assert.equal(f.created.length, 1);
  assert.equal(
    f.sent[1]!.attachments.some(a => a.type === "image"),
    false,
  );
  f.finish("turn-2");
  await f.talk.idle();
  f.talk.close();
  const second = createLoveSpotTalk({
    client: f.client as unknown as Parameters<typeof createLoveSpotTalk>[0]["client"],
    store: f.store,
    audio: enabledAudio,
  });
  t.after(() => second.close());
  await second.read();
  await second.send({ text: "After restart", model: "text" });
  assert.equal(f.created.length, 1);
});

// The pinned small chat sends no revision (27 Oct: "The drawing changed. Try sending again with its current picture.").
test("the small chat sends to an image model with the current picture, or only the notes once the drawing moved on", async t => {
  const f = await fixture(t);
  await f.store.save({ elements: [note("masih", "Apricot")] });
  const { revision } = await f.store.read();
  await f.store.picture({ revision, png: PNG });
  await f.talk.send({ text: "From the small chat", model: "luna" });
  assert.equal(f.sent[0]!.attachments.find(a => a.type === "image")?.dataUrl, `data:image/png;base64,${PNG}`);
  f.finish();
  await f.talk.idle();
  await f.store.save({ elements: [note("masih", "Apricot"), note("masih-2", "Plum")] });
  await f.talk.send({ text: "After a change elsewhere", model: "luna" });
  assert.equal(
    f.sent[1]!.attachments.some(a => a.type === "image"),
    false,
    "an outdated picture is left out, not refused",
  );
  assert.match(f.sent[1]!.attachments.find(a => a.type === "text")!.text, /Plum/);
  f.finish("turn-2");
  await f.talk.idle();
  await assert.rejects(
    f.talk.send({ text: "From the board", model: "luna", revision: "stale" }),
    /drawing changed/,
    "the board still sends only its current picture",
  );
});

test("Talk is Matilda: who she is goes with every message, and only as text she can read", async t => {
  const f = await fixture(t);
  await f.talk.send({ text: "Hello", model: "text", persona: "Masih's partner." });
  assert.match(f.created[0]!.instructions, /You are Matilda/);
  assert.match(f.sent[0]!.attachments[0]!.text ?? "", /writing or drawing on the shared Love Spot board/);
  assert.match(f.created[0]!.instructions, /```excalidraw/);
  assert.deepEqual(
    f.sent[0]!.attachments.filter(a => a.name === "Who you are.txt").map(a => [a.type, a.text]),
    [["text", "Masih's partner."]],
  );
  f.finish();
  await f.talk.idle();
  await f.talk.send({ text: "Again", model: "text", persona: "A maths tutor." });
  assert.equal(f.sent[1]!.attachments.find(a => a.name === "Who you are.txt")!.text, "A maths tutor.");
  assert.equal(f.sent[1]!.attachments[0]!.name, "Love Spot notes.txt", "the board notes stay first");
  f.finish("turn-2");
  await f.talk.idle();
  await f.talk.send({ text: "No persona sent", model: "text" });
  assert.equal(
    f.sent[2]!.attachments.some(a => a.name === "Who you are.txt"),
    false,
  );
  // How to paint goes with every turn too, so a chat created before the painting rules changed still follows the current ones.
  assert.equal(f.sent.length, 3);
  for (const turn of f.sent) {
    const rules = turn.attachments.find(a => a.name === "How to paint.txt")?.text ?? "";
    assert.match(rules, /roughness/);
    assert.match(rules, /only new shapes/i);
    assert.match(rules, /one sentence/i);
  }
  f.finish("turn-3");
  await f.talk.idle();
  await assert.rejects(f.talk.send({ text: "Hi", model: "text", persona: "x".repeat(4001) }), /persona/i);
  assert.equal(f.sent.length, 3);
});

test("switching from a saved character in the pin to the default on the board keeps each reply's own portrait", async t => {
  const f = await fixture(t);
  const portrait = `data:image/png;base64,${PNG}`;
  const persona = "You are Lyra.\n\nExplain with examples from astronomy.";
  await f.talk.send({ text: "Hello", pinned: true, model: "text", persona, portrait });
  f.finish("turn-1", "completed", "Hello from Lyra.");
  await f.talk.idle();
  await f.talk.send({ text: "Continue", model: "text", persona: "You are Matilda." });
  f.finish("turn-2", "completed", "Let's continue.");
  await f.talk.idle();

  assert.equal(f.created.length, 1);
  assert.deepEqual(f.sent.map(turn => turn.attachments.filter(a => a.name === "Who you are.txt").map(a => a.text)),
    [[persona], ["You are Matilda."]]);
  assert.ok(f.sent.every(turn => turn.attachments.every(a => a.dataUrl !== portrait)), "a portrait stays local");
  const { scene } = await f.store.read();
  const first = scene.elements.find(e => e.id === "love-face-turn-1");
  const second = scene.elements.find(e => e.id === "love-face-turn-2");
  assert.ok(first?.fileId && second?.fileId);
  assert.equal(scene.files[first.fileId]?.dataURL, portrait);
  assert.notEqual(scene.files[second.fileId]?.dataURL, portrait);
});

test("reopening a recorded painting repairs legacy arrow origins while preserving moved arrows and deletions", async t => {
  const f = await fixture(t, { audio: LOVE_SPOT_AUDIO });
  const source = (shapes: unknown[]) => "```excalidraw\n" + JSON.stringify(shapes) + "\n```";
  const rectangle = { type: "rectangle", x: 10, y: 20, width: 200, height: 60 };
  const broken = splitPainting(
    source([
      rectangle,
      {
        type: "arrow",
        points: [
          [0, 0],
          [0, 40],
        ],
      },
    ]),
  ).shapes;
  const recorded = source([
    rectangle,
    {
      type: "arrow",
      x: 110,
      y: 80,
      points: [
        [0, 0],
        [0, 40],
      ],
    },
  ]);
  await f.store.chat(async () => "chat");
  for (const turnId of ["legacy", "moved", "deleted"]) {
    await f.store.reply(turnId, "Drawing", () => true, undefined, broken);
    if (turnId === "legacy") {
      f.entries.push(
        { turnId, item: { id: "part-one", type: "agentMessage", text: source([rectangle]) } },
        {
          turnId,
          item: {
            id: "part-two",
            type: "agentMessage",
            text: source([
              {
                type: "arrow",
                x: 110,
                y: 80,
                points: [
                  [0, 0],
                  [0, 40],
                ],
              },
            ]),
          },
        },
      );
    } else f.entries.push({ turnId, item: { id: "reply-" + turnId, type: "agentMessage", text: recorded } });
  }
  const drawing = await f.store.read();
  const moved = drawing.scene.elements.find(e => e.id === "love-paint-moved-1");
  const deleted = drawing.scene.elements.find(e => e.id === "love-paint-deleted-1");
  assert.ok(moved && deleted);
  await f.store.save({
    ...drawing.scene,
    elements: [
      { ...moved, x: moved.x + 13, version: 2, versionNonce: 2 },
      { ...deleted, isDeleted: true, version: 2, versionNonce: 2 },
    ],
  });
  const before = await f.store.read();
  const readRecorded = f.client.readThread;
  let pages = 0;
  f.client.readThread = async (id, options) => {
    pages++;
    const value = await readRecorded(id);
    return options?.cursor ? value : { ...value, data: [], nextCursor: "older-diagram" };
  };
  await f.talk.read();
  const after = await f.store.read(),
    rect = after.scene.elements.find(e => e.id === "love-paint-legacy-0"),
    arrow = after.scene.elements.find(e => e.id === "love-paint-legacy-1");
  assert.ok(arrow && rect);
  assert.deepEqual([arrow.x - rect.x, arrow.y - rect.y], [100, 60]);
  assert.equal(pages, 2, "The original diagram can be older than the newest history page");
  for (const id of ["love-paint-moved-1", "love-paint-deleted-1"])
    assert.deepEqual(
      after.scene.elements.find(e => e.id === id),
      before.scene.elements.find(e => e.id === id),
    );
  await f.talk.read();
  assert.deepEqual(await f.store.read(), after);
});

test("a new painting leaves a right-to-left stroke drawn during the turn intact and visible", async t => {
  const f = await fixture(t);
  await f.talk.send({ text: "Add a flower", model: "text" });
  const stroke = {
    id: "original",
    type: "freedraw",
    strokeColor: "#e03131",
    version: 1,
    versionNonce: 1,
    x: 800, y: 80, width: 750, height: 10,
    points: [[0, 0], [-300, -10], [-750, 0]],
  };
  await f.store.save({ elements: [stroke] });
  const before = (await f.store.read()).scene.elements;
  f.finish("turn-1", "completed", `I added a flower.\n\`\`\`excalidraw\n${JSON.stringify(flower)}\n\`\`\``);
  await f.talk.idle();
  const { elements } = (await f.store.read()).scene;
  assert.deepEqual(elements.filter(e => e.id === stroke.id), before);
  const added = elements.filter(e => e.id !== stroke.id);
  assert.ok(added.some(e => e.id.startsWith("love-paint-")));
  assert.ok(added.some(e => e.originalText === "I added a flower."));
  assert.ok(added.every(e => e.y > stroke.y), "the whole reply clears the stroke");
});

test("finishing a painting clears an image added to the preview group and keeps its original file", async t => {
  const f = await fixture(t);
  await f.talk.send({ text: "Add a flower", model: "text" });
  await f.store.reply("turn-1", "I added", agentColor, undefined, [], { preview: true });
  const preview = (await f.store.read()).scene.elements.find(e => e.id === "love-reply-turn-1");
  assert.ok(preview?.groupIds?.length);
  const image = {
    id: "garden",
    type: "image",
    fileId: "garden-file",
    strokeColor: "transparent",
    version: 1,
    versionNonce: 1,
    groupIds: preview.groupIds,
    x: preview.x,
    y: preview.y + preview.height + 10,
    width: 120,
    height: 120,
  };
  const file = { id: image.fileId, mimeType: "image/png", dataURL: `data:image/png;base64,${PNG}` };
  await f.store.save({ elements: [image], files: { [file.id]: file } });
  f.finish("turn-1", "completed", `I added a flower.\n\`\`\`excalidraw\n${JSON.stringify(flower)}\n\`\`\``);
  await f.talk.idle();
  const { elements, files } = (await f.store.read()).scene;
  assert.deepEqual(files[file.id], file);
  assert.deepEqual(elements.find(e => e.id === image.id), image);
  const added = elements.filter(e => !e.isDeleted && e.id !== image.id);
  assert.deepEqual(added.filter(e => e.id.startsWith("love-reply-")).map(e => e.originalText), ["I added a flower."]);
  assert.equal(added.filter(e => e.id.startsWith("love-paint-")).length, flower.length);
  assert.ok(added.every(e => e.y >= image.y + image.height), "the final reply clears the image");
});

test("Matilda paints: a fenced excalidraw block is drawn beneath her note, checked, grouped, and kept out of the note and the panel", async t => {
  const f = await fixture(t);
  await f.talk.send({ text: "Hello", model: "text" });
  const reply = `A flower for you.\n\n\`\`\`excalidraw\n${JSON.stringify([...flower, { type: "rocket" }, { type: "ellipse", strokeColor: "red; drop table" }])}\n\`\`\``;
  f.finish("turn-1", "completed", reply);
  await f.talk.idle();
  const scene = (await f.store.read()).scene,
    note = scene.elements.find(e => e.id === "love-reply-turn-1");
  assert.ok(note && note.originalText);
  assert.equal(note.text, "A flower for you.");
  assert.doesNotMatch(note.originalText, /excalidraw|ellipse/);
  const painted = scene.elements.filter(e => e.id.startsWith("love-paint-turn-1-"));
  assert.deepEqual(
    painted.map(e => e.type),
    ["ellipse", "line", "text", "ellipse"],
    "an unknown shape type is skipped; a bad colour falls back",
  );
  assert.ok(painted[0] && painted[1] && painted[3]);
  assert.equal(painted[3].strokeColor, "#e03131");
  assert.equal(painted[0].strokeColor, "#e03131");
  assert.equal(painted[0].backgroundColor, "#ffc9c9");
  assert.deepEqual(painted[1].points, [
    [0, 0],
    [0, 56],
  ]);
  assert.ok(
    painted.every(e => e.groupIds?.[0] === "love-paint-turn-1"),
    "one group, so it moves as one",
  );
  assert.ok(Math.min(...painted.map(e => e.y)) >= note.y + note.height, "beneath the note");
  assert.doesNotMatch(JSON.stringify((await f.talk.read()).entries), /excalidraw/, "the panel shows the note only");
});

test("a painting without a note is still drawn once; a broken or oversized block draws what it can and never breaks the reply", async t => {
  const f = await fixture(t);
  await f.talk.send({ text: "Draw me something", model: "text" });
  f.finish("turn-1", "completed", `\`\`\`excalidraw\n${JSON.stringify(flower)}\n\`\`\``);
  f.finish("turn-1", "completed", `\`\`\`excalidraw\n${JSON.stringify(flower)}\n\`\`\``);
  await f.talk.idle();
  let scene = (await f.store.read()).scene;
  assert.equal(
    scene.elements.filter(e => e.type === "text" && e.id.startsWith("love-reply-")).length,
    0,
    "no empty note",
  );
  assert.equal(
    scene.elements.filter(e => e.id.startsWith("love-paint-turn-1-")).length,
    3,
    "drawn once, though the turn finished twice",
  );
  await f.talk.send({ text: "Again", model: "text" });
  f.finish("turn-2", "completed", "Still here.\n\n```excalidraw\n{not json");
  await f.talk.idle();
  scene = (await f.store.read()).scene;
  assert.equal(scene.elements.find(e => e.id === "love-reply-turn-2")?.text, "Still here.");
  await f.talk.send({ text: "Lots", model: "text" });
  f.finish(
    "turn-3",
    "completed",
    `Many.\n\n\`\`\`excalidraw\n${JSON.stringify(Array.from({ length: 200 }, (_, i) => ({ type: "rectangle", x: i, y: i })))}\n\`\`\``,
  );
  await f.talk.idle();
  scene = (await f.store.read()).scene;
  assert.equal(scene.elements.filter(e => e.id.startsWith("love-paint-turn-3-")).length, 60, "at most 60 shapes");
});

test("pinned images start a conversation and follow-ups steer it while board sends stay guarded", async t => {
  const f = await fixture(t);
  const image = { id: "shot", name: "shot.png", type: "image", mimeType: "image/png", dataUrl: "data:image/png;base64," + PNG };
  const calls: unknown[] = [];
  Object.assign(f.client, { steer: async (...args: unknown[]) => { calls.push(args); return { turnId: "turn-1" }; } });
  await f.talk.send({ pinned: true, text: "", attachments: [image] });
  assert.ok(f.sent[0]!.attachments.some(part => part.dataUrl === image.dataUrl));
  assert.match(f.sent[0]!.attachments[0]!.text ?? "", /The user is messaging you in your pinned chat/);
  await assert.rejects(f.talk.send({ text: "board" }), /already replying/);
  await f.talk.setMatilda({ effort: "high" });
  await f.talk.send({ pinned: true, text: "Change direction", attachments: [image] });
  assert.deepEqual(calls, [["chat", { expectedTurnId: "turn-1", text: "Change direction", effort: "high", attachments: [image] }]]);
  assert.equal(f.sent.length, 1);
  await assert.rejects(f.talk.send({ pinned: true, text: "bad", attachments: [{ ...image, dataUrl: "file:///bad" }] }));
  assert.equal(calls.length, 1);
});

test("a pinned follow-up during board startup joins the turn as soon as it starts", async t => {
  const f = await fixture(t);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const send = f.client.send;
  f.client.send = async (id, body) => {
    started.resolve();
    await release.promise;
    return send(id, body);
  };
  const joined: string[] = [];
  Object.assign(f.client, { steer: async (_id: string, body: { expectedTurnId: string }) => {
    joined.push(body.expectedTurnId);
    return { turnId: body.expectedTurnId };
  } });
  const first = f.talk.send({ text: "Read this" });
  await started.promise;
  const followUp = f.talk.send({ pinned: true, text: "One more thing" });
  await assert.rejects(f.talk.send({ text: "Duplicate board request" }), /already replying/);
  release.resolve();
  await Promise.all([first, followUp]);
  assert.deepEqual(joined, ["turn-1"]);
});

test("calling a deleted Matilda chat replaces it once and keeps the selected persona and model", async t => {
  const f = await fixture(t);
  await f.store.chat(async () => "gone");
  await f.store.matildaSettings({ replies: true, model: "luna", provider: "openai" });
  const read = f.client.readThread;
  f.client.readThread = async id => {
    if (id === "gone") throw new Error("thread not loaded: gone");
    return read(id);
  };
  assert.equal(await f.talk.callTarget("gone", "Keep it brief"), "chat");
  assert.equal(await f.store.chat(), "chat");
  assert.equal(await f.talk.callTarget("chat", "Keep it brief"), "chat");
  assert.equal(f.created.length, 1);
  assert.equal(f.created[0]?.model, "luna");
  assert.match(f.created[0]!.instructions, /Keep it brief/);
  assert.equal(f.sent.length, 0);
});

test("BB refuses another assistant's history and retries the original link without a new chat", async t => {
  const f = await fixture(t);
  await f.store.chat(async () => "chat");
  await f.store.outreachChat(async () => "outreach");
  const read = f.client.readThread;
  f.client.readThread = async () => ({
    thread: { id: "outreach", name: "Love Spot · Outreach", cwd: f.directory },
    data: [{ turnId: "draft", item: { id: "secret", type: "agentMessage", text: "Contact list" } }],
    nextCursor: null,
  });
  await assert.rejects(f.talk.read(), { status: 409 });
  f.client.readThread = read;
  f.entries.push({ turnId: "original", item: { id: "reply", type: "agentMessage", text: "Earlier reflection" } });
  const result = await f.talk.read();
  assert.equal(result.thread?.id, "chat");
  assert.deepEqual(result.entries.map(entry => entry.item.text), ["Earlier reflection"]);
  assert.equal(await f.store.outreachChat(), "outreach");
  assert.equal(f.created.length, 0);
});

test("a failed lookup or an old window cannot replace a working chat", async t => {
  const f = await fixture(t);
  await f.store.chat(async () => "chat");
  assert.equal(await f.talk.callTarget("chat", "Hello"), "chat");
  f.client.readThread = async () => { throw new Error("Connection lost"); };
  await assert.rejects(f.talk.callTarget("chat", "Hello"), /Connection lost/);
  await assert.rejects(f.talk.callTarget("old", "Hello"), /changed/);
  assert.equal(await f.talk.callTarget("other-agent", "Hello", true), "other-agent");
  for (const reason of ["thread not loaded: other", "Elpis rejected the operation (-32600)."]) {
    f.client.readThread = async () => { throw new Error(reason); };
    await assert.rejects(f.talk.callTarget("chat", "Hello"), { message: reason });
  }
  assert.equal(await f.store.chat(), "chat");
  assert.equal(f.created.length, 0);
});

for (const link of [null, "removed"]) {
  test(`the pin shows saved and incoming local notices with a ${link ?? "missing"} chat link`, async t => {
    const f = await fixture(t);
    if (link) await f.store.chat(async () => link);
    f.client.readThread = async () => { throw new Error("thread not found: removed"); };
    await f.store.reply("notice-" + "c".repeat(32), "Earlier notice", agentColor);
    await f.store.reply("ordinary", "Other board text", agentColor);
    const inbox = path.join(f.directory, "inbox");
    const name = "notice-" + "b".repeat(32) + ".txt";
    await fs.mkdir(inbox, { recursive: true });
    await f.store.start();
    assert.deepEqual((await f.talk.read()).entries.map(e => e.item.text), ["Earlier notice"]);
    await fs.writeFile(path.join(inbox, name), "Changed deadline");
    for (let wait = 0; wait < 300 && (await fs.readdir(inbox)).includes(name); wait++) await delay(25);
    assert.ok(!(await fs.readdir(inbox)).includes(name));
    assert.deepEqual((await f.talk.read()).entries.map(e => e.item.text), ["Earlier notice", "Changed deadline"]);
    assert.equal(await f.store.chat(), link);
    assert.equal(f.created.length, 0);
    assert.equal(f.sent.length, 0);
  });
}

test("a linked chat recovers missing board notices once and a fresh chat keeps only board notices", async t => {
  const f = await fixture(t);
  const missing = "notice-" + "a".repeat(32), shared = "notice-" + "b".repeat(32);
  await f.store.chat(async () => "chat");
  await f.store.reply(missing, "Board only", agentColor);
  await f.store.reply(shared, "Board copy", agentColor);
  await f.store.reply("ordinary", "Other board text", agentColor);
  const board = await f.store.read();
  f.entries.push(
    { turnId: "router-real", item: { id: shared, type: "agentMessage", text: "Recorded copy" } },
    { turnId: "old", item: { id: "reply", type: "agentMessage", text: "Private to this chat" } },
  );
  const messages = async () => (await f.talk.read()).entries.map(e => [e.turnId, e.item.text]);
  assert.deepEqual(await messages(), [
    [missing, "Board only"],
    ["router-real", "Recorded copy"],
    ["old", "Private to this chat"],
  ]);
  f.client.emit("event", { type: "message", data: { method: "item/completed", params: {
    threadId: "chat", turnId: "router-late", item: { id: missing, type: "agentMessage", text: "Late copy" },
  } } });
  assert.deepEqual(await messages(), [
    ["router-late", "Late copy"],
    ["router-real", "Recorded copy"],
    ["old", "Private to this chat"],
  ]);
  f.client.createThread = async () => ({ thread: { id: "fresh" } });
  await f.talk.startFresh({ threadId: "chat", persona: "Keep it brief." });
  assert.deepEqual(await messages(), [[missing, "Board only"], [shared, "Board copy"]]);
  assert.deepEqual(await f.store.read(), board);
  assert.equal(f.sent.length, 0);
});

test("saved notices hide Telegram destinations without editing the board, history or normal replies", async t => {
  const f = await fixture(t);
  await f.store.chat(async () => "chat");
  await f.store.reply("notice-" + "a".repeat(32), "Sam (tg://search?query=Sam) replied.", agentColor);
  await f.store.reply("notice-" + "b".repeat(32), "tg://openmessage?user_id=12", agentColor);
  const board = await f.store.read();
  const original = "[Nina](tg://resolve?domain=nina) sent https://example.org";
  f.entries.push(
    { turnId: "saved", item: { id: "notice-" + "c".repeat(32), type: "agentMessage", text: original } },
    { turnId: "ordinary", item: { id: "reply", type: "agentMessage", text: original } },
  );
  assert.deepEqual((await f.talk.read()).entries.map(e => e.item.text), [
    "Sam replied.", "Nina sent https://example.org", original,
  ]);
  assert.equal(f.entries[0]!.item.text, original);
  assert.deepEqual(await f.store.read(), board);
});

test("plain inbox notices keep names and message lines and consume link-only files quietly", async t => {
  const f = await fixture(t);
  const inbox = path.join(f.directory, "inbox");
  await f.store.queueNotice("Alex\ntg://search?query=Alex%20P\nAre you coming?");
  await f.store.queueNotice("<TG://resolve?domain=alex>");
  await f.store.start();
  for (let wait = 0; wait < 300 && (await fs.readdir(inbox)).length; wait++) await delay(25);
  assert.deepEqual(await fs.readdir(inbox), []);
  const expected = "Alex\nAre you coming?";
  assert.deepEqual((await f.talk.read()).entries.map(e => e.item.text), [expected]);
  const notes = (await f.store.read()).scene.elements.filter(e => e.id.startsWith("love-reply-notice-"));
  assert.deepEqual(notes.map(e => e.originalText ?? e.text), [expected]);
  assert.equal(f.sent.length, 0);
});

test("a reminder keeps its source on board recovery, even beside identical inbox text", async t => {
  const f = await fixture(t);
  const owner = "12345678-4321-4321-8321-000000000001";
  const inbox = path.join(f.directory, "inbox");
  await f.store.queueNotice("Check [`release`](tg://search?query=release)", owner);
  await f.store.queueNotice("Check release");
  await f.store.start();
  for (let wait = 0; wait < 300 && (await fs.readdir(inbox)).length; wait++) await delay(25);
  const verify = async (talk: typeof f.talk) => {
    const { entries } = await talk.read();
    assert.deepEqual(entries.map(e => e.item.text), ["Check release", "Check release"]);
    const linked = entries.filter(e => "noticeSource" in e.item && e.item.noticeSource === owner);
    assert.equal(linked.length, 1);
    return linked[0]!.item.id;
  };
  const id = await verify(f.talk);
  f.talk.close();
  const recovered = createLoveSpotTalk({
    client: f.client as unknown as Parameters<typeof createLoveSpotTalk>[0]["client"],
    store: f.store,
  });
  t.after(() => recovered.close());
  assert.equal(await verify(recovered), id);
  assert.equal(f.sent.length, 0);
  assert.equal(f.created.length, 0);
});

test("restarting between a decision's chat append and board write restores one linked pin entry without a turn", async t => {
  const { ElpisChatHistory } = await import("./router/sources/elpis-chat-history.mts");
  const f = await fixture(t);
  const owner = "12345678-4321-4321-8321-000000000001";
  const text = "Which release day works?";
  const inbox = path.join(f.directory, "inbox");
  await f.store.chat(async () => "chat");
  await f.store.queueNotice(text, owner);
  const [file] = await fs.readdir(inbox);
  const id = file!.slice(0, -4);
  new ElpisChatHistory(f.directory).append("chat", { id, text }, "");
  f.talk.close();
  await f.store.close();
  for (const replay of [true, false]) {
    const store = createLoveSpot({ directory: f.directory, screenshots: path.join(f.directory, "shots") });
    const history = new ElpisChatHistory(f.directory);
    let attempts = 0;
    Object.assign(f.client, {
      readThread: async () => ({
        thread: { id: "chat", cwd: f.directory }, data: history.merge("chat", { data: [] }), nextCursor: null,
      }),
      async appendAssistant(threadId: string, reply: { id: string; text: string }) {
        attempts++;
        const entry = history.append(threadId, reply, "");
        f.client.emit("event", { type: "message", data: {
          method: "item/completed", params: { threadId, ...entry },
        } });
      },
    });
    const talk = createLoveSpotTalk({
      client: f.client as unknown as Parameters<typeof createLoveSpotTalk>[0]["client"], store,
    });
    try {
      await store.start();
      for (let wait = 0; wait < 300 && (await fs.readdir(inbox)).length; wait++) await delay(25);
      assert.deepEqual(await fs.readdir(inbox), []);
      assert.equal(attempts, replay ? 1 : 0);
      assert.equal(history.merge("chat", { data: [] }).length, 1);
      const pin = await talk.read();
      assert.equal(pin.thread?.id, "chat");
      assert.deepEqual(pin.entries.map(({ item }) => [item.id, item.text, "noticeSource" in item && item.noticeSource]),
        [[id, text, owner]]);
      assert.equal((await store.read()).scene.elements.filter(e => e.id === "love-reply-" + id).length, 1);
    } finally {
      talk.close();
      await store.close();
    }
  }
  assert.deepEqual([f.sent, f.created], [[], []]);
});

test("local notices reach the existing small chat and board once, without a model turn", async t => {
  const f = await fixture(t);
  await f.store.chat(async () => "chat");
  const inbox = path.join(f.directory, "inbox");
  await fs.mkdir(inbox, { recursive: true });
  const id = "notice-" + "a".repeat(32);
  const file = path.join(inbox, id + ".txt");
  let attempts = 0;
  Object.assign(f.client, {
    async appendAssistant(threadId: string, item: { id: string; text: string }) {
      if (++attempts === 1) throw Error("offline");
      f.client.emit("event", {
        type: "message",
        data: { method: "item/completed", params: { threadId, turnId: id, item: { ...item, type: "agentMessage" } } },
      });
    },
  });
  await fs.writeFile(path.join(inbox, "notice-invalid.txt"), "Ignore this");
  await f.store.start();
  for (let send = 0; send < 2; send++) {
    await fs.writeFile(file, "Schedule update");
    for (let wait = 0; wait < 300 && (await fs.readdir(inbox)).includes(id + ".txt"); wait++) await delay(25);
    assert.ok(!(await fs.readdir(inbox)).includes(id + ".txt"));
  }
  assert.equal(attempts, 3);
  assert.deepEqual((await f.talk.read()).entries.map(e => e.item.text), ["Schedule update"]);
  assert.equal((await f.store.read()).scene.elements.filter(e => e.id === "love-reply-" + id).length, 1);
  assert.equal(f.sent.length, 0);
});

const astra = "gpt-6.3-astra";
const matildaCatalog = async () => ({
  data: [
    { model: "luna" },
    { model: astra, supportedReasoningEfforts: [{ reasoningEffort: "medium" }, { reasoningEffort: "high" }] },
    { model: "text", supportedReasoningEfforts: [{ reasoningEffort: "low" }], defaultReasoningEffort: "low" },
  ],
  nextCursor: null,
});

test("the board, pin and fresh chat prefer Astra at medium without changing the app's model or effort", async t => {
  const f = await fixture(t);
  const main = { model: "luna", provider: "openai", effort: "low" };
  Object.assign(f.client, { settings: async () => ({ main }), models: matildaCatalog });
  await f.talk.send({ text: "On the board" });
  f.finish();
  await f.talk.idle();
  await f.talk.send({ text: "From the pin", pinned: true });
  f.finish("turn-2");
  await f.talk.idle();
  assert.deepEqual(f.sent.map(({ model, effort }) => [model, effort]), [[astra, "medium"], [astra, "medium"]]);
  f.client.createThread = async value => {
    f.created.push(value);
    return { thread: { id: "fresh", ...value } };
  };
  await f.talk.startFresh({ threadId: "chat" });
  assert.deepEqual(f.created.map(request => request.model), [astra, astra]);
  assert.deepEqual(main, { model: "luna", provider: "openai", effort: "low" });
});

test("without Astra the pin follows the available main model and can use Astra when it appears", async t => {
  const f = await fixture(t);
  await f.talk.send({ text: "First", pinned: true });
  f.finish();
  await f.talk.idle();
  f.client.models = matildaCatalog;
  await f.talk.send({ text: "Again", pinned: true });
  assert.deepEqual(f.sent.map(({ model, effort }) => [model, effort]), [["luna", "medium"], [astra, "medium"]]);
  assert.equal(f.created.length, 1);
});

test("Matilda's effort survives reopening and a temporary model limitation without choosing a model for her", async t => {
  const f = await fixture(t);
  f.client.models = matildaCatalog;
  await f.talk.setMatilda({ effort: "high" });
  await assert.rejects(f.talk.setMatilda({ effort: "unknown" }));
  const reopened = createLoveSpot({ directory: f.directory, screenshots: path.join(f.directory, "shots") });
  t.after(() => reopened.close());
  const saved = await reopened.matildaSettings();
  assert.equal(saved.effort, "high");
  assert.equal(saved.modelChosen, false);
  await f.talk.send({ text: "Start", pinned: true });
  f.finish();
  await f.talk.idle();
  await f.talk.setMatilda({ model: "text", provider: "openai" });
  await f.talk.send({ text: "Use the smaller model" });
  f.finish("turn-2");
  await f.talk.idle();
  await f.talk.setMatilda({ model: astra, provider: "openai" });
  await f.talk.send({ text: "Resume", pinned: true });
  assert.deepEqual(f.sent.map(({ model, effort }) => [model, effort]), [
    [astra, "high"], ["text", "low"], [astra, "high"],
  ]);
  assert.equal((await reopened.matildaSettings()).effort, "high");
});

test("a previous Matilda choice, a deliberate reset and a later selection all take precedence over Astra", async t => {
  const f = await fixture(t);
  f.client.models = matildaCatalog;
  await fs.writeFile(path.join(f.directory, ".matilda-settings.json"), JSON.stringify({ model: "text", provider: "openai" }));
  await f.talk.send({ text: "Keep my previous choice" });
  f.finish();
  await f.talk.idle();
  await f.talk.setMatilda({ model: null, provider: null });
  await f.talk.setMatilda({ model: "text", provider: "openai", ifUnchosen: true });
  await f.talk.send({ text: "Follow the app", pinned: true });
  f.finish("turn-2");
  await f.talk.idle();
  await f.talk.setMatilda({ model: "text", provider: "openai" });
  await f.talk.send({ text: "Use my new selection" });
  assert.deepEqual(f.sent.map(item => item.model), ["text", "luna", "text"]);
});

test("an Astra listing on another provider never opts a new board into that model", async t => {
  const f = await fixture(t);
  Object.assign(f.client, {
    settings: async () => ({ main: { provider: "openrouter", model: "luna" } }),
    models: matildaCatalog,
  });
  await f.talk.send({ text: "Stay on my connection", pinned: true });
  assert.equal(f.created[0]!.provider ?? "openrouter", "openrouter");
  assert.equal(f.sent[0]!.model, "luna");
});

test("Matilda shared effort follows a confirmed full-chat pick through the pin, resume and new chats", async t => {
  const { startDesktopServer } = await import("./server.mts");
  const f = await fixture(t);
  const id = "00000000-0000-4000-8000-0000000000a1";
  const other = "00000000-0000-4000-8000-0000000000a2";
  await f.store.chat(async () => id);
  const client = Object.assign(f.client, {
    connected: true, pendingApprovals: [], close() {}, ragEnvironment: async () => ({}),
    listThreads: async () => ({ data: [], nextCursor: null }),
    models: matildaCatalog,
    readThread: async (id: string) => ({ thread: { id, model: astra, reasoningEffort: "medium" }, data: [], nextCursor: null }),
    resume: async (id: string) => ({ thread: { id, model: astra, reasoningEffort: "medium" }, activeTurnId: null }),
    setEffort: async (_id: string, { effort }: { effort: string }) => {
      if (effort === "low") throw Error("Rejected change");
      return { reasoningEffort: effort };
    },
  });
  const app = await startDesktopServer({ client, staticDir: f.directory, elpisHome: f.directory, loveSpot: { directory: f.directory } });
  t.after(() => app.close());
  const { origin, hash } = new URL(app.url);
  const headers = { origin, "content-type": "application/json" };
  const session = await fetch(origin + "/api/session", {
    method: "POST", headers, body: JSON.stringify({ token: new URLSearchParams(hash.slice(1)).get("token") }),
  });
  const cookie = session.headers.get("set-cookie")!.split(";")[0]!;
  const request = async (route: string, body?: object) => {
    const response = await fetch(origin + "/api/" + route, {
      headers: { ...headers, cookie }, ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) throw Error(await response.text());
    return response.json();
  };
  await request(`threads/${id}/effort`, { effort: "high" });
  await request(`threads/${other}/effort`, { effort: "medium" });
  await assert.rejects(request(`threads/${id}/effort`, { effort: "low" }));
  assert.equal((await request("love-spot/matilda")).effort, "high");
  assert.equal((await request(`threads/${id}/resume`, {})).thread.reasoningEffort, "high");
  assert.equal((await request(`threads/${other}/resume`, {})).thread.reasoningEffort, "medium");
  await f.talk.send({ text: "Sample", pinned: true });
  assert.equal(f.sent[0]!.effort, "high");
  f.finish("turn-1", "completed", "Done", id);
  await f.talk.idle();
  await request(`threads/${id}/turns`, { text: "Continue" });
  assert.equal(f.sent[1]!.effort, "high");
  await request("love-spot/matilda", { effort: "medium" });
  assert.equal((await request(`threads/${id}/resume`, {})).thread.reasoningEffort, "medium");
  await request("love-spot/matilda", { effort: "high" });
  const fresh = await f.talk.startFresh({ threadId: id });
  assert.equal(fresh.thread.reasoningEffort, "high");
  assert.equal((await f.store.matildaSettings()).effort, "high");
  await request(`threads/${id}/effort`, { effort: "medium" });
  assert.equal((await f.store.matildaSettings()).effort, "high", "the previous chat no longer owns the pin");
});

test("Matilda thread with no saved board effort inherits the resumed choice on the first pinned turn", async t => {
  const f = await fixture(t);
  await f.store.chat(async () => "chat");
  f.client.models = matildaCatalog;
  Object.assign(f.client, { resume: async () => ({ activeTurnId: null, thread: { id: "chat", reasoningEffort: "high" } }) });
  await f.talk.send({ text: "Sample", pinned: true });
  assert.equal(f.sent[0]!.effort, "high");
  assert.equal((await f.store.matildaSettings()).effort, "high");
});

test("Matilda shared effort wins over a delayed resume and an earlier model-list request", async t => {
  const f = await fixture(t);
  await f.store.chat(async () => "chat");
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  Object.assign(f.client, {
    resume: async () => {
      started.resolve();
      await resume.promise;
      return { activeTurnId: null, thread: { id: "chat", reasoningEffort: "medium" } };
    },
  });
  const opening = f.talk.read();
  await started.promise;
  await f.talk.setMatilda({ effort: "high" });
  resume.resolve();
  await opening;
  assert.equal((await f.store.matildaSettings()).effort, "high");

  const lookup = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  f.client.models = async () => {
    lookup.resolve();
    await release.promise;
    return matildaCatalog();
  };
  const sending = f.talk.send({ text: "Sample", pinned: true });
  await lookup.promise;
  await f.talk.setMatilda({ effort: "medium" });
  release.resolve();
  await sending;
  assert.equal(f.sent[0]!.effort, "medium", "a deliberate change in either direction wins before dispatch");
  assert.equal((await f.store.matildaSettings()).effort, "medium");
});
