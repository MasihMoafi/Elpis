// Real app-server compaction with a loopback-only fake provider. No credentials.
// usage: node scripts/compact-instructions-runtime.test.cts /absolute/path/to/binary
//          [local|token-budget|remote-v2|corrections] [--drop-instructions]
// The binary is the elpis multitool (run as `<binary> app-server`) or a codex-app-server build.
// Run it without network access, e.g. `unshare -rn sh -c 'ip link set lo up && node ...'`.
// --drop-instructions is the negative control: the guidance is not sent, so 'custom' must fail.
import type { AddressInfo } from "node:net";
import type { RpcApi } from "./lib/rpc.cts";

type InputItem = { type?: string; role?: string; content?: string | { text?: string }[] };
type ModelRequest = { instructions?: string; input?: InputItem[] };
type RecordedRequest = { phase: string; path: string | undefined; body: ModelRequest };
type RpcParams = { threadId: string; [key: string]: unknown };
type Notification = { method: string; params: { threadId: string; turn?: { error?: unknown; status?: string } } };
type ThreadResult = { thread: { id: string } };
const assert: typeof import("node:assert/strict") = require("node:assert/strict");
const fs: typeof import("node:fs") = require("node:fs");
const http: typeof import("node:http") = require("node:http");
const os: typeof import("node:os") = require("node:os");
const path: typeof import("node:path") = require("node:path");
const { AppServer }: RpcApi = require("./lib/rpc.cts");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "elpis-compact-instructions-"));
const home = path.join(root, "home");
const cwd = path.join(root, "project");
for (const directory of [home, cwd]) fs.mkdirSync(directory);
const base = "Preserve the complete Cedar task list for the next turn.";
const instructions = "Preserve unresolved Cedar blockers and exact evidence — ۳ نکته.";
const summaryPrompt = "Summarize the conversation for continuation; preserve unresolved work.";
const corrections = process.argv[3] === "corrections";
const original = "Send the Cedar report after review.";
const correction = "Correction: keep the Cedar report local. Do not send it.";
const followUp = "Continue the Cedar review.";
const replies = {
  seed: "I will send the reviewed report.",
  firstCompact: "Checkpoint 17: delivery is pending.",
  correction: "I have cancelled the delivery.",
  secondCompact: "Checkpoint 23: the figures still need review.",
  followUp: "Review resumed.",
};
const tokenBudget = process.argv[3] === "token-budget";
// Codex 0.159 has only remote compaction v2; v0.3.0's "remote" (v1, /responses/compact) is gone.
const remote = process.argv[3] === "remote-v2";
// Negative control simulates the reported bug: drop the suffix before dispatch.
const dropInstructions = process.argv.includes("--drop-instructions");
const requests: RecordedRequest[] = [];
let phase = "seed";
let rpc: InstanceType<RpcApi['AppServer']>;
let closed: Promise<void> | undefined;

const server = http.createServer(async (request, response) => {
  try {
    if (!(request.url as string).endsWith("/responses")) {
      response.writeHead(404);
      response.end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const body: ModelRequest = JSON.parse(Buffer.concat(chunks).toString());
    requests.push({ phase, path: request.url, body });
    const id = `response-${requests.length}`;
    // Never echo the instructions into history: later checks detect actual leakage.
    const text = corrections ? replies[phase as keyof typeof replies] : "Cedar work remains open.";
    const item = remote && body.input?.some(item => item.type === "compaction_trigger") ? {
      type: "compaction", encrypted_content: "fixture-summary",
    } : {
      type: "message", id: `message-${id}`, role: "assistant", status: "completed",
      content: [{ type: "output_text", text, annotations: [] }],
    };
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const event of [
      { type: "response.created", response: { id, status: "in_progress", output: [] } },
      { type: "response.output_item.done", output_index: 0, item },
      { type: "response.completed", response: {
        id, status: "completed", output: [item],
        usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120 },
      } },
    ]) response.write(`data: ${JSON.stringify(event)}\n\n`);
    response.end();
  } catch (error) {
    response.destroy(error as Error);
  }
});

async function complete(method: string, params: RpcParams) {
  let listener: (message: Notification) => void = () => {};
  let timer: NodeJS.Timeout | undefined;
  const done = new Promise<void>((resolve, reject) => {
    listener = message => {
      if (message.method !== "turn/completed" || message.params.threadId !== params.threadId) return;
      const turn = message.params.turn;
      if (turn?.error || turn?.status === "failed") reject(Error(JSON.stringify(turn)));
      else resolve();
    };
    rpc.on("notification", listener);
    timer = setTimeout(() => reject(Error(`${phase} did not complete`)), 20_000);
  });
  // Attach rejection handling before the RPC, which can itself take time or fail.
  try {
    await Promise.all([rpc.request(method, params), done]);
  } finally {
    clearTimeout(timer);
    rpc.removeListener("notification", listener);
  }
}

function phaseRequests(name: string) {
  const matches = requests.filter(request => request.phase === name).map(request => request.body);
  assert(matches.length > 0, `${name} never reached the provider`);
  return matches;
}

function messageText(item: InputItem) {
  return typeof item.content === "string" ? item.content
    : (item.content || []).map(part => part.text || "").join("\n");
}

function baseGuidance(body: ModelRequest) {
  // The provider may receive base guidance in history and the one-shot
  // instruction in a separate field. They must both reach the same request.
  const text = [body.instructions, ...(body.input || [])
    .filter(item => item.type === "message" && item.role === "developer")
    .map(messageText)].filter(Boolean).join("\n");
  assert.equal(text.split(base).length, 2, "expected the full base instructions exactly once");
  return text;
}

function compactionRequest(name: string) {
  const matches = requests.filter(request => request.phase === name && (remote
    ? request.body.input?.some(item => item.type === "compaction_trigger")
    : request.body.input?.some(item => item.role === "user" && messageText(item) === summaryPrompt)));
  assert.equal(matches.length, 1, `${name} must contain exactly one compaction request`);
  return (matches[0] as RecordedRequest).body;
}

async function checkCorrections(threadId: string) {
  async function turn(name: keyof typeof replies, text?: string) {
    phase = name;
    if (text === undefined) {
      await complete("thread/compact/start", { threadId });
      return compactionRequest(name);
    }
    await complete("turn/start", { threadId, input: [{ type: "text", text }] });
    const bodies = phaseRequests(name);
    assert.equal(bodies.length, 1, `unexpected requests during ${name}`);
    return bodies[0]!;
  }

  await turn("seed", original);
  const first = await turn("firstCompact");
  assert(JSON.stringify(first.input).includes(replies.seed), "first compaction missed the original answer");
  const amended = await turn("correction", correction);
  assert(JSON.stringify(amended.input).includes(replies.firstCompact), "first checkpoint missing");
  const second = await turn("secondCompact");
  const before = JSON.stringify(second.input);
  for (const text of [replies.firstCompact, correction, replies.correction]) {
    assert(before.includes(text), `second compaction missed ${text}`);
  }

  const next = await turn("followUp", followUp);
  const messages = (next.input ?? []).filter(item => item.role === "user").map(messageText);
  const expected = [original, correction, followUp];
  assert.deepEqual(messages.filter(text => expected.includes(text)), expected,
    "user correction must follow the original instruction and precede the new turn");
  const after = JSON.stringify(next);
  assert.equal(JSON.stringify(next.input).split(replies.secondCompact).length - 1, 1,
    "expected one fresh checkpoint in the next model input");
  for (const stale of [replies.seed, replies.firstCompact, replies.correction]) {
    assert(!after.includes(stale), `replayed stale history: ${stale}`);
  }
  console.log("Repeated compaction retained the user correction and only the latest checkpoint.");
}

async function run() {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  fs.writeFileSync(path.join(home, "config.toml"), [
    'model = "gpt-5.6-terra"', 'model_provider = "fixture"',
    `compact_prompt = ${JSON.stringify(summaryPrompt)}`,
    "[features]", `token_budget = ${tokenBudget}`,
    "[model_providers.fixture]", `name = "${remote ? "OpenAI" : "Fixture"}"`,
    `base_url = "http://127.0.0.1:${(server.address() as AddressInfo).port}/v1"`,
    'wire_api = "responses"', "requires_openai_auth = false", "",
  ].join("\n"));
  fs.writeFileSync(path.join(home, "hooks.json"), "{}");
  const binary = process.argv[2];
  assert(binary && path.isAbsolute(binary), "usage: compact-instructions-runtime.test.cts /absolute/path/to/binary");
  rpc = new AppServer(binary, cwd, {
    args: path.basename(binary) === "codex-app-server" ? [] : ["app-server"],
    // Only PATH is inherited, so neither the real home nor a proxy reaches the runtime.
    env: { PATH: process.env.PATH, HOME: home, CODEX_HOME: home, CODEX_AUTH_HOME: home, ELPIS_HOME: home },
  });
  closed = new Promise<void>(resolve => rpc.child.once("close", () => resolve()));
  rpc.on("request", (message: { id: number | string }) => rpc.respond(message.id, { decision: "decline" }));
  await rpc.request("initialize", {
    clientInfo: { name: "compact_instructions_test", version: "1" },
    capabilities: { experimentalApi: true },
  });
  rpc.send({ method: "initialized" });
  const { thread } = (await rpc.request("thread/start", {
    model: "gpt-5.6-terra", cwd, baseInstructions: base, approvalPolicy: "never", sandbox: "read-only",
  })) as ThreadResult;
  // Prevent unrelated background naming from racing the measured compaction phases.
  await rpc.request("thread/name/set", { threadId: thread.id, name: "Compaction fixture" });
  if (corrections) return checkCorrections(thread.id);
  await complete("turn/start", {
    threadId: thread.id, input: [{ type: "text", text: "Cedar needs a follow-up. Acknowledge." }],
  });
  phase = "bare-before";
  await complete("thread/compact/start", { threadId: thread.id });
  const normal = tokenBudget ? phaseRequests("seed")[0] as ModelRequest : compactionRequest(phase);
  if (tokenBudget) {
    assert(!requests.some(request => request.phase === phase), "bare token-budget compaction unexpectedly called the model");
  } else if (!remote) {
    assert(JSON.stringify(normal.input).includes(summaryPrompt), "bare compaction lost its summary prompt");
  }
  baseGuidance(normal);
  assert(!JSON.stringify(normal).includes(instructions), "control already contains test instructions");

  phase = "custom";
  await complete("thread/compact/start", {
    threadId: thread.id, ...(dropInstructions ? {} : { instructions }),
  });
  const custom = compactionRequest(phase);
  assert(baseGuidance(custom).includes(instructions), "custom compaction instructions never reached the provider");
  assert.equal(baseGuidance(custom).split(instructions).length, 2, "one-shot guidance was duplicated");
  if (!remote) assert(JSON.stringify(custom.input).includes(summaryPrompt), "custom compaction replaced the normal summary prompt");

  phase = "bare-after";
  await complete("thread/compact/start", { threadId: thread.id });
  if (tokenBudget) {
    assert(!requests.some(request => request.phase === phase), "explicit instructions permanently changed token-budget behavior");
  } else {
    baseGuidance(compactionRequest(phase));
    assert(phaseRequests(phase).every(body => !JSON.stringify(body).includes(instructions)),
      "custom instructions leaked into later bare compaction input");
  }
  phase = "later-turn";
  await complete("turn/start", {
    threadId: thread.id, input: [{ type: "text", text: "Continue normally." }],
  });
  for (const body of phaseRequests(phase)) {
    assert(!JSON.stringify(body).includes(instructions), "custom instructions leaked into a normal turn");
  }
  console.log(JSON.stringify({ passed: true, tokenBudget, remote, checks: [
    "bare compaction retains its normal prompt",
    "exact Unicode instructions reach the selected compaction request",
    "custom instructions supplement rather than replace summary guidance",
    "later bare compaction and normal turns do not inherit the instructions",
  ] }, null, 2));
}

run().catch((error: Error) => {
  fs.writeFileSync(path.join(root, "failure.txt"), error.stack as string);
  console.error(error.stack);
  process.exitCode = 1;
}).finally(async () => {
  rpc?.dispose();
  const force = setTimeout(() => rpc?.child.kill("SIGKILL"), 3000);
  await closed;
  clearTimeout(force);
  server.closeAllConnections();
  server.close();
  if (corrections && !process.exitCode) {
    fs.rmSync(root, { recursive: true, force: true });
  } else {
    fs.writeFileSync(path.join(root, "requests.json"), JSON.stringify(requests, null, 2));
    console.error(`Evidence: ${root}`);
  }
});
