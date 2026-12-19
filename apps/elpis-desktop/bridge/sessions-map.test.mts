import { strict as assert } from "node:assert";
import { test } from "node:test";
import { layoutSessions, SESSION_ROW } from "../lib/sessions-map.ts";
import { buildSessionsMap } from "./sessions-map.mts";

const thread = (id: string, extra: Record<string, unknown> = {}) => ({ id, name: id, ...extra });

test("maps the router and its ticket chats using their ticket titles", () => {
  const graph = buildSessionsMap({
    threads: [thread("router"), thread("worker1"), thread("worker2")],
    router: { enabled: true, threadId: "router", tickets: [
      { title: "First ticket", threadId: "worker1" }, { title: "Second ticket", threadId: "worker2" },
    ] },
  });
  assert.deepEqual(graph.nodes.map(node => [node.id, node.kind, node.title]), [
    ["thread:router", "router", "Elpis"], ["thread:worker1", "worker", "First ticket"],
    ["thread:worker2", "worker", "Second ticket"],
  ]);
  assert.deepEqual(graph.edges, [
    { source: "thread:router", target: "thread:worker1" }, { source: "thread:router", target: "thread:worker2" },
  ]);
  assert.deepEqual(buildSessionsMap({ threads: [thread("router")], router: { enabled: false, threadId: "router" } }).nodes, []);
});

test("includes nested agents and ignores missing or archived parents", () => {
  const graph = buildSessionsMap({ threads: [
    thread("chat"), thread("child", { parentThreadId: "chat" }), thread("grandchild", { parentThreadId: "child" }),
    thread("orphan", { parentThreadId: "missing" }), thread("old", { archived: true }),
    thread("old-child", { parentThreadId: "old" }),
  ] });
  assert.deepEqual(graph.nodes.map(node => [node.id, node.kind]), [
    ["thread:chat", "chat"], ["thread:child", "agent"], ["thread:grandchild", "agent"],
  ]);
  assert.deepEqual(graph.edges, [
    { source: "thread:chat", target: "thread:child" }, { source: "thread:child", target: "thread:grandchild" },
  ]);
});

test("recovered agents keep their recorded parents and do not expose kickoff text as a title", () => {
  const spawn = (parent: string, path: string) => ({
    subagent: { thread_spawn: { parent_thread_id: parent, agent_path: path } },
  });
  const graph = buildSessionsMap({ threads: [
    { id: "leaf", source: spawn("lead", "/root/review/review_imports"), name: "PRIVATE_KICKOFF",
      preview: "PRIVATE_KICKOFF", status: { type: "unknown" } },
    { id: "lead", source: spawn("root", "/root/review"), preview: "", name: "Lead",
      workflowTaskTitle: "Check dependencies" },
    thread("root"),
  ] });
  assert.deepEqual(graph.edges, [
    { source: "thread:root", target: "thread:lead" },
    { source: "thread:lead", target: "thread:leaf" },
  ]);
  const lead = graph.nodes.find(node => node.threadId === "lead");
  assert.equal(lead?.taskTitle, "Check dependencies");
  const leaf = graph.nodes.find(node => node.threadId === "leaf");
  assert.equal(leaf?.title, "Review imports");
  assert.equal(leaf?.taskTitle, "Review imports");
  assert.equal(leaf?.state, "unknown");
  assert.doesNotMatch(JSON.stringify(graph), /PRIVATE_KICKOFF/);
});

test("native teams keep siblings apart and nested agents in their own team's rows", () => {
  const graph = buildSessionsMap({ threads: [
    thread("review"), thread("write"),
    thread("check", { source: { subAgent: { thread_spawn: { parent_thread_id: "review" } } } }),
    thread("draft", { parentThreadId: "write" }),
    thread("proof", { parentThreadId: "check" }), thread("verify", { parentThreadId: "check" }),
    thread("audit", { parentThreadId: "review" }),
  ] });
  const cards = layoutSessions({ nodes: graph.nodes, edges: [
    { source: "thread:draft", target: "thread:check", type: "message" },
    { source: "thread:proof", target: "thread:audit", type: "smoothstep" },
    ...graph.edges,
  ] });
  assert.equal(cards.length, 7);
  const position = (id: string) => {
    const card = cards.find(node => node.id === "thread:" + id);
    assert.ok(card, `missing ${id}`);
    return card.position;
  };
  const review = position("review"), check = position("check"), audit = position("audit"), proof = position("proof");
  const write = position("write"), draft = position("draft"), verify = position("verify");
  assert.ok(review.x < check.x && check.x < proof.x && write.x < draft.x);
  assert.equal(check.x, audit.x);
  assert.equal(proof.x, verify.x);
  assert.equal(Math.abs(proof.y - verify.y), SESSION_ROW);
  assert.equal(check.y, (proof.y + verify.y) / 2);
  assert.ok(Math.min(Math.abs(audit.y - proof.y), Math.abs(audit.y - verify.y)) >= SESSION_ROW);
  const group = [review.y, check.y, audit.y, proof.y, verify.y];
  assert.ok(Math.max(...group) + SESSION_ROW <= Math.min(write.y, draft.y) ||
    Math.max(write.y, draft.y) + SESSION_ROW <= Math.min(...group), "the two teams occupy separate rows");
});

test("includes workflow runs with their agents and real states", () => {
  const graph = buildSessionsMap({
    threads: [thread("root", { model: "m1" }), thread("agent", { workflowTaskTitle: "Older assignment" })],
    workflows: [{ id: "run", rootThreadId: "root", name: "Review", status: "failed", tasks: [
      { title: "Check", assignedThreadId: "agent", status: "running", model: "m2" },
    ] }],
  });
  assert.deepEqual(graph.nodes, [
    { id: "workflow:run", kind: "workflow", title: "Review", state: "failed", threadId: "root", model: "m1" },
    { id: "thread:agent", kind: "agent", title: "Check", taskTitle: "Check", state: "working", threadId: "agent", model: "m2" },
  ]);
  assert.deepEqual(graph.edges, [{ source: "workflow:run", target: "thread:agent" }]);
});

test("Show all chats includes every standalone chat once, newest first, without archived chats", () => {
  const threads = Array.from({ length: 132 }, (_, index) => thread(`chat${index}`, { updatedAt: index }));
  assert.equal(buildSessionsMap({ threads }).nodes.length, 0);
  const { nodes } = buildSessionsMap({
    threads: [...threads, thread("chat0"), thread("old", { archived: true })], showAllChats: true,
  });
  assert.deepEqual(nodes.map(node => node.threadId), threads.map(item => item.id).reverse());
});

test("a standalone chat without a title does not expose the first message", () => {
  const { nodes } = buildSessionsMap({ threads: [{ id: "untitled", preview: "PRIVATE_TEXT" }], showAllChats: true });
  assert.deepEqual(nodes.map(node => node.title), ["Untitled"]);
});

test("shows thread attention and live status", () => {
  const graph = buildSessionsMap({ threads: [
    thread("parent", { status: { type: "active", activeFlags: ["waitingOnUserInput"] } }),
    thread("child", { parentThreadId: "parent", status: { type: "active" }, model: "example" }),
  ] });
  assert.equal(graph.nodes[0]?.state, "needs you");
  assert.equal(graph.nodes[1]?.state, "working");
  assert.equal(graph.nodes[1]?.model, "example");
});

test("uses the sidebar's error state for failed chats", () => {
  const graph = buildSessionsMap({ threads: [
    thread("parent", { status: { type: "systemError" } }), thread("child", { parentThreadId: "parent" }),
  ] });
  assert.equal(graph.nodes[0]?.state, "failed");
});


test("agents outside the loaded chat list use recorded titles without returning their private kickoff", () => {
  const graph = buildSessionsMap({ threads: [
    thread("root"),
    { id: "named", parentThreadId: "root", name: "Review imports", preview: "PRIVATE_KICKOFF",
      source: { subAgent: { thread_spawn: { agent_path: "/root/worker" } } } },
    thread("nickname", { parentThreadId: "root", name: null, agentNickname: "Ada", preview: "" }),
    { id: "unnamed", parentThreadId: "root", preview: "PRIVATE_KICKOFF" },
  ] });
  assert.equal(graph.nodes.find(node => node.threadId === "named")?.taskTitle, "Review imports");
  assert.equal(graph.nodes.find(node => node.threadId === "nickname")?.title, "Ada");
  assert.equal(graph.nodes.find(node => node.threadId === "unnamed")?.taskTitle, undefined);
  assert.doesNotMatch(JSON.stringify(graph), /PRIVATE_KICKOFF/);
});
