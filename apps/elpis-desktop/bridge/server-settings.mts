import { BridgeError, object } from "./validate.mts";
import { MAX_BRIDGE_MESSAGE_BYTES } from "./client-paths.mts";
import { sidebarSubscriptions } from "./antigravity-usage.mts";
import { appIdentity } from "./app-identity.mts";
import { body, json, pageQuery } from "./server-http.mts";
import { availableDefault } from "../lib/default-model.mts";

export async function handleSettingsRoutes(
  state: import("./server-http.mts").ServerState,
  request: import("node:http").IncomingMessage,
  response: import("node:http").ServerResponse,
  url: URL,
  method: string,
) {
  const { client, settingsFiles } = state;
  if (url.pathname === "/api/settings/default-model" && method === "POST") {
    object(await body(request), []);
    const [settings, models, providers] = await Promise.all([client.settings(), client.models(), client.providers()]);
    const main = settings.managed?.modelProvider ? null : availableDefault(settings.main, models.data, providers);
    json(response, 200, main ? await client.saveSettings({ version: settings.version, main }) : settings);
    return true;
  }
  if (url.pathname === "/api/mother-agent/clear" && method === "POST") {
    const input = object(await body(request), ["threadId"]) as { threadId?: unknown };
    if (typeof input.threadId !== "string") throw new BridgeError("Choose the Elpis chat");
    json(response, 200, await state.mother.clearChat(input.threadId));
    return true;
  }
  if (url.pathname === "/api/mother-agent/tidy" && method === "POST") {
    object(await body(request), []);
    json(response, 200, await state.mother.tidy());
    return true;
  }
  if (url.pathname === "/api/mother-agent") {
    json(response, 200, method === "GET" ? state.mother.snapshot() : await state.mother.save(await body(request)));
    return true;
  }
  if (url.pathname === "/api/models" && method === "GET") {
    json(response, 200, await client.models(pageQuery(url, false, true)));
    return true;
  }
  if (url.pathname === "/api/about" && method === "GET") {
    json(response, 200, await appIdentity());
    return true;
  }
  const settingsFile = url.pathname.match(/^\/api\/settings\/files\/(instructions|memory)$/);
  if (settingsFile) {
    json(
      response,
      200,
      method === "GET"
        ? await settingsFiles.read(settingsFile[1])
        : await settingsFiles.save(settingsFile[1], await body(request, MAX_BRIDGE_MESSAGE_BYTES)),
    );
    return true;
  }
  if (url.pathname === "/api/settings" && method === "GET") {
    json(response, 200, await client.settings());
    return true;
  }
  if (url.pathname === "/api/settings" && method === "POST") {
    json(response, 200, await client.saveSettings(await body(request)));
    return true;
  }
  if (url.pathname === "/api/pruner" && method === "POST") {
    json(response, 200, await client.savePruner(await body(request)));
    return true;
  }
  if (url.pathname === "/api/providers") {
    json(response, 200, method === "GET" ? sidebarSubscriptions(client, await client.providers()) : await client.signIn(await body(request)));
    return true;
  }
  if (url.pathname === "/api/providers/claude-accounts") {
    json(
      response,
      200,
      method === "GET" ? await client.claudeAccounts() : await client.claudeAccounts(await body(request)),
    );
    return true;
  }
  if (url.pathname === "/api/providers/settings") {
    json(
      response,
      200,
      method === "GET" ? await client.providerSettings() : await client.saveProvider(await body(request)),
    );
    return true;
  }
  if (url.pathname === "/api/providers/key" && method === "POST") {
    json(response, 200, await client.saveProviderKey(await body(request)));
    return true;
  }
  if (url.pathname === "/api/mcp/import") {
    json(
      response,
      200,
      method === "GET" ? await client.previewClaudeMcp() : await client.importClaudeMcp(await body(request)),
    );
    return true;
  }
  if (url.pathname === "/api/mcp/oauth/start" && method === "POST") {
    json(response, 200, await client.startMcpOauth(await body(request)));
    return true;
  }
  if (url.pathname === "/api/mcp/oauth/status" && method === "POST") {
    json(response, 200, await client.mcpOauthStatus(await body(request)));
    return true;
  }
  if (url.pathname === "/api/mcp/oauth/open" && method === "POST") {
    json(response, 200, await client.mcpOauthUrl(await body(request)));
    return true;
  }
  if (url.pathname === "/api/mcp") {
    json(response, 200, method === "GET" ? await client.mcp() : await client.saveMcp(await body(request)));
    return true;
  }
  if (url.pathname === "/api/customize" && method === "GET") {
    json(response, 200, await client.customize(url.searchParams.get("cwd") || undefined));
    return true;
  }
  if (url.pathname === "/api/customize/skills/mentions" && method === "GET") {
    json(response, 200, await client.skillMentions(url.searchParams.get("cwd") || undefined));
    return true;
  }
  if (url.pathname === "/api/customize/apps" && method === "GET") {
    const cursor = url.searchParams.get("cursor");
    const refresh = url.searchParams.get("refresh");
    if ([...url.searchParams.keys()].some(key => key !== "cursor" && key !== "refresh") || (refresh !== null && refresh !== "true"))
      throw new BridgeError("Invalid app catalog request");
    json(response, 200, await client.appDirectory({ ...(cursor !== null ? { cursor } : {}), ...(refresh ? { refresh: true } : {}) }));
    return true;
  }
  if (url.pathname === "/api/customize/apps/mentions" && method === "GET") {
    if ([...url.searchParams.keys()].some(key => key !== "threadId")) throw new BridgeError("Invalid app mentions request");
    json(response, 200, await client.appMentions(url.searchParams.get("threadId")));
    return true;
  }
  if (url.pathname === "/api/customize/skill" && method === "POST") {
    json(response, 200, await client.setSkill(await body(request)));
    return true;
  }
  if (url.pathname === "/api/customize/skill/delete" && method === "POST") {
    json(response, 200, await client.deleteSkill(await body(request)));
    return true;
  }
  if (url.pathname === "/api/customize/skill/undo" && method === "POST") {
    json(response, 200, await client.undoSkillDelete(await body(request)));
    return true;
  }
  if (url.pathname === "/api/customize/github" && method === "POST") {
    json(response, 200, await client.setGithubConnector(await body(request)));
    return true;
  }
  if (url.pathname === "/api/customize/plugins" && method === "GET") {
    json(
      response,
      200,
      await client.pluginCatalog(
        Object.fromEntries(
          ["cwd", "search", "cursor"]
            .filter(key => url.searchParams.has(key))
            .map(key => [key, url.searchParams.get(key)]),
        ),
      ),
    );
    return true;
  }
  if (url.pathname === "/api/customize/plugin" && method === "POST") {
    json(response, 200, await client.changePlugin(await body(request)));
    return true;
  }
  if (url.pathname === "/api/customize/marketplace" && method === "POST") {
    json(response, 200, await client.changeMarketplace(await body(request)));
    return true;
  }
  if (url.pathname === "/api/context/switches") {
    const switches = method === "GET"
      ? await client.contextSwitches()
      : await state.writeContext(request, input => client.saveContextSwitches(input));
    json(response, 200, switches);
    return true;
  }
  if (url.pathname === "/api/hooks") {
    json(response, 200, method === "GET" ? await client.hooks() : await client.saveHook(await body(request)));
    return true;
  }
  if (url.pathname === "/api/memories/count" && method === "GET") {
    if ([...url.searchParams.keys()].length) throw new BridgeError("Unsupported memory count parameters");
    json(response, 200, { count: await settingsFiles.countMemoryFiles() });
    return true;
  }
  if (url.pathname === "/api/memories/reset" && method === "POST") {
    json(response, 200, await client.resetMemories(await body(request)));
    return true;
  }
  return false;
}
