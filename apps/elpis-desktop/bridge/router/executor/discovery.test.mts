import { it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm, open, utimes, rename, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listSessions, sessionSettings } from "./discovery.mts";

for (const held of [false, true]) it(`reports a resumed chat once and preserves ${held ? "live process evidence" : "the newest transcript"}`, async t => {
  const home = await mkdtemp(join(tmpdir(), "router-discovery-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const folder = join(home, "sessions", "2026", "01", "01");
  await mkdir(folder, { recursive: true });
  const id = "00000000-0000-0000-0000-000000000001";
  const older = join(folder, `rollout-a-${id}.jsonl`), newer = join(folder, `rollout-b-${id}.jsonl`);
  for (const [file, cwd] of [[older, "/old"], [newer, "/new"]])
    await writeFile(file!, JSON.stringify({ type: "session_meta", payload: { id, cwd, originator: "elpis" } }) + "\n");
  await utimes(older, 1, 1);
  const handle = held ? await open(older, "r") : null;
  try {
    const rows = await listSessions({ home, elpisHome: home, claudeHome: join(home, "claude"), settings: { runtimes: ["elpis"], idleMs: 600_000 } });
    assert.equal(rows.length, 1, "one conversation is not one row per rollout file");
    assert.equal(rows[0]?.cwd, held ? "/old" : "/new");
    if (held) assert.equal(rows[0]?.state, "idle", "a held transcript is not replaced by an uncertain archived copy");
  } finally { await handle?.close(); }
});

it("keeps equal IDs in different runtimes separate and replaces all mirrored Gemini rollouts", async t => {
  const home = await mkdtemp(join(tmpdir(), "router-discovery-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const id = "00000000-0000-0000-0000-000000000001";
  for (const root of [home, join(home, ".codex")]) {
    const folder = join(root, "sessions", "2026", "01", "01");
    await mkdir(folder, { recursive: true });
    for (const suffix of ["a", "b"]) await writeFile(join(folder, `rollout-${suffix}-${id}.jsonl`),
      JSON.stringify({ type: "session_meta", payload: { id, cwd: "/project", originator: "cli" } }) + "\n");
  }
  const options = { home, elpisHome: home, claudeHome: join(home, "claude"), settings: { runtimes: ["elpis", "codex"] as const, idleMs: 600_000 } };
  const first = await listSessions({ ...options, settings: { ...options.settings, runtimes: [...options.settings.runtimes] } });
  assert.deepEqual(first.map(row => row.runtime).sort(), ["codex", "elpis"]);
  await mkdir(join(home, "elpis-claude"));
  await writeFile(join(home, "elpis-claude", "sessions.json"), JSON.stringify({ [id]: { agent: "agy", model: "agy/gemini" } }));
  const next = await listSessions({ ...options, settings: { ...options.settings, runtimes: ["elpis", "codex", "gemini"] } });
  assert.deepEqual(next.map(row => row.runtime).sort(), ["codex", "gemini"]);
});

it("discovers Gemini ACP sessions and keeps missing process evidence distinct from idle", async t => {
  const home = await mkdtemp(join(tmpdir(), "router-discovery-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(join(home, "elpis-claude"));
  await writeFile(
    join(home, "elpis-claude", "sessions.json"),
    JSON.stringify({
      active: {
        agent: "agy",
        model: "agy/gemini",
        active: { pid: process.pid, startedAt: Math.floor(Date.now() / 1000), cwd: "/project" },
      },
      saved: { agent: "agy", model: "agy/gemini", turns: [{ completedAt: 1 }] },
      ignored: { agent: "claude", model: "claude/sonnet" },
      _default: { model: "agy/gemini" },
    }),
  );
  const rows = await listSessions({
    home,
    elpisHome: home,
    claudeHome: join(home, "claude"),
    settings: { runtimes: ["gemini"], idleMs: 600_000 },
  });
  assert.deepEqual(
    rows.map(row => row.id),
    ["active", "saved"],
  );
  assert.equal(rows[0]?.state, "live");
  assert.equal(rows[0]?.cwd, "/project");
  assert.equal(rows[1]?.state, "unreachable");
  assert.ok((await sessionSettings(home)).runtimes.includes("gemini"));
});

it("refreshes names, evidence and visibility without keeping an earlier transcript alive", async t => {
  const home = await mkdtemp(join(tmpdir(), "directory-refresh-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const folder = join(home, "sessions", "2026", "01", "01");
  await mkdir(folder, { recursive: true });
  const id = "00000000-0000-0000-0000-000000000022";
  const file = join(folder, `rollout-a-${id}.jsonl`);
  const body = (cwd: string, originator = "elpis") =>
    JSON.stringify({ type: "session_meta", payload: { id, cwd, originator } }) + "\n";
  const list = (idleMs = 600_000) =>
    listSessions({ home, elpisHome: home, claudeHome: home, settings: { runtimes: ["elpis"], idleMs } });
  await writeFile(file, body("/one"));
  await utimes(file, 100, 100);
  const handle = await open(file, "r");
  try {
    assert.equal((await list())[0]?.state, "idle");
    await writeFile(join(home, "session_index.jsonl"), JSON.stringify({ id, thread_name: "New title" }) + "\n");
    const fresh = (await list(Number.MAX_SAFE_INTEGER))[0];
    assert.equal(fresh?.name, "New title");
    assert.equal(fresh?.state, "live");
    if (fresh) fresh.cwd = "/caller-edit";
    assert.equal((await list())[0]?.cwd, "/one", "the caller receives a separate row");
  } finally { await handle.close(); }
  assert.ok(["closed", "unreachable"].includes((await list())[0]?.state ?? ""));
  await writeFile(file + ".next", body("/two"));
  await utimes(file + ".next", 100, 100);
  await rename(file + ".next", file);
  assert.equal((await list())[0]?.cwd, "/two", "replacement has identical size and timestamp");
  await writeFile(file, body("/new"));
  await utimes(file, 100, 100);
  assert.equal((await list())[0]?.cwd, "/new", "in-place edit restored the old timestamp");
  if (process.getuid?.() !== 0) {
    await chmod(file, 0);
    const denied = (await list())[0];
    assert.equal(denied?.state, "unreachable");
    assert.equal(denied?.cwd, null);
    assert.equal(denied?.name, null);
    await chmod(file, 0o600);
  }
  await writeFile(file, body("/new", "elpis-agents"));
  assert.deepEqual(await list(), [], "a hidden helper cannot inherit the old chat's visibility");
  await rm(file);
  assert.deepEqual(await list(), []);
});

it("keeps overlapping Claude profiles separate and sees appended titles", async t => {
  const home = await mkdtemp(join(tmpdir(), "directory-homes-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const file = (profile: string) => join(home, profile, "projects", "project", "shared.jsonl");
  const list = (profile: string) =>
    listSessions({ home, elpisHome: home, claudeHome: join(home, profile), settings: { runtimes: ["claude"], idleMs: 2000 } });
  for (const profile of ["first", "second"]) {
    await mkdir(join(home, profile, "projects", "project"), { recursive: true });
    const text = profile + " 文".repeat(300);
    await writeFile(file(profile), JSON.stringify({ entrypoint: "cli", type: "user", message: { content: text } }) + "\n");
  }
  const both = await Promise.all(["first", "second", "first"].map(list));
  assert.deepEqual(both.map(rows => rows[0]?.subject?.split(" ")[0]), ["first", "second", "first"]);
  assert.equal(both[0]?.[0]?.subject?.length, 240);
  await writeFile(file("first"), JSON.stringify({ customTitle: "Changed" }) + "\n", { flag: "a" });
  assert.equal((await list("first"))[0]?.name, "Changed");
  assert.equal((await list("second"))[0]?.name, null);
});
