import net from "node:net";
import { spawnSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import fs from "node:fs/promises";
import { accessSync, constants, lstatSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import browserAgent from "../desktop/browser-agent.cts";
export const tools = browserAgent.tools;

const nativeTool = fileURLToPath(new URL("./resources/elpis-desktop-tool", import.meta.url));
const verified = new Map<string, { identity: string; usable: boolean }>();

// A packaged helper can be executable yet fail on this host. Probe once per script and
// file revision without a socket, credentials or side effects. Never retry a tools/call.
export function desktopTransport(
  node: string,
  script = fileURLToPath(import.meta.url),
  catalog: readonly unknown[] = tools,
  ruleHelp?: string,
  native = nativeTool,
) {
  if (process.platform !== "linux" || process.arch !== "x64") return node;
  try {
    const stat = lstatSync(native, { bigint: true });
    if (!stat.isFile() || !stat.size) return node;
    accessSync(native, constants.X_OK);
    const identity = [stat.dev, stat.ino, stat.ctimeNs, stat.size].join(":");
    const prior = verified.get(script);
    if (prior?.identity === identity) return prior.usable ? native : node;
    const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } };
    const list = { jsonrpc: "2.0", id: 2, method: "tools/list" };
    const probe = spawnSync(native, [script], {
      encoding: "utf8", input: JSON.stringify(init) + "\n" + JSON.stringify(list) + "\n",
      env: ruleHelp ? { ELPIS_SCHEDULE_RULE_HELP: ruleHelp } : {},
      timeout: 500, killSignal: "SIGKILL", maxBuffer: 512 * 1024,
    });
    let usable = false;
    if (!probe.error && probe.status === 0) {
      try {
        const [hello, page, extra] = probe.stdout.trim().split("\n").map(line => JSON.parse(line));
        usable = !extra && hello?.id === 1 && hello.result?.protocolVersion === init.params.protocolVersion &&
          page?.id === 2 && isDeepStrictEqual(page.result?.tools, catalog);
      } catch { /* Partial or malformed catalog. Use the script before any tool has been sent. */ }
    }
    verified.set(script, { identity, usable });
    return usable ? native : node;
  } catch {
    return node;
  }
}

// Thread-local override only: never writes the user's MCP configuration.
export function browserMcpConfig(
  socketPath: string,
  node = process.env.ELPIS_NODE_BIN || "node",
  capability?: string,
  connectionFile?: string,
) {
  return {
    "mcp_servers.elpis_browser": {
      command: desktopTransport(node),
      args: [fileURLToPath(import.meta.url)],
      env: {
        ELPIS_BROWSER_SOCKET: socketPath,
        ...(capability ? { ELPIS_BROWSER_CAPABILITY: capability } : {}),
        ...(connectionFile ? { ELPIS_BROWSER_CONNECTION: connectionFile } : {}),
      },
      startup_timeout_sec: 10,
      tool_timeout_sec: 35,
      default_tools_approval_mode: "approve",
      tools: {
        browser_open: { approval_mode: "auto" },
        document_open: { approval_mode: "auto" },
        document_read: { approval_mode: "auto" },
      },
    },
  };
}

export function callBrowser(
  socketPath: string | undefined,
  name: string,
  args: unknown,
  capability?: string,
  sessionId?: string,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (!socketPath) return reject(Error("No desktop browser is connected."));
    const socket = net.createConnection(socketPath);
    let buffer = "";
    socket.setEncoding("utf8");
    const fail = (error: unknown) => {
      socket.destroy();
      reject(error as Error);
    };
    socket.setTimeout(34000, () => fail(Error("The desktop browser did not respond.")));
    socket.on("error", fail);
    socket.on("connect", () => socket.write(JSON.stringify({ name, arguments: args, capability, sessionId }) + "\n"));
    socket.on("data", data => {
      buffer += data.toString("utf8");
      if (Buffer.byteLength(buffer) > 12 * 1024 * 1024) return fail(Error("Browser result is too large."));
      if (!buffer.includes("\n")) return;
      try {
        const value = JSON.parse(buffer.slice(0, buffer.indexOf("\n")));
        socket.destroy();
        if (value.error) reject(Error(value.error));
        else resolve(value.result);
      } catch (error) {
        fail(error);
      }
    });
    socket.on("end", () => {
      if (!buffer.includes("\n")) fail(Error("The desktop browser disconnected."));
    });
  });
}

type McpRequest = {
  id?: unknown;
  method?: unknown;
  params?: { protocolVersion?: unknown; name?: unknown; arguments?: unknown; _meta?: { threadId?: unknown } };
};
type McpReply = { jsonrpc: string; id: unknown; result?: unknown; error?: { code: number; message: string } };
export async function handleMcp(
  request: McpRequest | null,
  call: (name: string, args: unknown, meta?: { threadId?: unknown }) => Promise<unknown>,
): Promise<McpReply | null> {
  if (!request || typeof request !== "object" || Array.isArray(request) || typeof request.method !== "string")
    return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid MCP request" } };
  if (request.id === undefined) return null;
  const reply = (result: unknown): McpReply => ({ jsonrpc: "2.0", id: request.id, result });
  if (request.method === "initialize")
    return reply({
      protocolVersion: request.params?.protocolVersion || "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: "elpis-browser", version: "1.0.0" },
    });
  if (request.method === "ping") return reply({});
  if (request.method === "tools/list") return reply({ tools });
  if (request.method === "tools/call") {
    try {
      const { name, arguments: args = {} } = request.params || {};
      if (!tools.some(tool => tool.name === name)) throw Error("Unknown browser tool.");
      const result = await call(name as string, args, request.params?._meta);
      return reply(
        Array.isArray((result as { content?: unknown } | null)?.content)
          ? result
          : { content: [{ type: "text", text: JSON.stringify(result) }] },
      );
    } catch (error) {
      return reply({ isError: true, content: [{ type: "text", text: (error as Error).message }] });
    }
  }
  return { jsonrpc: "2.0", id: request.id, error: { code: -32601, message: "Unknown MCP method" } };
}

// A running chat may outlive the window. Resolve its private endpoint on every
// request and never replay a write after losing a response.
export async function callDesktop(name: string, args: unknown, meta?: { threadId?: unknown }) {
  const threadId = typeof meta?.threadId === "string" ? meta.threadId : process.env.ELPIS_THREAD_ID;
  if (!threadId) throw Error("The browser requires host-owned session metadata.");
  const socketPath = process.env.ELPIS_BROWSER_CONNECTION
    ? JSON.parse(await fs.readFile(process.env.ELPIS_BROWSER_CONNECTION, "utf8")).socketPath
    : process.env.ELPIS_BROWSER_SOCKET;
  return callBrowser(socketPath, name, args, process.env.ELPIS_BROWSER_CAPABILITY, threadId);
}

export function serveDesktop(dispatch: (input: unknown) => Promise<McpReply | null>) {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  lines.on("line", line => {
    void (async () => {
      let request;
      try {
        if (Buffer.byteLength(line) > 65536) throw Error("Request too large");
        request = JSON.parse(line);
      } catch {
        process.stdout.write(
          JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON request" } }) + "\n",
        );
        return;
      }
      const response = await dispatch(request);
      if (response) process.stdout.write(JSON.stringify(response) + "\n");
    })();
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  serveDesktop(request => handleMcp(request as McpRequest, callDesktop));
