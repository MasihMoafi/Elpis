import assert from "node:assert/strict";
import test from "node:test";
import { agentUpdates, mergeListedThreads } from "../lib/agents.ts";
import type { Thread } from "../lib/api.ts";
import { mergeSessionTeam, sessionTeamMap } from "../lib/session-team-map.ts";
import { teamScopes, selectedTeams, scopedTeam, type MapNode, type SessionsGraph } from "../lib/sessions-map.ts";

const root: Thread = { id: "current", name: "Review", cwd: "/project", status: { type: "idle" } };
const empty: SessionsGraph = { nodes: [], edges: [] };
const child = (id: string, parentThreadId = root.id, type = "idle"): Thread =>
  ({ id, parentThreadId, status: { type } });
const edge = (parent: string, child: string) => ({ source: "thread:" + parent, target: "thread:" + child });
const node = (id: string, kind: MapNode["kind"] = "agent"): MapNode =>
  ({ id: "thread:" + id, threadId: id, title: id, kind, state: "idle" });

function assertTeam(graph: SessionsGraph, descendants: Thread[]) {
  const expected = [root, ...descendants];
  assert.equal(graph.nodes.length, expected.length, "one card per thread");
  assert.equal(graph.edges.length, descendants.length, "one parent per agent");
  const cards = new Map(graph.nodes.map(card => [card.threadId, card]));
  for (const thread of expected) {
    const card = cards.get(thread.id);
    assert.equal(card?.id, "thread:" + thread.id);
    assert.equal(card?.kind, thread.id === root.id ? "chat" : "agent");
  }
  assert.deepEqual(new Set(graph.edges), new Set(descendants.map(t => edge(t.parentThreadId!, t.id))));
}

test("a worker beyond the first hundred stays under its idle lead without pulling in other chats", () => {
  const lead = child("lead");
  const workers = Array.from({ length: 121 }, (_, i) => child("agent-" + i, lead.id, i === 120 ? "active" : "idle"));
  const history = [
    { ...root, id: "same-project" }, child("other-agent", "same-project", "active"),
    { ...root, id: "older-project", cwd: "/older" }, child("historic", "older-project"),
  ];
  const graph = sessionTeamMap(root, [...history, ...workers, lead], new Set(), empty);
  assertTeam(graph, [lead, ...workers]);
  assert.deepEqual(graph.nodes.filter(node => node.state === "working").map(node => node.threadId), ["agent-120"]);
  assert.equal(graph.nodes.find(node => node.threadId === lead.id)?.state, "idle");
});

test("five leads and forty-five workers retain their own parents across duplicate live and saved observations", () => {
  const team = Array.from({ length: 5 }, (_, i) => {
    const lead = child("lead-" + i);
    return [lead, ...Array.from({ length: 9 }, (_, j) => child("worker-" + i + "-" + j, lead.id))];
  }).flat();
  const saved = {
    nodes: [node(root.id, "chat"), ...team.map(t => node(t.id))],
    edges: team.map(t => edge(t.parentThreadId!, t.id)),
  };
  const live = team.map(t => ({ ...t, status: { type: "active" } }));
  const threads = mergeListedThreads([root, ...team], [...live].reverse());
  const graph = sessionTeamMap(root, threads, new Set(), saved);
  assertTeam(graph, team);
  assert.equal(graph.nodes.filter(card => card.state === "working").length, 50);
  const family = sessionTeamMap(root, [...threads, child("one-off")], new Set(), saved);
  const scopes = teamScopes(family, [{ id: "check", name: "Review", members: ["worker-0-1", "other-root"] }]);
  assertTeam(scopedTeam(family, scopes.find(s => s.label === "5 teams of 10")), team);
  const run = scopedTeam(family, scopes.find(s => s.value === "run:check"));
  assert.deepEqual(run.nodes.map(node => node.threadId), [root.id, "lead-0", "worker-0-1"]);
  assert.deepEqual(run.edges, [edge(root.id, "lead-0"), edge("lead-0", "worker-0-1")]);
  assert.equal(scopedTeam(family, scopes.find(s => s.value === "solo")).nodes.length, 2);
  assert.equal(scopedTeam(family, scopes.find(s => s.value === "thread:lead-1")).nodes.length, 11);
  assert.equal(family.nodes.length, 52);
});

test("two same-sized batches can be inspected separately as new children arrive", () => {
  const groups = Array.from({ length: 10 }, (_, index) => {
    const lead = child("lead-" + index);
    return [lead, ...Array.from({ length: 9 }, (_, i) => child(lead.id + "-" + i, lead.id))];
  });
  const chosen = groups.filter((_, i) => i % 2 === 0);
  const picks = chosen.map(group => "thread:" + group[0]!.id);
  const family = sessionTeamMap(root, groups.flat(), new Set(), empty);
  const scopes = teamScopes(family);
  const scope = selectedTeams(scopes, [...picks, picks[0]!, "thread:missing"])!;
  assert.equal(scope.label, "5 teams · 50 agents");
  assertTeam(scopedTeam(family, scope), chosen.flat());
  const extra = child("new-child", "lead-0");
  const live = sessionTeamMap(root, [...groups.flat(), extra], new Set(), empty);
  const updated = selectedTeams(teamScopes(live), picks.toReversed())!;
  assert.equal(updated.value, scope.value);
  assertTeam(scopedTeam(live, updated), [...chosen.flat(), extra]);
  assert.equal(selectedTeams(scopes, ["thread:missing"]), undefined);
});

test("a shutdown closes the worker, a lost reference stays unknown, and a new turn can reactivate it", () => {
  const events = agentUpdates(root.id, {
    id: "tool", type: "collabAgentToolCall", tool: "wait",
    agentsStates: { stopped: { status: "shutdown" }, missing: { status: "notFound" }, ready: { status: "completed" } },
  });
  const team = events.map(({ id, status }) => ({ ...child(id), status }));
  const snapshot = (rows: Thread[]) => Object.fromEntries(
    sessionTeamMap(root, rows, new Set(), empty).nodes.map(node => [node.threadId, node.state]),
  );
  assert.deepEqual(snapshot(team), { current: "idle", stopped: "closed", missing: "unknown", ready: "idle" });
  assert.equal(snapshot(mergeListedThreads(team, [child("stopped", root.id, "active")])).stopped, "working");
});

test("native waiting flags and pending approvals override activity without inventing completion", () => {
  const team: Thread[] = [
    child("working", root.id, "active"), child("failed", root.id, "systemError"), child("approved-later"),
    child("unloaded", root.id, "notLoaded"), { id: "unknown", parentThreadId: root.id },
    ...["waitingOnApproval", "waitingOnUserInput"].map(flag => ({
      ...child(flag), status: { type: "active", activeFlags: [flag] },
    })),
  ];
  const graph = sessionTeamMap(root, team, new Set(["approved-later", undefined]), empty);
  assert.deepEqual(Object.fromEntries(graph.nodes.map(card => [card.threadId, card.state])), {
    current: "idle", working: "working", failed: "failed", "approved-later": "needs you",
    unloaded: "idle", unknown: "unknown", waitingOnApproval: "needs you", waitingOnUserInput: "needs you",
  });
});

test("a conflicting spawn cannot be repaired by a stale link or an explicit parent", () => {
  const team: Thread[] = [
    { id: "lead", source: { subAgent: { thread_spawn: { parent_thread_id: root.id } } } },
    { id: "worker", source: { subAgent: { threadSpawn: { parentThreadId: "lead" } } } },
    { ...child("reviewer", "lead"), source: { subAgent: { threadSpawn: { parentThreadId: "other" } } } },
  ];
  const stale = { nodes: [node(root.id, "chat"), node("reviewer")], edges: [edge(root.id, "reviewer")] };
  const family = sessionTeamMap(root, team, new Set(), stale);
  assertTeam(family, [child("lead"), child("worker", "lead")]);
  assert.deepEqual(mergeSessionTeam(stale, family).edges, family.edges);
});

test("live duplicates must agree and a selected root cannot hide a cycle through a saved child", () => {
  const saved = { nodes: [node(root.id, "chat"), node("worker")], edges: [edge(root.id, "worker")] };
  const duplicate = [child("worker"), child("worker", "other")];
  for (const rows of [duplicate, duplicate.toReversed()]) {
    assertTeam(sessionTeamMap(root, [...rows, child("valid")], new Set(), saved), [child("valid")]);
  }
  assert.deepEqual(sessionTeamMap({ ...root, parentThreadId: "worker" }, [], new Set(), saved), empty);
});

test("a current valid fork supersedes stale saved parentage without changing workflow membership", () => {
  const membership = { ...edge(root.id, "fork"), relation: "workflow" as const };
  const saved = { nodes: [node(root.id, "chat"), node("lead"), node("fork")],
    edges: [edge(root.id, "lead"), edge(root.id, "fork"), membership] };
  const fork = { ...child("fork", "lead"), forkedFromId: root.id, updatedAt: 20 };
  const current = sessionTeamMap(root, [fork, { ...child("fork"), updatedAt: 10 }], new Set(), saved);
  assertTeam(current, [child("lead"), fork]);
  assert.deepEqual(mergeSessionTeam(saved, current).edges, [edge(root.id, "lead"), membership, edge("lead", "fork")]);
});

test("orphans, cycles, archived branches and background commands do not make a team", () => {
  const unrelated = [
    child("missing-parent", "missing"), child("left", "right"), child("right", "left"), child("self", "self"),
    { ...child("archived"), archivedAt: 123 }, child("under-archive", "archived"), { ...child("command"), source: "exec" },
  ];
  assert.deepEqual(sessionTeamMap(root, unrelated, new Set(), empty), empty);
});

test("only unambiguous native agent edges can fill gaps left by the thread list", () => {
  const graph: SessionsGraph = {
    nodes: [
      node(root.id, "chat"), node("lead"), node("worker"), node("other", "chat"), node("ambiguous"),
      node("ticket", "worker"), node("router", "router"), node("workflow-child"), node("contact"),
      { ...node(root.id, "workflow"), id: "workflow:run" },
    ],
    edges: [
      edge(root.id, "lead"), edge("lead", "worker"), edge("other", "ambiguous"), edge(root.id, "ambiguous"),
      edge(root.id, "ticket"), edge(root.id, "router"), { source: "workflow:run", target: "thread:workflow-child" },
      { ...edge(root.id, "contact"), relation: "ticket" },
      { ...edge("lead", "contact"), type: "message" }, { ...edge("other", "worker"), type: "dependency" },
    ],
  };
  assertTeam(sessionTeamMap(root, [], new Set(), graph), [child("lead"), child("worker", "lead")]);
});

test("a partial live worker retains its saved lead and loses stale activity in both map views", () => {
  const saved: SessionsGraph = {
    nodes: [node(root.id, "chat"), node("lead"), { ...node("worker"), state: "working", taskTitle: "Check imports" },
      { ...node("run", "workflow"), id: "workflow:run" }],
    edges: [edge(root.id, "lead"), edge("lead", "worker"), { source: "workflow:run", target: "thread:worker" }],
  };
  const family = sessionTeamMap(root, [
    { id: "lead", source: { subagent: { thread_spawn: { parent_thread_id: root.id, agent_path: "/root/code_review" } } } },
    { id: "worker", name: "PRIVATE_KICKOFF", preview: "PRIVATE_KICKOFF", status: { type: "idle" } },
  ], new Set(), saved);
  assertTeam(family, [child("lead"), child("worker", "lead")]);
  const all = mergeSessionTeam(saved, family);
  assert.deepEqual(all.edges, saved.edges);
  for (const graph of [family, all]) {
    assert.equal(graph.nodes.find(card => card.threadId === "lead")?.title, "Code review");
    const worker = graph.nodes.find(card => card.threadId === "worker");
    assert.equal(worker?.title, "Check imports");
    assert.equal(worker?.state, "idle");
    assert.doesNotMatch(JSON.stringify(graph), /PRIVATE_KICKOFF/);
  }
});
