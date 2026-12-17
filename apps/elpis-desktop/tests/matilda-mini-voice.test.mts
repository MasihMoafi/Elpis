// 13 Nov, Masih, on the pinned Matilda's small chat: "the read-aloud differs from what I see on the screen". Her reply
// streams from the bridge as it is written, then is replaced by its cleaned-up final text; what she says must be the
// words shown, started at her first finished sentence, with nothing skipped or said twice.
import "./alias.mts";
import test from "node:test";
import assert from "node:assert/strict";
import { fixture, delta } from "../bridge/love-spot-talk.fixtures.mts";
import type { Entry } from "../lib/api.ts";

const { herReplies, miniVoice, readingProfile, speakReplies, shownReply } = await import("../components/matilda-mini-voice.ts");
const { spokenPieces } = await import("../components/read-aloud-text.ts");

const words = (text: string) => spokenPieces(text).join(" ").split(/\s+/).filter(Boolean);

for (const [name, text] of [
  ["a paragraph without sentence punctuation", "Read every word in this long paragraph ".repeat(150)],
  ["an unbroken Unicode passage", "گفتار😀".repeat(900)],
] as const) {
  test(`long speech preserves all text in promptly playable pieces: ${name}`, () => {
    const pieces = spokenPieces(text);
    assert.ok(pieces.join("").replace(/\s+/gu, "") === text.replace(/\s+/gu, ""), "no text is dropped or repeated");
    assert.ok(pieces.length > 1);
    assert.ok(pieces.every(piece => piece.length <= 280 && piece.isWellFormed()));
  });
}

/** Drives the bridge's Love Spot chat as the small chat sees it, speaking each update as the small chat does. */
async function conversation(t: test.TestContext, reply: string[], final: string) {
  const f = await fixture(t);
  const voice = miniVoice(),
    fed: { text: string; update: number }[] = [];
  let update = 0,
    shown = "";
  const stop = await f.talk.watch(value => {
    update++;
    const replies = herReplies(value.entries as Entry[], new Set());
    shown = replies.map(item => shownReply(item.text)).join(" ");
    speakReplies(voice, replies, {
      busy: value.busy,
      enabled: true,
      open: () => ({ feed: text => fed.push({ text, update }), end: () => {}, done: Promise.resolve() }),
    });
  });
  t.after(() => stop());
  await f.talk.send({ text: "Hi Matilda", pinned: true });
  const streaming: number[] = [];
  for (const part of reply) {
    delta(f, part);
    streaming.push(update);
  }
  f.finish("turn-1", "completed", final);
  return { fed, shown, streaming };
}

test("her voice says the words shown, starting while she still writes", async t => {
  const reply = ["<!--matilda:smile-->", "Hello **there**.", " How are you today? ", "I drew a box for you."];
  const { fed, shown, streaming } = await conversation(t, reply, reply.join(""));
  assert.equal(shown, "Hello there. How are you today? I drew a box for you.");
  assert.deepEqual(words(fed.map(item => item.text).join(" ")), words(shown), JSON.stringify(fed));
  assert.ok(fed[0] && fed[0].update <= streaming[1]!, `her first sentence is spoken before the reply ends: ${JSON.stringify({ fed, streaming })}`);
});

test("long prose streams whole words and a repeated final snapshot never replays the ending", () => {
  const voice = miniVoice(), played: string[] = [];
  const expected = Array.from({ length: 160 }, (_, index) => `word${index}`);
  const prose = expected.join(" ");
  let ended = 0;
  const update = (text: string, busy: boolean) =>
    speakReplies(voice, [{ id: "turn:reply", text }], {
      busy, enabled: true,
      open: () => ({
        feed: value => played.push(...value.trim().split(/\s+/)),
        end: () => { ended++; },
        done: Promise.resolve(),
      }),
    });
  for (const cut of ["word7", "word50", "word100", "word150"]) {
    const before = played.length;
    update(prose.slice(0, prose.indexOf(cut) + 3), true);
    assert.ok(played.length > before, "the reader keeps speaking while the reply grows");
    assert.deepEqual(played, expected.slice(0, played.length), "no word fragment reaches the reader");
    assert.equal(ended, 0);
  }
  update(prose, false);
  update(prose, false);
  assert.deepEqual(played, expected);
  assert.equal(ended, 1);
});

test("identical reply identifiers in BB and Outreach are each spoken once under the right face", () => {
  const voice = miniVoice(), played: [string, string][] = [];
  const entries = [{ turnId: "turn", item: { id: "answer", type: "agentMessage", text: "Ready." } }];
  for (const profile of ["bb", "outreach", "bb"] as const) {
    speakReplies(voice, herReplies(entries, new Set(), profile), {
      busy: false, enabled: true,
      open: id => ({
        feed: value => played.push([readingProfile(id), value]),
        end() {},
        done: Promise.resolve(),
      }),
    });
  }
  assert.deepEqual(played, [["bb", "Ready."], ["outreach", "Ready."]]);
  assert.equal(readingProfile("matilda"), "bb", "board playback stays with BB");
});

test("a second reply item plays after the first item's tail without restarting the pinned reader", () => {
  const voice = miniVoice(), played: string[] = [];
  let opened = 0, ended = 0;
  const update = (items: string[], busy: boolean) =>
    speakReplies(voice, items.map((text, index) => ({ id: `turn:reply-${index}`, text })), {
      busy, enabled: true,
      open: () => {
        opened++;
        return {
          feed: text => played.push(...words(text)),
          end: () => { ended++; },
          done: Promise.resolve(),
        };
      },
    });

  const first = "Start here. One last thought";
  update([first], true);
  assert.deepEqual(played, words("Start here."));
  update([first, "Next step. Still"], true);
  assert.deepEqual(played, words("Start here. One last thought Next step."));
  assert.equal(ended, 0);
  update([first, "Next step. Still writing"], false);
  assert.deepEqual(played, words("Start here. One last thought Next step. Still writing"));
  assert.equal(opened, 1, "opening a second player would cut off the queued speech");
  assert.equal(ended, 1);
});

test("a reply with a painting and a list is spoken as shown, without the painting", async t => {
  const reply = [
    "<!--matilda:listening-->",
    "Here is the plan. ",
    "- **First** the header.\n",
    "- Then `the footer`.\n",
    '```excalidraw\n[{"type":"rectangle","x":0,"y":0,"width":10,"height":10}]\n```\n',
    "Tell me what you think.",
  ];
  const { fed, shown } = await conversation(t, reply, reply.join(""));
  assert.doesNotMatch(shown, /excalidraw|rectangle|matilda:/);
  assert.deepEqual(words(fed.map(item => item.text).join(" ")), words(shown), JSON.stringify({ fed, shown }));
});

test("with her voice off, or after he stops her, nothing more of the reply is spoken", () => {
  const fed: string[] = [],
    open = () => ({ feed: (text: string) => fed.push(text), end: () => {}, done: Promise.resolve() });
  const reply = (text: string) => [{ id: "turn:reply", text }];
  speakReplies(miniVoice(), reply("<!--matilda:smile-->Hello there. More"), { busy: true, enabled: false, open });
  assert.deepEqual(fed, [], "voice off");
  const voice = miniVoice();
  speakReplies(voice, reply("<!--matilda:smile-->Hello there. More"), { busy: true, enabled: true, open });
  assert.deepEqual(fed, ["Hello there. "]);
  voice.suppress = true;
  speakReplies(voice, reply("<!--matilda:smile-->Hello there. More words. And"), { busy: true, enabled: true, open });
  speakReplies(voice, reply("Hello there. More words. And the end."), { busy: false, enabled: true, open });
  assert.deepEqual(fed, ["Hello there. "], "stopped mid-reply stays stopped");
});

test("unmuting a growing reply speaks only the words added after unmute", () => {
  const voice = miniVoice(), played: string[] = [];
  const update = (text: string, enabled: boolean, busy = true) =>
    speakReplies(voice, [{ id: "turn:reply", text }], {
      busy, enabled,
      open: () => ({ feed: value => played.push(value.trim()), end() {}, done: Promise.resolve() }),
    });
  update("First. ", true);
  update("First. Quiet words. ", false);
  update("First. Quiet words. ", true);
  update("First. Quiet words. New words. ", true);
  update("First. Quiet words. New words.", true, false);
  assert.deepEqual(played, ["First.", "New words."]);
});
