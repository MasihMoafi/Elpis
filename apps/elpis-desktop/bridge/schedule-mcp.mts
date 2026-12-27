// A chat can turn a prompt such as "every weekday at 9, check the CI" into an Automations task.
// Like bridge/browser-mcp.mts, this stdio MCP server attaches to each chat. Its key grants access
// only to /api/automations (bridge/server.mts automationAccess).
import path from "node:path";
import { callDesktop, desktopTransport, serveDesktop } from "./browser-mcp.mts";
import { fileURLToPath } from "node:url";

type Task = {
  id: string;
  title: string;
  prompt: string;
  description: string;
  status: string;
  nextRunAt?: string | number | null;
  target: string;
  model?: string | null;
  provider?: string | null;
  effort?: string | null;
};
type Request = (path: string, body?: Record<string, unknown>, sourceThreadId?: string) => Promise<Task & { data: Task[] }>;
type Message = {
  id?: unknown;
  method: string;
  params?: { protocolVersion?: string; name?: unknown; arguments?: unknown; _meta?: { threadId?: unknown } };
};

// The rule help is DeepSeek Harness's (packages/schedule/tool-schedule/src/index.ts RRULE_HELP), for the subset Elpis reads.
const RULE = {
  type: "string",
  description:
    "When it runs: one DTSTART line, a newline, and one RRULE line (RFC 5545). DTSTART carries TZID with an IANA time zone " +
    `(this computer's is ${Intl.DateTimeFormat().resolvedOptions().timeZone}) or ends in Z for UTC. A TZID rule keeps local clock time across ` +
    "daylight-saving changes; skipped local times are skipped, and repeated ones occur once, at the earlier instant. A one-time run is " +
    "RRULE:FREQ=DAILY;COUNT=1. FREQ is MINUTELY, HOURLY, DAILY, WEEKLY, MONTHLY or YEARLY. MINUTELY and HOURLY take no BY parts, so pick clock " +
    'times with DAILY or WEEKLY plus BYHOUR and BYMINUTE. Example: "DTSTART;TZID=Asia/Tehran:20261109T090000\\nRRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR".',
};
// The chat's model (E26, 12 Nov): the same fields the Scheduled page saves (bridge/schedule.mts).
const ROUTE = {
  model: {
    type: "string",
    description:
      "The model its chats start on, an id from Elpis's current model list, only when the user names one. Omit for the app's default " +
      "at run time; an empty string clears it. A run never falls back to another model: if this one cannot run, the run fails and says why.",
  },
  provider: {
    type: "string",
    description:
      'The connection that serves the model, e.g. "openai" for ChatGPT models or a configured API provider; omit for the default ' +
      "connection and for subscription models (claude/..., agy/...). For OpenAI API credits, give the full " +
      "openai-credits/... model ID and omit provider, or pair a bare ID with provider openai-credits.",
  },
  effort: { type: "string", description: "Reasoning effort the model offers (e.g. low, medium, high, xhigh); omit for its default." },
};
const TARGETS = ["this_chat", "one_chat", "new_chat", "matilda"];
export const tools = [
  {
    name: "automation_create",
    description:
      "Schedule a prompt that Elpis sends later or repeatedly. Only when the user explicitly asks for a reminder, a recurring check or a scheduled task. " +
      'Use "matilda" for a quiet reminder on Matilda’s pin. Supply the reminder text and omit project and model fields. ' +
      'Use "this_chat" for a follow-up here, "one_chat" to reuse a new conversation and "new_chat" for independent reports.',
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["title", "prompt", "rule", "target"],
      properties: {
        title: { type: "string", description: "A short name, at most 120 characters." },
        prompt: { type: "string", description: "The message sent each time, written as the user would write it." },
        rule: RULE,
        target: { type: "string", enum: TARGETS },
        cwd: {
          type: "string",
          description: "Absolute project folder for new chats; omit for the current chat's folder or none.",
        },
        ...ROUTE,
      },
    },
  },
  {
    name: "automation_list",
    description: "List the scheduled automations with their id, rule, status, next run and model.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
  },
  {
    name: "automation_update",
    description:
      "Change, pause, resume or delete an automation, only at the user's explicit request. " +
      'action "update" takes any of title, prompt, rule, model (with its provider and effort); "pause", "resume" and "delete" take only id.',
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["id", "action"],
      properties: {
        id: { type: "string" },
        action: { type: "string", enum: ["update", "pause", "resume", "delete"] },
        title: { type: "string" },
        prompt: { type: "string" },
        rule: RULE,
        ...ROUTE,
      },
    },
  },
];

export function scheduleMcpConfig(connectionFile: string, capability: string, node = process.env.ELPIS_NODE_BIN || "node") {
  const command = desktopTransport(node, fileURLToPath(import.meta.url), tools, RULE.description);
  return {
    "mcp_servers.elpis_automations": {
      command,
      args: [fileURLToPath(import.meta.url)],
      env: {
        ELPIS_BROWSER_CONNECTION: connectionFile,
        ELPIS_BROWSER_CAPABILITY: capability,
        // Rule help includes the desktop's local time zone, which the build host cannot supply.
        ...(command === node ? {} : { ELPIS_SCHEDULE_RULE_HELP: RULE.description }),
      },
    },
  };
}

/** The task as the model reads it: what, when, and where it stands. */
const brief = (task: Task) => ({
  id: task.id,
  title: task.title,
  prompt: task.prompt,
  when: task.description,
  status: task.status,
  next: task.nextRunAt ? new Date(task.nextRunAt).toString() : null,
  runsIn: task.target === "telegram" || task.target === "matilda" ? "Matilda’s pin" : task.target === "reuse" ? "one chat" : "a new chat each run",
  model: task.target === "telegram" || task.target === "matilda" ? null : task.model ?? "the app's default at run time",
  provider: task.provider ?? null,
  effort: task.effort ?? null,
});

/** Runs one tool call against the app; `request(path, body?)` posts (or gets, without a body) and returns its JSON. */
export async function callTool(name: unknown, args: unknown, threadId: string | undefined, request: Request) {
  if (name === "automation_list") return { automations: (await request("/api/automations")).data.map(brief) };
  if (name === "automation_create") {
    const { target, ...rest } = (args ?? {}) as Record<string, unknown>;
    if (!TARGETS.includes(target as string)) throw Error("Choose a destination from " + TARGETS.join(", "));
    if (target === "this_chat" && typeof threadId !== "string")
      throw Error("This chat cannot be named; use one_chat instead.");
    const task = await request("/api/automations", {
      ...rest,
      ...(target === "this_chat" ? { threadId } : { target: target === "matilda" ? "matilda" : target === "new_chat" ? "new" : "reuse" }),
    }, target === "matilda" ? threadId : undefined);
    return {
      created: brief(task),
      note: "It is listed on the Automations page, where the user can run, pause, edit or delete it.",
    };
  }
  if (name === "automation_update") {
    const { id, action, ...fields } = (args ?? {}) as Record<string, unknown>;
    if (typeof id !== "string") throw Error("id is required");
    const body =
      action === "delete"
        ? { action: "delete" }
        : action === "pause"
          ? { action: "update", status: "paused" }
          : action === "resume"
            ? { action: "update", status: "active" }
            : action === "update"
              ? { action: "update", ...fields }
              : null;
    if (!body) throw Error("action must be update, pause, resume or delete");
    const result = await request(`/api/automations/${encodeURIComponent(id)}`, body);
    return action === "delete" ? { deleted: id } : { updated: brief(result) };
  }
  throw Error("Unknown automation tool.");
}

export async function handleMcp(
  input: unknown,
  call: (name: unknown, args: unknown, meta: { threadId?: unknown } | undefined) => Promise<unknown>,
) {
  const message = input as Message;
  if (!message || typeof message !== "object" || Array.isArray(message) || typeof message.method !== "string")
    return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid MCP request" } };
  if (message.id === undefined) return null;
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id: message.id, result });
  if (message.method === "initialize")
    return reply({
      protocolVersion: message.params?.protocolVersion || "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: "elpis-automations", version: "1.0.0" },
    });
  if (message.method === "ping") return reply({});
  if (message.method === "tools/list") return reply({ tools });
  if (message.method === "tools/call") {
    try {
      const { name, arguments: args = {} } = message.params || {};
      return reply({
        content: [{ type: "text", text: JSON.stringify(await call(name, args, message.params?._meta)) }],
      });
    } catch (error) {
      return reply({ isError: true, content: [{ type: "text", text: (error as Error).message }] });
    }
  }
  return { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Unknown MCP method" } };
}

// The current window owns the HTTP credential. Never send it to a long-lived chat.
export function scheduleHandler({ url, key }: { url: string; key: string }) {
  const request: Request = async (route, body, sourceThreadId) => {
    const response = await fetch(new URL(route, url), {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "x-elpis-automations": key,
        ...(sourceThreadId ? { "x-elpis-automation-source": sourceThreadId } : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const value = (await response.json().catch(() => null)) as
      (Task & { data: Task[]; error?: { message?: string } | string }) | null;
    if (!response.ok)
      throw Error(
        ((value?.error as { message?: string } | undefined)?.message ??
          value?.error ??
          `Automations answered ${response.status}`) as string,
      );
    return value as Task & { data: Task[] };
  };
  return (id: string, name: string, args: unknown) => callTool(name, args, id, request);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  serveDesktop(message =>
    handleMcp(message, (name, args, meta) => {
      if (typeof name !== "string" || !tools.some(tool => tool.name === name)) throw Error("Unknown automation tool.");
      return callDesktop(name, args, meta);
    }),
  );
}
