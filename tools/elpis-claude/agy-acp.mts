// ACP agent for Antigravity (`agy`, Google sign-in): lets the Elpis bridge run Gemini (and the
// other Antigravity models) exactly as it runs Claude Code. One `agy` print-mode process per
// session, in its NDJSON stream mode: each {"event":"user"} line is one turn; `step_update`
// events stream text and tool steps; `result` ends the turn. Tool steps are reported with
// Claude Code's tool names, which the bridge already draws as Elpis items.
//
// Approvals: agy has no approval channel in print mode, but runs PreToolUse hooks from each
// workspace's .agents/hooks.json. The wrapper adds its own hooks folder as a workspace;
// agy-gate.mts forwards tool decisions through this wrapper's session/request_permission.
// Full access and Plan keep those hooks active so the bridge can allow or deny within scope;
// only explicit Bypass passes --dangerously-skip-permissions. Plan mode uses --mode plan.
import { spawn, execFile } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { readFile, writeFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
import { randomUUID } from "node:crypto";
import { endGroup, endWorkers, trackWorker } from "./worker-lifecycle.mts";

type ToolParameters = {
  [key: string]: unknown;
  AbsolutePath?: string; TargetFile?: string; FilePath?: string; Path?: string;
  CommandLine?: string; Query?: string; Pattern?: string; SearchPath?: string;
  SearchDirectory?: string; DirectoryPath?: string;
};
type AgyTool = { name?: string | undefined; parameters?: ToolParameters | undefined; output?: unknown };
type AgyEvent = {
  event?: string; conversation_id?: string; init?: { conversation_id?: string };
  agent_state?: { context_window_usage?: { estimated_tokens_used?: number; max_context_tokens?: number } };
  step_update?: {
    step_type?: string;
    text_delta?: string;
    thinking_delta?: string;
    step_index?: number;
    tool_info?: AgyTool;
    tool_name?: string;
    state?: string;
    error?: unknown;
  };
  result?: { status?: string; error?: string; usage?: { input_tokens?: number; output_tokens?: number; cache_read_tokens?: number } };
};
type PromptContent = { type: string; text?: string; data?: string; uri?: string; mimeType?: string };
type PromptResult = { stopReason: string; usage?: { inputTokens: number; outputTokens: number; cachedReadTokens: number; cachedWriteTokens: number; totalTokens: number } };
type ElpisMeta = { catalogOnly?: boolean; initialModel?: string; initialMode?: string; initialEffort?: string | null };
type ProcSpec = { rawModel: string; rawEffort: string | null; concreteModel: string; effort: string | null; mode: string };
type Session = {
  id: string; cwd: string; model: string; effort: string | null; mode: string; conversationId: string | null | undefined;
  proc: ChildProcessWithoutNullStreams | null; procSpec?: ProcSpec; gate?: { path: string; close: () => void };
  imageDir?: string; instructions: string | null; instructionsSent: boolean; pendingSteers: string[];
  initWaiters: ((conversationId: string | null | undefined) => void)[];
  turn: { resolve: (result: PromptResult) => void; reject: (reason: unknown) => void; cancelled: boolean;
    tools: Map<string, { before?: string | null; done?: boolean }>; usage: { input: number; output: number; cached: number } } | null;
};
type RequestParams = {
  sessionId?: string; cwd?: string; configId?: string; value?: string; modeId?: string; prompt?: PromptContent[];
  _meta?: { systemPrompt?: { append?: string }; elpis?: ElpisMeta };
};
type ClientMessage = { id?: string | number; method?: string; params?: RequestParams; error?: unknown; result?: PermissionReply };
type PermissionReply = { outcome?: { outcome?: string; optionId?: string } };
type Model = { value: string; name: string; description: string; efforts?: string[]; defaultEffort?: string | null };

const AGY = process.env.AGY_BIN ?? `${process.env.HOME}/.local/bin/agy`;
const DEFAULT_MODEL = process.env.AGY_DEFAULT_MODEL ?? "gemini-3.8-flash-medium";
const send = (msg: object) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
const notify = (sessionId: string, update: object) => send({ method: "session/update", params: { sessionId, update } });
// Requests this agent sends its client (the bridge), answered on stdin.
let requestSeq = 0;
const pendingRequests = new Map<string | number, { resolve: (value: PermissionReply | undefined) => void; reject: (reason: unknown) => void }>();
const request = (method: string, params: object) => new Promise<PermissionReply | undefined>((resolve, reject) => {
  const id = `agy-${++requestSeq}`;
  pendingRequests.set(id, { resolve, reject });
  send({ id, method, params });
});

// The tools Elpis asks about: commands and file edits; reading and searching run unasked.
const GATED_TOOLS = "run_command|send_command_input|write_to_file|replace_file_content|multi_replace_file_content|sed_file|notebook_edit|notebook_execution";
const HOOKS_DIR = join(process.env.ELPIS_HOME || join(process.env.HOME as string, ".elpis-next"), "elpis-claude", "agy-approvals");
let hooksWritten = false;
function writeHooks() {
  if (hooksWritten) return;
  mkdirSync(join(HOOKS_DIR, ".agents"), { recursive: true });
  const gate = fileURLToPath(new URL("./agy-gate.mts", import.meta.url));
  const hook = { command: `"${process.execPath}" "${gate}"`, timeout: 86400 };
  writeFileSync(
    join(HOOKS_DIR, ".agents", "hooks.json"),
    JSON.stringify({ "elpis-approvals": { PreToolUse: [{ matcher: GATED_TOOLS, hooks: [hook] }] } }, null, 1),
  );
  hooksWritten = true;
}
// One socket per session: the hook sends the tool call, Elpis's answer goes back.
function approvalSocket(s: Session) {
  const path = join(tmpdir(), `elpis-agy-${process.pid}-${randomUUID().slice(0, 8)}.sock`);
  const server = createServer((conn) => {
    let buf = "";
    conn.on("data", async (d) => {
      buf += d;
      const i = buf.indexOf("\n");
      if (i < 0) return;
      const asked: { name?: string; args?: ToolParameters } = JSON.parse(buf.slice(0, i)).toolCall ?? {};
      const tool = describe({ name: asked.name, parameters: asked.args });
      const reply = await request("session/request_permission", {
        sessionId: s.id,
        toolCall: { toolCallId: randomUUID(), title: tool.title, kind: tool.name === "Bash" ? "execute" : "edit", rawInput: tool.input, _meta: { claudeCode: { toolName: tool.name } } },
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "reject", name: "Reject", kind: "reject_once" }],
      }).catch(() => null);
      conn.end(JSON.stringify({ allowed: reply?.outcome?.outcome === "selected" && reply.outcome.optionId === "allow" }) + "\n");
    });
  });
  server.listen(path);
  return { path, close: () => { server.close(); try { rmSync(path, { force: true }); } catch {} } };
}

const EFFORT_ORDER = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
const EFFORT_SUFFIX = /-(minimal|low|medium|high|xhigh|max)$/i;
const EFFORT_NAME_SUFFIX = /\s+(?:\((Minimal|Low|Medium|High|XHigh|Max)\)|(Minimal|Low|Medium|High|XHigh|Max))$/i;
const EFFORT_LABELS: Record<string, string> = {
  minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "XHigh", max: "Max",
};
const AGY_DESC = "Antigravity, your Google sign-in";
const CATALOG_TTL_MS = 86_400_000;

let familyVariants = new Map<string, Map<string, string>>();
let familyDefaults = new Map<string, string>();
let legacyAlias = new Map<string, { family: string; effort: string }>();
let modelList: Promise<Model[]> | null = null;
let catalogFromDisk = false;

function rankEffort(effort: string) {
  const idx = EFFORT_ORDER.indexOf(effort as (typeof EFFORT_ORDER)[number]);
  return idx >= 0 ? idx : 99;
}

function buildGroupedModels(rawList: Model[]): Model[] {
  const byBase = new Map<string, { effort: string; raw: Model }[]>();
  for (const raw of rawList) {
    const match = EFFORT_SUFFIX.exec(raw.value);
    if (!match) continue;
    const base = raw.value.slice(0, match.index);
    const effort = match[1]!.toLowerCase();
    const list = byBase.get(base) ?? [];
    list.push({ effort, raw });
    byBase.set(base, list);
  }
  const nextFamilies = new Map<string, Map<string, string>>();
  const nextDefaults = new Map<string, string>();
  const nextLegacy = new Map<string, { family: string; effort: string }>();
  const emitted = new Set<string>();
  const grouped: Model[] = [];
  for (const raw of rawList) {
    const match = EFFORT_SUFFIX.exec(raw.value);
    const base = match ? raw.value.slice(0, match.index) : null;
    const variants = base ? byBase.get(base) : undefined;
    if (base && variants && new Set(variants.map((v) => v.effort)).size >= 2) {
      if (emitted.has(base)) continue;
      emitted.add(base);
      const variantMap = new Map<string, string>();
      const efforts: string[] = [];
      for (const item of [...variants].sort((a, b) => rankEffort(a.effort) - rankEffort(b.effort))) {
        if (!variantMap.has(item.effort)) {
          variantMap.set(item.effort, item.raw.value);
          efforts.push(item.effort);
        }
        nextLegacy.set(item.raw.value, { family: base, effort: item.effort });
      }
      const def = efforts.includes("medium") ? "medium" : efforts[0]!;
      nextFamilies.set(base, variantMap);
      nextDefaults.set(base, def);
      const cleanName = raw.name.replace(EFFORT_NAME_SUFFIX, "").trim() || raw.name;
      grouped.push({ value: base, name: cleanName, description: raw.description || AGY_DESC, efforts, defaultEffort: def });
    } else {
      grouped.push({ ...raw, efforts: [], defaultEffort: null });
    }
  }
  familyVariants = nextFamilies;
  familyDefaults = nextDefaults;
  legacyAlias = nextLegacy;
  return grouped;
}

function hydrateFromDiskCatalog(): Model[] | null {
  const file = process.env.AGY_CATALOG_FILE;
  if (!file) return null;
  try {
    const saved = JSON.parse(readFileSync(file, "utf8")) as {
      at?: number;
      models?: { value: string; name: string; description?: string }[];
      efforts?: Record<string, { levels?: { reasoningEffort: string }[]; current?: string | null }>;
    };
    if (!saved?.models?.length || typeof saved.at !== "number" || Date.now() - saved.at > CATALOG_TTL_MS) return null;
    const effortsMap = saved.efforts ?? {};
    const flatCounts = new Map<string, number>();
    for (const m of saved.models) {
      const match = EFFORT_SUFFIX.exec(m.value);
      if (!match) continue;
      const base = m.value.slice(0, match.index);
      const next = (flatCounts.get(base) ?? 0) + 1;
      if (next >= 2) return null;
      flatCounts.set(base, next);
    }
    const nextFamilies = new Map<string, Map<string, string>>();
    const nextDefaults = new Map<string, string>();
    const nextLegacy = new Map<string, { family: string; effort: string }>();
    const hydrated: Model[] = saved.models.map((m) => {
      const entry = effortsMap[m.value];
      const levels = (entry?.levels ?? []).map((l) => l.reasoningEffort).filter(Boolean);
      if (levels.length >= 2) {
        const variantMap = new Map<string, string>();
        for (const lvl of levels) {
          const rawId = `${m.value}-${lvl}`;
          variantMap.set(lvl, rawId);
          nextLegacy.set(rawId, { family: m.value, effort: lvl });
        }
        const def = entry?.current && levels.includes(entry.current) ? entry.current : (levels.includes("medium") ? "medium" : levels[0]!);
        nextFamilies.set(m.value, variantMap);
        nextDefaults.set(m.value, def);
        return { value: m.value, name: m.name, description: m.description ?? AGY_DESC, efforts: levels, defaultEffort: def };
      }
      return { value: m.value, name: m.name, description: m.description ?? AGY_DESC, efforts: [], defaultEffort: null };
    });
    familyVariants = nextFamilies;
    familyDefaults = nextDefaults;
    legacyAlias = nextLegacy;
    catalogFromDisk = true;
    return hydrated;
  } catch {
    return null;
  }
}

function models(forceLive = false) {
  if (forceLive && catalogFromDisk) {
    modelList = null;
    catalogFromDisk = false;
  }
  if (!forceLive && !modelList) {
    const cached = hydrateFromDiskCatalog();
    if (cached) {
      modelList = Promise.resolve(cached);
      return modelList;
    }
  }
  // `agy models` prints "id<TAB>name" lines (and a progress line without a tab).
  modelList ??= new Promise<Model[]>((resolve) => execFile(AGY, ["models"], { timeout: 60_000 }, (err, out) => {
    if (err) process.stderr.write(`agy models: ${err.message}\n`);
    const rawList = String(out ?? "").split("\n").map((l) => l.split("\t"))
      .filter((p): p is [string, string] => p.length === 2 && Boolean(p[0]?.trim()))
      .map(([value, name]) => ({ value: value.trim(), name: name.trim(), description: AGY_DESC }));
    const list = buildGroupedModels(rawList);
    if (!list.length) modelList = null;
    catalogFromDisk = false;
    resolve(list);
  }));
  return modelList;
}

function resolveSelection(modelId: string, requestedEffort: string | null) {
  const variants = familyVariants.get(modelId);
  if (variants) {
    const eff = requestedEffort && variants.has(requestedEffort)
      ? requestedEffort
      : (familyDefaults.get(modelId) ?? variants.keys().next().value ?? null);
    return { concreteModel: (eff && variants.get(eff)) ?? modelId, effort: eff };
  }
  const alias = legacyAlias.get(modelId);
  if (alias) {
    const famVariants = familyVariants.get(alias.family);
    const eff = requestedEffort && famVariants?.has(requestedEffort) ? requestedEffort : alias.effort;
    return { concreteModel: famVariants?.get(eff) ?? modelId, effort: eff };
  }
  return { concreteModel: modelId, effort: requestedEffort || null };
}

function matchesProcSpec(s: Session) {
  if (!s.procSpec || s.procSpec.mode !== s.mode) return false;
  const target = resolveSelection(s.model, s.effort);
  if (s.procSpec.concreteModel === target.concreteModel && s.procSpec.effort === target.effort) return true;
  return s.procSpec.rawModel === s.model && s.procSpec.rawEffort === s.effort;
}

async function resolveModelInput(value: string, currentEffort: string | null) {
  const list = await models();
  if (list.some((m) => m.value === value)) {
    const entry = list.find((m) => m.value === value);
    const efforts = entry?.efforts ?? [];
    const nextEffort = efforts.length
      ? (currentEffort && efforts.includes(currentEffort) ? currentEffort : (entry?.defaultEffort ?? efforts[0]!))
      : null;
    return { model: value, effort: nextEffort };
  }
  const alias = legacyAlias.get(value);
  if (alias) return { model: alias.family, effort: alias.effort };
  const family = list.filter((m) => m.value.startsWith(`${value}-`));
  const matched = (family.find((m) => m.value === `${value}-medium`) ?? family[0])?.value ?? value;
  return { model: matched, effort: currentEffort };
}

async function configOptions(s: Session) {
  const list = await models();
  const alias = legacyAlias.get(s.model);
  const currentId = alias?.family ?? s.model;
  const entry = list.find((m) => m.value === currentId);
  const efforts = entry?.efforts ?? [];
  const rawEffort = s.effort ?? alias?.effort ?? null;
  const currentEffort = efforts.length
    ? (rawEffort && efforts.includes(rawEffort) ? rawEffort : (entry?.defaultEffort ?? efforts[0]!))
    : null;
  const options: object[] = [{
    id: "model",
    name: "Model",
    type: "select",
    currentValue: entry?.value ?? s.model,
    options: list.map(({ value, name, description }) => ({ value, name, description })),
  }];
  if (efforts.length) {
    options.push({
      id: "effort",
      name: "Reasoning effort",
      category: "thought_level",
      type: "select",
      currentValue: currentEffort,
      options: efforts.map((value) => ({ value, name: EFFORT_LABELS[value] ?? value })),
    });
  }
  return options;
}

// Smallest one-hunk diff (common head and tail kept as context) in Claude Code's structuredPatch form.
function patch(oldText: string, newText: string) {
  const a = oldText.split("\n"), b = newText.split("\n");
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  if (head === a.length && head === b.length) return [];
  const ctx = 3, from = Math.max(0, head - ctx), aEnd = a.length - tail, bEnd = b.length - tail;
  const after = Math.min(tail, ctx);
  const lines = [...a.slice(from, head).map((l) => ` ${l}`), ...a.slice(head, aEnd).map((l) => `-${l}`), ...b.slice(head, bEnd).map((l) => `+${l}`), ...a.slice(aEnd, aEnd + after).map((l) => ` ${l}`)];
  return [{ oldStart: from + 1, oldLines: aEnd + after - from, newStart: from + 1, newLines: bEnd + after - from, lines }];
}
const readOr = (path: string) => readFile(path, "utf8").catch(() => null);

// agy tool step -> Claude Code tool name, input and title.
function describe(tool: AgyTool): { name: string; input: ToolParameters; title: string; file?: string | undefined } {
  const p = tool?.parameters ?? {};
  const file = p.AbsolutePath ?? p.TargetFile ?? p.FilePath ?? p.Path;
  switch (tool?.name) {
    case "run_command": return { name: "Bash", input: { command: p.CommandLine ?? "" }, title: p.CommandLine ?? "command" };
    case "view_file": return { name: "Read", input: { file_path: file }, title: `Read ${basename(file ?? "")}` };
    case "write_to_file": return { name: "Write", input: { file_path: file }, title: `Write ${basename(file ?? "")}`, file };
    case "replace_file_content": case "multi_replace_file_content": case "sed_file":
      return { name: "Edit", input: { file_path: file }, title: `Edit ${basename(file ?? "")}`, file };
    case "grep_search": return { name: "Grep", input: { pattern: p.Query ?? p.Pattern, path: p.SearchPath ?? p.SearchDirectory }, title: `Search ${p.Query ?? p.Pattern ?? ""}` };
    case "find_by_name": return { name: "Glob", input: { pattern: p.Pattern ?? p.Query, path: p.SearchDirectory ?? p.SearchPath }, title: `Find ${p.Pattern ?? ""}` };
    case "list_dir": return { name: "LS", input: { path: p.DirectoryPath ?? file }, title: `List ${p.DirectoryPath ?? file ?? ""}` };
    default: {
      const first = Object.values(p).find((v) => typeof v === "string");
      return { name: tool?.name ?? "tool", input: p, title: `${tool?.name ?? "tool"}${first ? ` ${String(first).slice(0, 80)}` : ""}` };
    }
  }
}

const sessions = new Map<string, Session>();

function startProcess(s: Session) {
  const target = resolveSelection(s.model, s.effort);
  const args = ["--input-format", "stream-json", "--output-format", "stream-json", "--model", target.concreteModel];
  if (target.effort) args.push("--effort", target.effort);
  if (s.mode === "bypassPermissions") args.push("--dangerously-skip-permissions");
  if (s.mode === "plan") args.push("--mode", "plan");
  if (s.conversationId) args.push("--conversation", s.conversationId);
  // Plan mode still needs the independent scope guard; only explicit Bypass omits it.
  const gated = s.mode !== "bypassPermissions";
  if (gated) { writeHooks(); s.gate ??= approvalSocket(s); args.push("--add-dir", s.cwd, "--add-dir", HOOKS_DIR); }
  args.push("--print=");
  const env = gated ? { ...process.env, ELPIS_AGY_GATE: (s.gate as { path: string }).path, ELPIS_AGY_CWD: s.cwd, ELPIS_AGY_HOOKS: HOOKS_DIR } : process.env;
  const proc = trackWorker(spawn(AGY, args, { cwd: s.cwd, env, detached: true, stdio: ["pipe", "pipe", "pipe"] }));
  s.proc = proc;
  s.procSpec = {
    rawModel: s.model,
    rawEffort: s.effort,
    concreteModel: target.concreteModel,
    effort: target.effort,
    mode: s.mode,
  };
  let buf = "";
  proc.stdout.on("data", (d) => {
    if (s.proc !== proc) return;
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      let m; try { m = JSON.parse(line); } catch { continue; }
      onEvent(s, m).catch((e) => process.stderr.write(`agy event: ${e.message}\n`));
    }
  });
  proc.stderr.on("data", (d) => process.stderr.write(`agy: ${String(d).trim().slice(0, 300)}\n`));
  proc.on("exit", (code) => {
    // A model change can start a replacement before the previous process exits.
    if (s.proc !== proc) return;
    s.proc = null;
    s.initWaiters.splice(0).forEach((r) => r(null));
    const turn = s.turn;
    if (turn) { s.turn = null; turn.cancelled ? turn.resolve({ stopReason: "cancelled" }) : turn.reject({ code: -32603, message: `Antigravity stopped (exit ${code})` }); }
  });
  return new Promise<string | null | undefined>((resolve) => { s.initWaiters.push(resolve); setTimeout(() => resolve(null), 60_000).unref(); });
}

async function onEvent(s: Session, m: AgyEvent) {
  if (m.event === "init") {
    s.conversationId ??= m.conversation_id ?? m.init?.conversation_id;
    s.initWaiters.splice(0).forEach((r) => r(s.conversationId));
    return;
  }
  const turn = s.turn;
  if (!turn) return;
  if (m.event === "step_update") {
    const u = m.step_update ?? {};
    const context = m.agent_state?.context_window_usage;
    if (context && Number.isFinite(context.estimated_tokens_used) && Number.isFinite(context.max_context_tokens)) {
      notify(s.id, { sessionUpdate: "usage_update", used: context.estimated_tokens_used, size: context.max_context_tokens,
        _meta: { "elpis/contextWindow": { actual: true } } });
    }
    if (u.thinking_delta) notify(s.id, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: u.thinking_delta } });
    if (u.step_type === "agent_response") {
      if (u.text_delta) notify(s.id, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: u.text_delta } });
    } else if (u.step_type === "tool") {
      const id = `agy-${s.conversationId}-${u.step_index}`;
      const d = describe(u.tool_info ?? { name: u.tool_name });
      const meta = (extra?: object) => ({ claudeCode: { toolName: d.name, ...extra } });
      if (u.state !== "DONE") {
        if (turn.tools.has(id)) return;
        turn.tools.set(id, { before: d.file ? await readOr(d.file) : null });
        notify(s.id, { sessionUpdate: "tool_call", toolCallId: id, title: d.title, kind: d.name === "Bash" ? "execute" : d.name === "Read" ? "read" : "other", status: "pending", rawInput: d.input, _meta: meta() });
        return;
      }
      const before = turn.tools.get(id)?.before ?? null;
      turn.tools.set(id, { done: true });
      const output = u.tool_info?.output ?? "";
      let response;
      if (d.name === "Bash") response = { stdout: String(output).replace(/\r\n/g, "\n").replace(/\n$/, ""), stderr: "" };
      else if (d.file && (d.name === "Edit" || d.name === "Write")) {
        const after = (await readOr(d.file)) ?? "";
        response = before == null ? { type: "create", filePath: d.file, content: after } : { filePath: d.file, structuredPatch: patch(before, after) };
      }
      const failed = (u.state as string | undefined) === "ERROR" || u.error;
      notify(s.id, { sessionUpdate: "tool_call_update", toolCallId: id, title: d.title, rawInput: d.input, status: failed ? "failed" : "completed", content: output && d.name !== "Bash" ? [{ type: "content", content: { type: "text", text: String(output) } }] : [], _meta: meta(response ? { toolResponse: response } : {}) });
    }
  } else if (m.event === "result") {
    const r = m.result ?? {};
    const u = r.usage ?? {};
    turn.usage.input += u.input_tokens ?? 0; turn.usage.output += u.output_tokens ?? 0; turn.usage.cached += u.cache_read_tokens ?? 0;
    // agy's stream input runs one turn per user message, not a tool-boundary steer.
    // Dequeue follow-ups only when handed to agy; unsent ones survive failure.
    const next = s.pendingSteers[0];
    if (next && r.status === "SUCCESS" && s.proc) { s.proc.stdin.write(JSON.stringify({ event: "user", message: { content: next } }) + "\n"); s.pendingSteers.shift(); return; }
    s.turn = null;
    if (r.status !== "SUCCESS") return turn.cancelled ? turn.resolve({ stopReason: "cancelled" }) : turn.reject({ code: -32603, message: r.error || `Antigravity turn ${r.status ?? "failed"}` });
    turn.resolve({ stopReason: "end_turn", usage: { inputTokens: turn.usage.input - turn.usage.cached, outputTokens: turn.usage.output, cachedReadTokens: turn.usage.cached, cachedWriteTokens: 0, totalTokens: turn.usage.input + turn.usage.output } });
  }
}

async function promptText(s: Session, prompt: PromptContent[] | undefined) {
  const parts: (string | undefined)[] = [];
  for (const c of prompt ?? []) {
    if (c.type === "text") parts.push(c.text);
    else if (c.type === "image" && c.data) {
      s.imageDir ??= await mkdtemp(join(tmpdir(), "agy-images-"));
      const path = join(s.imageDir, `${randomUUID()}.${(c.mimeType ?? "image/png").split("/")[1] ?? "png"}`);
      await writeFile(path, Buffer.from(c.data, "base64"));
      parts.push(`[The user attached an image: ${path} — open it with your file viewer to see it.]`);
    } else if (c.type === "image" && c.uri) parts.push(`[The user attached an image: ${c.uri}]`);
  }
  let text = parts.join("\n");
  if (s.instructions !== null && !s.instructionsSent) {
    // agy accepts instructions in its conversation, not a replaceable system prompt. Keep the
    // native history, but explicitly supersede its earlier instruction blocks on every change.
    text = `<elpis_instructions>\nThese are the current instructions admitted by Elpis. This block completely replaces every earlier elpis_instructions block; those earlier blocks are historical and no longer apply.\n\n${s.instructions || "No Elpis instruction sources are currently admitted."}\n</elpis_instructions>\n\n${text}`;
    s.instructionsSent = true;
  }
  // The extra hooks workspace is visible to the model, including on resumed conversations.
  // Restate the actual chat directory on every prompt instead of letting that workspace win.
  return `<elpis_session>\nProject directory: ${JSON.stringify(s.cwd)}\nResolve relative task paths in this project. The additional workspace ${JSON.stringify(HOOKS_DIR)} is only Elpis permission infrastructure, not the task project.\n</elpis_session>\n\n${text}`;
}

async function handle(msg: ClientMessage) {
  const p = msg.params ?? {};
  const s = p.sessionId ? sessions.get(p.sessionId) : null;
  switch (msg.method) {
    case "initialize":
      return { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true } }, authMethods: [] };
    case "session/new":
    case "session/load": {
      const id = (msg.method === "session/load" ? p.sessionId : randomUUID()) as string;
      const elpisMeta = p._meta?.elpis;
      const sess: Session = sessions.get(id) ?? {
        id,
        cwd: p.cwd ?? process.cwd(),
        model: DEFAULT_MODEL,
        effort: null,
        mode: "default",
        conversationId: msg.method === "session/load" ? id : null,
        proc: null,
        turn: null,
        pendingSteers: [],
        initWaiters: [],
        instructions: null,
        instructionsSent: msg.method === "session/load",
      };
      sess.cwd = p.cwd ?? sess.cwd;
      if (elpisMeta?.initialModel) sess.model = elpisMeta.initialModel;
      if (elpisMeta?.initialMode) sess.mode = elpisMeta.initialMode;
      if (elpisMeta?.initialEffort !== undefined) sess.effort = elpisMeta.initialEffort ?? null;
      const instructions = p._meta?.systemPrompt?.append;
      if (typeof instructions === "string" && instructions !== sess.instructions) {
        sess.instructions = instructions;
        sess.instructionsSent = false;
      }
      sessions.set(id, sess);
      const modes = {
        currentModeId: sess.mode,
        availableModes: [
          { id: "default", name: "Default" },
          { id: "plan", name: "Plan" },
          { id: "bypassPermissions", name: "Bypass permissions" },
        ],
      };
      if (msg.method === "session/new") {
        if (elpisMeta?.catalogOnly) {
          await models(true);
          return { sessionId: id, configOptions: await configOptions(sess), modes };
        }
        // Hydrate from AGY_CATALOG_FILE if fresh so startProcess() sees family variants immediately,
        // otherwise run `agy models` alongside `startProcess()` so cold startup pays one wait, not two.
        hydrateFromDiskCatalog();
        const [conv] = await Promise.all([startProcess(sess), models()]);
        if (!conv) throw { code: -32603, message: "Antigravity did not start (is `agy` installed and signed in?)" };
        sessions.delete(id); sess.id = conv; sessions.set(conv, sess);
        return {
          sessionId: conv,
          configOptions: await configOptions(sess),
          modes,
          _meta: {
            elpisApplied: {
              model: elpisMeta?.initialModel ?? null,
              mode: sess.mode,
              effort: sess.effort,
            },
          },
        };
      }
      return { configOptions: await configOptions(sess) };
    }
    case "session/set_config_option":
      if (!s) throw { code: -32602, message: "unknown session" };
      if (p.configId === "model") {
        const resolved = await resolveModelInput(p.value as string, s.effort);
        s.model = resolved.model;
        s.effort = resolved.effort;
      } else if (p.configId === "effort") {
        const val = typeof p.value === "string" ? p.value.trim() : "";
        s.effort = val || null;
      } else {
        throw { code: -32602, message: `Antigravity has no ${p.configId} option` };
      }
      return { configOptions: await configOptions(s) };
    case "session/set_mode":
      if (!s) throw { code: -32602, message: "unknown session" };
      s.mode = p.modeId as string;
      return {};
    case "session/prompt": {
      if (!s) throw { code: -32602, message: "unknown session" };
      if (s.turn) throw { code: -32603, message: "a turn is already running" };
      hydrateFromDiskCatalog();
      if (s.proc && !matchesProcSpec(s)) {
        const old = s.proc;
        s.proc = null;
        if (old.pid) void endGroup(old.pid);
        else old.kill("SIGTERM");
      }
      if (!s.proc) await startProcess(s);
      if (!s.proc) throw { code: -32603, message: "Antigravity did not start" };
      const text = await promptText(s, p.prompt);
      return new Promise<PromptResult>((resolve, reject) => {
        const hasPendingSteers = s.pendingSteers.length > 0;
        if (hasPendingSteers) s.pendingSteers.push(text);
        s.turn = { resolve, reject, tools: new Map(), usage: { input: 0, output: 0, cached: 0 }, cancelled: false };
        if (!s.proc) throw new TypeError("Cannot read properties of null (reading 'stdin')");
        s.proc.stdin.write(JSON.stringify({ event: "user", message: { content: hasPendingSteers ? s.pendingSteers[0] : text } }) + "\n");
        if (hasPendingSteers) s.pendingSteers.shift();
      });
    }
    case "session/cancel":
      // These messages are already in the stopped transcript; do not send them as the next turn.
      if (s?.turn) { s.turn.cancelled = true; s.pendingSteers.length = 0; s.proc?.kill("SIGTERM"); }
      return undefined;
    case "_session/steering": {
      if (!s?.turn) return { outcome: "promptRequired", reason: "noRunningTurn" };
      const turn = s.turn;
      const text = await promptText(s, p.prompt);
      if (s.turn !== turn) return { outcome: "promptRequired", reason: "noRunningTurn" };
      s.pendingSteers.push(text);
      return { outcome: "queued", _meta: { delivery: "nextTurn" } };
    }
    case "session/delete":
      if (s) {
        const proc = s.proc;
        s.proc = null;
        s.gate?.close();
        sessions.delete(p.sessionId as string);
        if (proc?.pid) await endGroup(proc.pid);
        else proc?.kill("SIGTERM");
      }
      return {};
    default:
      throw { code: -32601, message: `Antigravity adapter does not support ${msg.method}` };
  }
}

let inBuf = "";
process.stdin.on("data", (d) => {
  inBuf += d;
  let i;
  while ((i = inBuf.indexOf("\n")) >= 0) {
    const line = inBuf.slice(0, i).trim(); inBuf = inBuf.slice(i + 1);
    if (!line) continue;
    let msg: ClientMessage; try { msg = JSON.parse(line) as ClientMessage; } catch { continue; }
    if (msg.method === undefined && msg.id !== undefined) {
      const waiting = pendingRequests.get(msg.id);
      pendingRequests.delete(msg.id);
      if (waiting) msg.error ? waiting.reject(msg.error) : waiting.resolve(msg.result);
      continue;
    }
    handle(msg).then(
      (result) => { if (msg.id !== undefined) send({ id: msg.id, result: result ?? null }); },
      (e) => { if (msg.id !== undefined) send({ id: msg.id, error: { code: e?.code ?? -32603, message: e?.message ?? String(e) } }); },
    );
  }
});
let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  for (const s of sessions.values()) {
    if (s.proc?.pid) void endGroup(s.proc.pid);
    else s.proc?.kill("SIGTERM");
    s.proc = null;
    s.gate?.close();
  }
  sessions.clear();
  await endWorkers();
  process.exit(0);
}
process.stdin.on("end", shutdown);
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
