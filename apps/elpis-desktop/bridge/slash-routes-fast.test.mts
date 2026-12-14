import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startDesktopServer } from "./server.mts";
import { CHAT, AGENT, required, fixture, repository } from "./slash-routes.fixtures.mts";

test("compact starts the engine compaction, with the guidance as typed, only on an idle chat the app may write to", async () => {
  const { client, calls, threads } = fixture();
  await client.initialize();
  try {
    await client.compact(CHAT, {});
    assert.deepEqual(required(calls("thread/compact/start").at(-1)).params, { threadId: CHAT });
    await client.compact(CHAT, { instructions: "Keep the API names." });
    assert.deepEqual(required(calls("thread/compact/start").at(-1)).params, {
      threadId: CHAT,
      instructions: "Keep the API names.",
    });
    const sent = calls("thread/compact/start").length;
    await assert.rejects(client.compact(CHAT, { instructions: "   " }), /instructions/);
    await assert.rejects(client.compact(CHAT, { extra: 1 }), /Unsupported request fields/);
    await assert.rejects(client.compact("not-an-id", {}), /Invalid thread ID/);
    required(threads.get(CHAT)).status = { type: "active" };
    await assert.rejects(client.compact(CHAT, {}), /Wait for the current turn/);
    await assert.rejects(client.compact(AGENT, {}), /parent/);
    assert.equal(calls("thread/compact/start").length, sent, "a refused compaction reaches the engine never");
  } finally {
    client.close();
  }
});

test("review starts the engine review inline for each of the terminal's targets, and refuses anything else", async () => {
  const { client, calls, threads } = fixture();
  await client.initialize();
  try {
    const started = await client.review(CHAT, { target: { type: "uncommittedChanges" } });
    assert.deepEqual(required(calls("review/start").at(-1)).params, {
      threadId: CHAT,
      target: { type: "uncommittedChanges" },
      delivery: "inline",
    });
    assert.equal(started.turn.id, "review-turn");
    await client.review(CHAT, { target: { type: "baseBranch", branch: "main" } });
    assert.deepEqual(required(calls("review/start").at(-1)).params.target, { type: "baseBranch", branch: "main" });
    await client.review(CHAT, { target: { type: "commit", sha: "abc1234", title: "Fix the cache" } });
    assert.deepEqual(required(calls("review/start").at(-1)).params.target, {
      type: "commit",
      sha: "abc1234",
      title: "Fix the cache",
    });
    await client.review(CHAT, { target: { type: "custom", instructions: "Look at error handling." } });
    assert.deepEqual(required(calls("review/start").at(-1)).params.target, {
      type: "custom",
      instructions: "Look at error handling.",
    });
    const sent = calls("review/start").length;
    for (const target of [
      { type: "detached" },
      { type: "baseBranch" },
      { type: "baseBranch", branch: "--output=x" },
      { type: "commit", sha: "not a sha" },
      { type: "custom", instructions: " " },
      { type: "uncommittedChanges", extra: 1 },
      null,
    ])
      await assert.rejects(
        client.review(CHAT, { target }),
        /target|branch|commit|instructions|fields/i,
        JSON.stringify(target),
      );
    await assert.rejects(
      client.review(CHAT, { target: { type: "uncommittedChanges" }, delivery: "detached" }),
      /Unsupported request fields/,
    );
    required(threads.get(CHAT)).status = { type: "active" };
    await assert.rejects(client.review(CHAT, { target: { type: "uncommittedChanges" } }), /Wait for the current turn/);
    await assert.rejects(client.review(AGENT, { target: { type: "uncommittedChanges" } }), /parent/);
    assert.equal(calls("review/start").length, sent, "a refused review reaches the engine never");
  } finally {
    client.close();
  }
});

test("outside Git, Changes and /diff show the edits the chat recorded, a file edited twice as one; /review still needs Git", async () => {
  const plain = await fs.mkdtemp(path.join(os.tmpdir(), "elpis-slash-plain-"));
  const change = (file: string, type: string, diff: string, status = "completed") => ({
    id: `${file}-${type}`,
    type: "fileChange",
    status,
    changes: [{ path: path.join(plain, file), kind: { type }, diff }],
  });
  const items = [
    change("notes.md", "add", "one\ntwo\n"),
    change("src/app.py", "update", "@@ -1,2 +1,2 @@\n a = 1\n-b = 2\n+b = 3\n"),
    { id: "said", type: "agentMessage", text: "Done" },
    change("notes.md", "update", "@@ -2 +2 @@\n-two\n+three\n"),
    change("skip.txt", "add", "no\n", "declined"),
  ];
  const { client } = fixture({ cwd: plain, items });
  await client.initialize();
  try {
    const list = await client.git(CHAT, "changes");
    assert.ok("root" in list && "recorded" in list);
    assert.deepEqual([list.root, list.recorded, list.truncated], [plain, true, false]);
    assert.deepEqual(
      list.files.map(file => [file.path, file.status, file.added, file.removed, file.binary]),
      [
        ["notes.md", "added", 3, 1, false],
        ["src/app.py", "modified", 1, 1, false],
      ],
    );
    assert.deepEqual(await client.git(CHAT, "file", "notes.md"), {
      diff: "@@ -0,0 +1,2 @@\n+one\n+two\n@@ -2 +2 @@\n-two\n+three\n",
      truncated: false,
      binary: false,
    });
    await assert.rejects(client.git(CHAT, "file", "skip.txt"), /no change/i);
    const changes = await client.git(CHAT, "diff");
    assert.ok("diff" in changes);
    const { diff } = changes;
    assert.match(diff, /^--- a\/notes\.md\n\+\+\+ b\/notes\.md\n@@ -0,0 \+1,2 @@\n\+one\n/);
    assert.match(diff, /\n--- a\/src\/app\.py\n\+\+\+ b\/src\/app\.py\n@@ -1,2 \+1,2 @@\n a = 1\n-b = 2\n\+b = 3\n/);
    await assert.rejects(client.git(CHAT, "review"), /not a Git repository/);
  } finally {
    client.close();
    await fs.rm(plain, { recursive: true, force: true });
  }
});

test("git choices and diff come from the chat's own folder: branches, recent commits, tracked and untracked changes", async () => {
  const dir = await repository(),
    plain = await fs.mkdtemp(path.join(os.tmpdir(), "elpis-slash-plain-"));
  const { client, threads } = fixture({ cwd: dir });
  await client.initialize();
  try {
    const choices = await client.git(CHAT, "review");
    assert.ok("branches" in choices);
    assert.deepEqual(choices.branches, ["feature", "main"]);
    assert.equal(choices.current, "feature");
    assert.deepEqual(
      choices.commits.map(commit => commit.subject),
      ["second commit", "first commit"],
    );
    assert.match(required(required(choices.commits[0]).sha), /^[0-9a-f]{40}$/);
    const changes = await client.git(CHAT, "diff");
    assert.ok("diff" in changes);
    const { diff, truncated } = changes;
    assert.equal(truncated, false);
    assert.match(diff, /\+three-uncommitted/, "tracked change");
    assert.match(diff, /b\.txt/);
    assert.match(diff, /\+brand-new-untracked/, "untracked file");
    assert.doesNotMatch(diff, /\+two\n/, "committed changes are not part of the working diff");
    await assert.rejects(client.git(CHAT, "other"), /view/);
    required(threads.get(CHAT)).cwd = plain;
    await assert.rejects(client.git(CHAT, "review"), /not a Git repository/);
    delete required(threads.get(CHAT)).cwd;
    await assert.rejects(client.git(CHAT, "diff"), /folder/);
  } finally {
    client.close();
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(plain, { recursive: true, force: true });
  }
});

test("a huge working diff is cut at a fixed size and says so", async () => {
  const dir = await repository();
  await fs.writeFile(path.join(dir, "huge.txt"), "x".repeat(2_000_000) + "\n");
  const { client } = fixture({ cwd: dir });
  await client.initialize();
  try {
    const changes = await client.git(CHAT, "diff");
    assert.ok("diff" in changes);
    const { diff, truncated } = changes;
    assert.equal(truncated, true);
    assert.ok(diff.length <= 400_000 + 200, `kept ${diff.length} characters`);
  } finally {
    client.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("HTTP: compact, review and git are routed, POST-only or GET-only, behind the session cookie", async t => {
  const dir = await repository();
  const { client, calls } = fixture({ cwd: dir });
  await client.initialize();
  const out = await fs.mkdtemp(path.join(os.tmpdir(), "elpis-slash-out-"));
  await fs.writeFile(path.join(out, "index.html"), "<h1>Elpis</h1>");
  const app = await startDesktopServer({ client, staticDir: out });
  t.after(async () => {
    await app.close();
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(out, { recursive: true, force: true });
  });
  const url = new URL(app.url),
    origin = url.origin,
    token = new URLSearchParams(url.hash.slice(1)).get("token");
  const post = (pathname: string, data: unknown, cookie?: string) =>
    fetch(origin + pathname, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin, ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(data),
    });
  assert.equal((await post(`/api/threads/${CHAT}/compact`, {})).status, 401, "no session, no compaction");
  const cookie = required(required((await post("/api/session", { token })).headers.get("set-cookie")).split(";")[0]);
  const get = (pathname: string) => fetch(origin + pathname, { headers: { Cookie: cookie } });
  assert.equal((await post(`/api/threads/${CHAT}/service-tier`, { enabled: true }, cookie)).status, 200);
  assert.deepEqual(required(calls("thread/settings/update").at(-1)).params, {
    threadId: CHAT,
    serviceTier: "priority",
  });
  assert.equal((await post(`/api/threads/${CHAT}/compact`, { instructions: "short" }, cookie)).status, 200);
  assert.deepEqual(required(calls("thread/compact/start").at(-1)).params, { threadId: CHAT, instructions: "short" });
  const review = await post(`/api/threads/${CHAT}/review`, { target: { type: "uncommittedChanges" } }, cookie);
  assert.equal(review.status, 200);
  assert.equal((await review.json()).turn.id, "review-turn");
  assert.equal((await post(`/api/threads/${CHAT}/review`, { target: { type: "nope" } }, cookie)).status, 400);
  const choices = await (await get(`/api/threads/${CHAT}/git?view=review`)).json();
  assert.equal(choices.current, "feature");
  assert.match((await (await get(`/api/threads/${CHAT}/git?view=diff`)).json()).diff, /three-uncommitted/);
  assert.equal((await get(`/api/threads/${CHAT}/git?view=bad`)).status, 400);
  assert.equal((await get(`/api/threads/${CHAT}/git`)).status, 400);
  assert.equal((await get(`/api/threads/${CHAT}/compact`)).status, 405, "compaction is never a GET");
  // The review surface: the file list and one file's diff are GETs; throwing a file away is the one POST, and takes only a listed file.
  const changes = await (await get(`/api/threads/${CHAT}/git?view=changes`)).json();
  assert.deepEqual(
    changes.files.map((file: { path: string; status: string }) => [file.path, file.status]),
    [
      ["a.txt", "modified"],
      ["b.txt", "untracked"],
    ],
  );
  assert.match(
    (await (await get(`/api/threads/${CHAT}/git?view=file&path=b.txt`)).json()).diff,
    /\+brand-new-untracked/,
  );
  assert.equal((await get(`/api/threads/${CHAT}/git?view=file&path=..%2Fx`)).status, 400);
  assert.equal((await get(`/api/threads/${CHAT}/git?view=file&path=a.txt&other=1`)).status, 400);
  assert.equal(
    (await post(`/api/threads/${CHAT}/git`, { action: "discard" }, cookie)).status,
    400,
    "a discard names its file",
  );
  assert.equal(
    (await post(`/api/threads/${CHAT}/git`, { action: "commit", path: "a.txt" }, cookie)).status,
    400,
    "discard is the only write: no commit, push or pull request",
  );
  assert.equal(
    (await post(`/api/threads/${CHAT}/git`, { action: "discard", path: "b.txt" })).status,
    401,
    "no session, no discard",
  );
  assert.equal((await post(`/api/threads/${CHAT}/git`, { action: "discard", path: "b.txt" }, cookie)).status, 200);
  await assert.rejects(fs.access(path.join(dir, "b.txt")), "the new file is gone");
  assert.deepEqual(
    (await (await get(`/api/threads/${CHAT}/git?view=changes`)).json()).files.map(
      (file: { path: string }) => file.path,
    ),
    ["a.txt"],
  );
});

test("/fast toggles the real OpenAI thread service tier and accepts explicit on/off", async () => {
  const { client, calls } = fixture();
  await client.initialize();
  try {
    assert.equal((await client.setServiceTier(CHAT, {})).serviceTier, "priority");
    assert.equal((await client.setServiceTier(CHAT, {})).serviceTier, "default");
    assert.equal((await client.setServiceTier(CHAT, { enabled: true })).serviceTier, "priority");
    assert.equal((await client.setServiceTier(CHAT, { enabled: false })).serviceTier, "default");
    assert.deepEqual(
      calls("thread/settings/update").map(call => call.params),
      ["priority", "default", "priority", "default"].map(serviceTier => ({ threadId: CHAT, serviceTier })),
    );
    assert.equal(calls("turn/start").length, 0, "changing speed never starts a model turn");
    assert.equal(calls("turn/settings/update").length, 0, "an idle chat has no running turn to update");
  } finally {
    client.close();
  }
});

test("a saved effort cannot silently stand in for a live Persistent change", async () => {
  for (const options of [{}, { liveTierError: "Live settings unavailable" }, { finishOnTierUpdate: true }]) {
    const { client, calls } = fixture({ active: true, ...options });
    await client.initialize();
    try {
      const saved = await client.setEffort(CHAT, { effort: "persistent" });
      assert.equal(saved.reasoningEffort, "persistent");
      assert.deepEqual(calls("turn/settings/update").map(call => call.params), [
        { threadId: CHAT, turnId: "active-turn", effort: "persistent" },
      ]);
      assert.equal(calls("turn/start").length, 0);
      if (options.liveTierError || options.finishOnTierUpdate) {
        assert.match("warning" in saved ? String(saved.warning) : "", /future replies.*could not confirm/);
      } else {
        assert.equal("warning" in saved, false);
      }
    } finally {
      client.close();
    }
  }
});

test("/fast changes the running turn and saved speed without starting another turn", async () => {
  const { client, calls, tiers } = fixture({ active: true });
  await client.initialize();
  try {
    for (const [enabled, tier] of [
      [true, "priority"],
      [false, "default"],
    ] as const) {
      const result = await client.setServiceTier(CHAT, { enabled });
      assert.deepEqual(tiers(), { saved: tier, active: tier });
      assert.equal(result.activeTurnApplied, true, "the engine confirms the running turn changed");
      assert.deepEqual(required(calls("turn/settings/update").at(-1)).params, {
        threadId: CHAT,
        turnId: "active-turn",
        serviceTier: tier,
      });
    }
    assert.equal(calls("turn/start").length, 0);
  } finally {
    client.close();
  }
});

test("/fast keeps the saved speed when its captured active turn ends, without retargeting it", async () => {
  for (const [enabled, initial, saved] of [
    [true, null, "priority"],
    [false, "priority", "default"],
  ] as const) {
    const { client, calls, tiers } = fixture({ active: true, serviceTier: initial, finishOnTierUpdate: true });
    await client.initialize();
    try {
      const result = await client.setServiceTier(CHAT, { enabled });
      assert.deepEqual(tiers(), { saved, active: initial });
      assert.equal(calls("turn/settings/update").length, 1, "the captured turn is tried once");
      assert.equal(result.activeTurnApplied, false);
      assert.equal(calls("turn/start").length, 0, "an ended turn is never restarted to change speed");
    } finally {
      client.close();
    }
  }
});

test("/fast reports a rejected running-turn change while retaining the saved speed", async () => {
  for (const [enabled, initial, saved] of [
    [true, null, "priority"],
    [false, "priority", "default"],
  ] as const) {
    const { client, calls, tiers } = fixture({
      active: true,
      serviceTier: initial,
      liveTierError: "Fast is disabled by managed settings.",
    });
    await client.initialize();
    try {
      const result = await client.setServiceTier(CHAT, { enabled });
      assert.ok(result.warning);
      assert.match(result.warning, /saved for later turns.*running turn could not change speed/i);
      assert.match(result.warning, /disabled by managed settings/);
      assert.equal(result.activeTurnApplied, false);
      assert.deepEqual(tiers(), { saved, active: initial });
      assert.equal(calls("turn/start").length, 0);
    } finally {
      client.close();
    }
  }
});

test("/fast says in words that a running turn is gone, without the engine's chat id", async () => {
  const id = "01a1d556-07e2-7bc0-8bea-bc2cdebe961f";
  const { client, tiers } = fixture({ active: true, liveTierError: `thread not found: ${id}` });
  await client.initialize();
  try {
    const result = await client.setServiceTier(CHAT, { enabled: true });
    assert.equal(
      result.warning,
      "Fast is saved for later turns, but the running turn could not change speed. The running turn has ended.",
    );
    assert.equal(tiers().saved, "priority");
  } finally {
    client.close();
  }
});

test("/fast rejects other providers, unsupported models, invalid options and background agents before changing speed", async () => {
  for (const [options, id, body, message] of [
    [{ provider: "anthropic" }, CHAT, {}, /OpenAI/],
    [{ supportsFast: false }, CHAT, {}, /does not offer Fast/],
    [{}, CHAT, { enabled: "yes" }, /on or off/],
    [{}, CHAT, { secret: true }, /Unsupported request fields/],
    [{}, AGENT, {}, /parent|background|agent/i],
  ] as const) {
    const { client, calls } = fixture(options);
    await client.initialize();
    try {
      await assert.rejects(client.setServiceTier(id, body), message);
      assert.equal(calls("thread/settings/update").length, 0);
    } finally {
      client.close();
    }
  }
});

test("/fast reports an engine that does not apply the requested tier", async () => {
  const { client } = fixture({ refuseTier: true });
  await client.initialize();
  try {
    await assert.rejects(client.setServiceTier(CHAT, { enabled: true }), /did not apply/);
  } finally {
    client.close();
  }
});
