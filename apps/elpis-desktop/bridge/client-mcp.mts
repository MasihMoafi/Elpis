import { BridgeError, object, text } from "./validate.mts";
import { privateConfigFile } from "./provider-settings.mts";
import { readClaudeMcp } from "./claude-mcp-import.mts";

import { internal_rpc, internal_writeConfig } from "./client-rpc.mts";
import type { DesktopClient } from "./client.mts";
import type { ClientState } from "./client-state.mts";

const MCP_NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** The engine owns OAuth discovery, callback validation and credential storage. */
export async function impl_startMcpOauth(this: DesktopClient, state: ClientState, raw: unknown) {
  const input = object(raw, ["name"]) as { name?: unknown };
  if (typeof input.name !== "string" || !MCP_NAME.test(input.name)) throw new BridgeError("Choose a hosted server.");
  const name = input.name;
  const current = await this.mcp();
  if (!current.servers.some(server => server.name === name && server.transport === "http"))
    throw new BridgeError("Choose a configured hosted server.");
  const attempt = { started: Date.now(), state: "starting" as const, early: [] as { loginId: string; success: boolean }[] };
  state.mcpOauth.set(name, attempt);
  try {
    let result;
    try { result = await internal_rpc(this, state, "mcpServer/oauth/login", { name }); }
    catch { throw new BridgeError("Could not start connector sign-in. Check that the server supports MCP OAuth and try again.", 502); }
    let url: URL;
    try {
      url = new URL(result.authorizationUrl);
      if (!(["http:", "https:"].includes(url.protocol)) || url.username || url.password || result.authorizationUrl.length > 16384)
        throw Error();
    } catch { throw new BridgeError("The server returned an invalid authorization address.", 502); }
    if (!result.loginId || result.loginId.length > 200) throw new BridgeError("The server returned an invalid sign-in ID.", 502);
    if (state.mcpOauth.get(name) !== attempt) throw new BridgeError("A newer sign-in was started.", 409);
    if (state.closed) throw new BridgeError("Elpis disconnected during sign-in. Try again.", 503);
    const completed = attempt.early.find(item => item.loginId === result.loginId);
    state.mcpOauth.set(name, { ...attempt, loginId: result.loginId, url: url.href,
      state: completed ? completed.success ? "completed" : "failed" : "pending", early: [] });
    return { loginId: result.loginId };
  } catch (error) {
    if (state.mcpOauth.get(name) === attempt) state.mcpOauth.delete(name);
    throw error;
  }
}

function oauthAttempt(state: ClientState, raw: unknown) {
  const input = object(raw, ["name", "loginId"]) as { name?: unknown; loginId?: unknown };
  if (typeof input.name !== "string" || !MCP_NAME.test(input.name) || typeof input.loginId !== "string")
    throw new BridgeError("Invalid sign-in request.");
  const attempt = state.mcpOauth.get(input.name);
  if (!attempt || attempt.loginId !== input.loginId || Date.now() - attempt.started > 600000)
    throw new BridgeError("This sign-in has expired. Start again.", 409);
  return attempt;
}

export function impl_mcpOauthStatus(state: ClientState, raw: unknown) {
  const attempt = oauthAttempt(state, raw);
  return { state: state.closed && attempt.state === "pending" ? "failed" : attempt.state };
}

/** Only the desktop main process consumes this one-time URL to open the system browser. */
export function impl_mcpOauthUrl(state: ClientState, raw: unknown) {
  const attempt = oauthAttempt(state, raw);
  if (!attempt.url) throw new BridgeError("This sign-in address has already been opened.", 409);
  const url = attempt.url;
  delete attempt.url;
  return { url };
}

/** Preview exposes no commands, URLs, environment or header values. */
export async function impl_previewClaudeMcp(this: DesktopClient, clientState: ClientState) {
  const current = await this.mcp();
  const source = await readClaudeMcp(
    clientState.appHome,
    current.servers.map(server => server.name),
  );
  return { servers: source.preview, revision: source.revision, version: current.version };
}

export async function impl_importClaudeMcp(this: DesktopClient, clientState: ClientState, raw: unknown) {
  const input = object(raw, ["version", "revision", "names"]) as Record<string, unknown>;
  text(input.version, "MCP settings version", 200);
  text(input.revision, "Claude settings revision", 200);
  if (
    !Array.isArray(input.names) ||
    !input.names.length ||
    input.names.length > 100 ||
    new Set(input.names).size !== input.names.length ||
    input.names.some(name => typeof name !== "string" || !MCP_NAME.test(name))
  )
    throw new BridgeError("Choose one or more available servers.");
  const current = await this.mcp();
  if (!current.write.available || current.version !== input.version)
    throw new BridgeError("Settings changed. Preview the import again.", 409);
  const source = await readClaudeMcp(
    clientState.appHome,
    current.servers.map(server => server.name),
  );
  if (source.revision !== input.revision || input.names.some(name => !Object.hasOwn(source.definitions, name)))
    throw new BridgeError("Claude Code or Elpis settings changed. Preview the import again.", 409);
  privateConfigFile(current.configPath);
  const edits = input.names.map(name => ({
    keyPath: `mcp_servers.${name}`,
    value: source.definitions[name],
    mergeStrategy: "replace",
  }));
  try {
    await internal_rpc(this, clientState, "config/batchWrite", {
      edits,
      expectedVersion: input.version,
      reloadUserConfig: false,
    });
  } catch (error) {
    const failure = error as { status?: number };
    if (failure.status === 409) throw new BridgeError("Settings changed. Preview the import again.", 409);
    throw new BridgeError("MCP servers could not be imported.", failure.status ?? 502);
  }
  return { imported: input.names.length };
}

/** Adds, removes, enables or configures one MCP server through the native versioned config writer. */
export async function impl_saveMcp(this: DesktopClient, clientState: ClientState, raw: unknown) {
  const input = object(raw, [
    "version",
    "action",
    "name",
    "command",
    "args",
    "transport",
    "url",
    "bearerTokenEnvVar",
    "enabled",
    "backend",
    "model",
    "env",
    "everyChat",
  ]) as Record<string, unknown>;
  text(input.version, "MCP settings version", 200);
  if (typeof input.name !== "string" || !MCP_NAME.test(input.name))
    throw new BridgeError("Use letters, numbers, - or _ for the server name");
  const current = await this.mcp();
  if (!current.write.available || current.version !== input.version)
    throw new BridgeError("Settings changed in another client. Reload settings before saving again.", 409);
  const exists = current.servers.some(server => server.name === input.name);
  const key = `mcp_servers.${input.name}`;
  let edits;
  if (input.action === "add") {
    if (exists) throw new BridgeError("A server with this name already exists", 409);
    if (input.transport !== undefined && input.transport !== "stdio" && input.transport !== "http")
      throw new BridgeError("Choose a supported transport");
    let value;
    if (input.transport === "http") {
      if (input.command !== undefined || input.args !== undefined) throw new BridgeError("Invalid HTTP server fields");
      const url = text(input.url, "server URL", 4096).trim();
      try {
        const parsed = new URL(url);
        if (!(["http:", "https:"].includes(parsed.protocol)) || parsed.username || parsed.password || /[\0\r\n]/.test(url))
          throw Error();
      } catch {
        throw new BridgeError("Enter a valid HTTP or HTTPS server URL without embedded credentials");
      }
      const token = input.bearerTokenEnvVar;
      if (token !== undefined && (typeof token !== "string" || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(token)))
        throw new BridgeError("Enter a valid bearer token environment variable name");
      value = { url, ...(token === undefined ? {} : { bearer_token_env_var: token }) };
    } else {
      if (input.url !== undefined || input.bearerTokenEnvVar !== undefined) throw new BridgeError("Invalid local server fields");
      const command = text(input.command, "command", 4096).trim();
      const args = input.args === undefined ? [] : input.args;
      if (!Array.isArray(args) || args.length > 64) throw new BridgeError("Give at most 64 arguments");
      value = { command, args: args.map(arg => text(arg, "argument", 4096)) };
    }
    edits = [
      {
        keyPath: key,
        value,
        mergeStrategy: "replace",
      },
    ];
  } else if (!exists) throw new BridgeError("Unknown MCP server", 409);
  else if (input.action === "remove") edits = [{ keyPath: key, value: null, mergeStrategy: "replace" }];
  else if (input.action === "enable") {
    if (typeof input.enabled !== "boolean") throw new BridgeError("Choose enabled or disabled");
    edits = [{ keyPath: `${key}.enabled`, value: input.enabled, mergeStrategy: "replace" }];
  } else if (input.action === "credentials") {
    if (
      !input.env ||
      typeof input.env !== "object" ||
      Array.isArray(input.env) ||
      !Object.keys(input.env).length ||
      Object.keys(input.env).length > 16
    )
      throw new BridgeError("Invalid credential fields");
    edits = [];
    for (const [name, value] of Object.entries(input.env)) {
      if (
        !/^[A-Z][A-Z0-9_]{0,127}$/.test(name) ||
        !/(KEY|TOKEN|SECRET|PASSWORD|AUTH|CREDENTIAL)/i.test(name) ||
        (value !== null && (typeof value !== "string" || value.length > 8192 || /[\r\n\0]/.test(value)))
      )
        throw new BridgeError("Invalid credential");
      if (typeof value === "string" && (!value.trim() || /^[*•●]+$/.test(value.trim()))) continue;
      edits.push({ keyPath: `${key}.env.${name}`, value, mergeStrategy: "replace" });
    }
  } else if (input.action === "whispertype" && input.name === "whispertype") {
    // null is Automatic: no explicit backend, so the bridge picks the ChatGPT sign-in or Local (see bridge/transcription.mts).
    if (input.backend !== null && !["openrouter", "codex", "local"].includes(input.backend as string))
      throw new BridgeError("Choose OpenRouter, Codex sign-in or local transcription");
    edits = [{ keyPath: `${key}.env.WHISPERTYPE_BACKEND`, value: input.backend, mergeStrategy: "replace" }];
    if (input.model !== undefined) {
      if (input.model !== null && !/^[a-z0-9._-]+\/[a-z0-9._:-]+$/i.test(input.model as string))
        throw new BridgeError("Choose an OpenRouter model.");
      edits.push({ keyPath: `${key}.env.WHISPERTYPE_CLOUD_MODEL`, value: input.model, mergeStrategy: "replace" });
    }
    if (input.everyChat !== undefined) {
      if (typeof input.everyChat !== "boolean")
        throw new BridgeError("Choose whether dictation applies to every chat.");
      edits.push({
        keyPath: `${key}.env.WHISPERTYPE_EVERY_CHAT`,
        value: input.everyChat ? "1" : null,
        mergeStrategy: "replace",
      });
      // Distinguish an explicit new choice from older WhisperType settings that use their own API key.
      edits.push({
        keyPath: `${key}.env.ELPIS_DICTATION_EXPLICIT`,
        value: input.everyChat ? "1" : null,
        mergeStrategy: "replace",
      });
    }
  } else throw new BridgeError("Unsupported MCP change");
  if (!edits.length) return current;
  if (input.action === "credentials") {
    privateConfigFile(current.configPath);
  }
  await internal_writeConfig(this, clientState, edits, input.version, "MCP settings could not be saved. Refresh settings before retrying.");
  let reloadRequested = true;
  await internal_rpc(this, clientState, "config/mcpServer/reload", undefined).catch(() => {
    reloadRequested = false;
  });
  return { ...(await this.mcp()), reloadRequested };
}
