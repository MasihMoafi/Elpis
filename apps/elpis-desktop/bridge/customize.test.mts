// The Customize page's data (bridge/customize.mjs): skills and plugins as the engine reports them, shaped for the page.
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pluginCatalogSnapshot, pluginsSnapshot, skillsSnapshot } from "./customize.mts";
import { CustomizePage } from "./customize-page.mts";

test("skills: each once, named by their interface when they have one, by name, with scope, state and load errors", () => {
  const skill = (name: string, extra: object = {}) => ({
    name,
    description: `${name} long`,
    path: `/s/${name}/SKILL.md`,
    scope: "user",
    enabled: true,
    ...extra,
  });
  const snapshot = skillsSnapshot({
    data: [
      {
        cwd: "/p",
        skills: [
          skill("web-dev"),
          skill("pdf", {
            interface: { displayName: "PDF", shortDescription: "Read PDFs" },
            scope: "system",
            enabled: false,
            pluginId: "docs@x",
          }),
        ],
        errors: [{ path: "/s/bad/SKILL.md", message: "missing name" }],
      },
      { cwd: "/q", skills: [skill("web-dev"), { name: "broken" }], errors: [] },
    ],
  });
  assert.deepEqual(
    snapshot.data.map(item => [item.name, item.scope, item.enabled, item.description, item.plugin]),
    [
      ["web-dev", "user", true, "web-dev long", null],
      ["PDF", "system", false, "Read PDFs", "docs@x"],
    ],
  );
  assert.deepEqual(snapshot.errors, [{ path: "/s/bad/SKILL.md", message: "missing name" }]);
  assert.deepEqual(skillsSnapshot(null), { data: [], errors: [] });
});

test("skills stay together by owner and plugin, with names sorted within each group", () => {
  const skill = (name: string, scope: string, pluginId?: string) => ({
    name, path: `/s/${name}/SKILL.md`, scope, ...(pluginId ? { pluginId } : {}),
  });
  const result = skillsSnapshot({ data: [{ skills: [
    skill("Alpha built-in", "system"), skill("Zulu mine", "user"), skill("Plugin B", "user", "b@market"),
    skill("Project", "repo"), skill("Alpha mine", "user"), skill("Plugin A2", "user", "a@market"),
    skill("Plugin A1", "user", "a@market"),
  ] }] });
  assert.deepEqual(result.data.map(item => item.name), [
    "Alpha mine", "Zulu mine", "Project", "Plugin A1", "Plugin A2", "Plugin B", "Alpha built-in",
  ]);
});

test("catalog keeps marketplace identities, empty sources, search cursors, installed state and policy reasons", () => {
  const plugin = {
    id: "docs@market",
    name: "docs",
    installed: true,
    enabled: false,
    installPolicy: "AVAILABLE",
    availability: "AVAILABLE",
    interface: { displayName: "Docs", shortDescription: "Write docs" },
  };
  const response = {
    marketplaces: [
      {
        name: "market",
        path: "/market/.claude-plugin/marketplace.json",
        interface: { displayName: "My marketplace" },
        plugins: [plugin],
      },
      { name: "empty", path: "/empty/.agents/plugins/marketplace.json", plugins: [] },
    ],
    marketplaceLoadErrors: [{ marketplacePath: "/broken", message: "Malformed manifest" }],
  };
  const catalog = pluginCatalogSnapshot(response);
  assert.equal(catalog.marketplaces.length, 2);
  assert.deepEqual(
    catalog.plugins.map(item => [
      item.id,
      item.name,
      item.marketplaceName,
      item.marketplacePath,
      item.installed,
      item.enabled,
      item.installable,
    ]),
    [["docs@market", "Docs", "market", "/market/.claude-plugin/marketplace.json", true, false, true]],
  );
  assert.match(catalog.errors[0]!, /broken: Malformed manifest/);
  const search = pluginCatalogSnapshot(response, {
    data: [
      {
        plugin: { ...plugin, installed: false, installPolicy: "NOT_AVAILABLE" },
        marketplaceName: "market",
        marketplacePath: null,
      },
    ],
    nextCursor: "page-2",
  });
  assert.equal(search.nextCursor, "page-2");
  assert.equal(search.plugins[0]!.installable, false);
  assert.match(search.plugins[0]!.reason!, /Installation unavailable/);
  assert.equal(search.plugins[0]!.marketplace, "My marketplace");
  assert.equal(pluginCatalogSnapshot(response, { data: [{ plugin, marketplaceName: "not-added" }] }).plugins.length, 0);
  assert.match(pluginsSnapshot(response).error!, /Malformed manifest/);
});

test("plugins: only the installed ones, by name, with their marketplace and state", () => {
  const snapshot = pluginsSnapshot({
    marketplaces: [
      {
        name: "local",
        interface: { displayName: "My plugins" },
        plugins: [
          { id: "b@local", name: "b", installed: true, enabled: false },
          {
            id: "a@local",
            name: "a",
            installed: true,
            enabled: true,
            interface: { displayName: "Alpha", shortDescription: "Does A" },
          },
          { id: "c@local", name: "c", installed: false, enabled: false },
        ],
      },
    ],
  });
  assert.deepEqual(snapshot.data, [
    { id: "a@local", name: "Alpha", description: "Does A", marketplace: "My plugins", enabled: true },
    { id: "b@local", name: "b", description: "", marketplace: "My plugins", enabled: false },
  ]);
});

type FixturePlugin = {
  id: string;
  name: string;
  installed?: boolean;
  enabled?: boolean;
  installPolicy: string;
  keywords?: string[];
  interface?: { displayName?: string; shortDescription?: string; longDescription?: string };
};
type FixtureMarket = { name: string; path: string | null; plugins: FixturePlugin[] };
type Fixture = {
  plugin: FixturePlugin;
  market: FixtureMarket;
  calls: { method: string; params: unknown }[];
  catalog: { marketplaces: FixtureMarket[]; marketplaceLoadErrors?: { marketplacePath: string; message: string }[] };
  search: {
    data: { plugin: FixturePlugin; marketplaceName: string; marketplacePath: string | null }[];
    nextCursor: string | null;
  };
  listError: Error | null;
  searchError: Error | null;
  page: InstanceType<typeof CustomizePage>;
};
function catalogPage(t: TestContext, added?: FixtureMarket) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "customize-catalog-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const plugin: FixturePlugin = {
    id: "hyperframes@openai-curated",
    name: "hyperframes",
    installed: false,
    installPolicy: "AVAILABLE",
    keywords: ["GSAP"],
    interface: {
      displayName: "HyperFrames by HeyGen",
      shortDescription: "Write HTML, render video",
      longDescription: "Add captions",
    },
  };
  const market: FixtureMarket = {
    name: "openai-curated",
    path: path.join(home, ".tmp/plugins/.agents/plugins/marketplace.json"),
    plugins: [plugin, { id: "notes@openai-curated", name: "notes", installPolicy: "AVAILABLE" }],
  };
  const skills = [
    { name: "pstack:architect", pluginId: "pstack@cursor-plugins", path: "/architect/SKILL.md", enabled: false },
    { name: "pstack:arena", pluginId: "pstack@cursor-plugins", path: "/arena/SKILL.md", enabled: false },
    { name: "local", path: "/local/SKILL.md", enabled: false },
    { name: "notes:index", pluginId: "notes@openai-curated", path: "/notes/SKILL.md", enabled: false },
  ];
  const f = {
    plugin,
    market,
    calls: [],
    catalog: { marketplaces: [market] },
    search: { data: [], nextCursor: null },
    listError: null,
    searchError: new Error(
      'search remote plugin catalog: remote plugin catalog request to https://chatgpt.com/backend-api/ps/plugins/search failed with status 400 Bad Request: {"detail":"WORKSPACE scope requires an active workspace"} (ELPIS_RUNTIME_ERROR)',
    ),
  } as unknown as Fixture;
  f.page = new CustomizePage({
    appHome: home,
    home: () => home,
    mcp: async () => ({ servers: [], version: "v1", write: { available: true } }),
    githubConnector: { snapshot: async () => ({ name: "GitHub" }) },
    settings: async () => ({ version: "v1", features: { data: [{ key: "plugins", enabled: true }] } }),
    rpc: async (method: string, params: unknown) => {
      if (method === "marketplace/add" && added) {
        f.calls.push({ method, params });
        f.catalog.marketplaces.push(added);
        return {};
      }
      f.calls.push({ method, params });
      if (method === "plugin/list") {
        if (f.listError) throw f.listError;
        return f.catalog;
      }
      if (method === "plugin/search") {
        if (f.searchError) throw f.searchError;
        return f.search;
      }
      if (method === "plugin/install") {
        const name = (params as { pluginName: string }).pluginName;
        const selected = f.catalog.marketplaces.flatMap(item => item.plugins).find(item => item.name === name);
        assert.ok(selected);
        selected.installed = true;
        return {};
      }
      if (method === "plugin/installed") return f.catalog;
      if (method === "skills/list") return { data: added ? [{ skills }] : [] };
      if (method === "config/read") return {
        layers: [{ name: { type: "user" }, version: "v1" }],
        config: { skills: { config: [{ name: "pstack:arena", enabled: false }] } },
      };
      if (method === "config/batchWrite") {
        const { edits } = params as { edits: { value: { path?: string; enabled: boolean }[] }[] };
        for (const entry of edits[0]!.value) {
          const skill = skills.find(item => item.path === entry.path);
          if (skill) skill.enabled = entry.enabled;
        }
        return {};
      }
      throw new Error(`Unexpected method ${method}`);
    },
  } as unknown as ConstructorParameters<typeof CustomizePage>[0]);
  return f;
}

test("remote catalog refusal falls back to case-insensitive local names, display names, descriptions and keywords; HyperFrames installs from its marketplace", async t => {
  const f = catalogPage(t);
  for (const search of [" HYPERFRAMES ", "hEyGeN", "hTmL", "cApTiOnS", "gSaP"]) {
    const result = await f.page.pluginCatalog({ cwd: "/project", search });
    assert.deepEqual(
      result.plugins.map((plugin: { id: string }) => plugin.id),
      [f.plugin.id],
      search,
    );
    assert.deepEqual(result.errors, []);
    assert.equal(result.nextCursor, null);
  }
  const installed = await f.page.changePlugin({ action: "install", id: f.plugin.id, cwd: "/project" });
  assert.deepEqual(
    f.calls.filter(call => call.method === "plugin/install").map(call => call.params),
    [{ pluginName: "hyperframes", marketplacePath: f.market.path }],
  );
  assert.deepEqual(
    installed.plugins.data!.map((plugin: { id: string }) => plugin.id),
    [f.plugin.id],
  );
});

test("an unmatched local search stays empty without an error when the remote catalog refuses", async t => {
  const f = catalogPage(t),
    result = await f.page.pluginCatalog({ search: "no-such-plugin" });
  assert.deepEqual(result.plugins, []);
  assert.deepEqual(result.errors, []);
  assert.equal(result.nextCursor, null);
});

test("successful remote search merges with local matches once, preserving local installation paths and remote pagination", async t => {
  const f = catalogPage(t);
  f.searchError = null;
  const remote = { id: "video@openai-curated", name: "video", installPolicy: "AVAILABLE" };
  f.search = {
    data: [f.plugin, remote, remote].map(plugin => ({ plugin, marketplaceName: f.market.name, marketplacePath: null })),
    nextCursor: "page-2",
  };
  const result = await f.page.pluginCatalog({ cwd: "/project", search: "hyperframes", cursor: "page-1" });
  assert.deepEqual(
    result.plugins.map((plugin: { id: string }) => plugin.id),
    [f.plugin.id, remote.id],
  );
  assert.equal(result.plugins[0]!.marketplacePath, f.market.path);
  assert.equal(result.nextCursor, "page-2");
  assert.deepEqual(f.calls.find(call => call.method === "plugin/search")!.params, {
    cwds: ["/project"],
    searchTerm: "hyperframes",
    cursor: "page-1",
    limit: 50,
  });
});

test("genuine catalog, marketplace loading and engine search errors remain visible", async t => {
  const f = catalogPage(t);
  f.listError = new Error("plugin/list failed: config is unreadable");
  await assert.rejects(f.page.pluginCatalog({ search: "hyperframes" }), f.listError);
  assert.equal(
    f.calls.some(call => call.method === "plugin/search"),
    false,
  );
  f.listError = null;
  f.searchError = new Error("plugin/search transport is unavailable");
  await assert.rejects(f.page.pluginCatalog({ search: "hyperframes" }), f.searchError);
  f.searchError = null;
  f.catalog.marketplaceLoadErrors = [{ marketplacePath: "/broken", message: "Malformed manifest" }];
  assert.deepEqual((await f.page.pluginCatalog({ search: "no-such-plugin" })).errors, ["/broken: Malformed manifest"]);
});

test("a plugin in a catalog on this computer is listed once, without its remote copy; other remote plugins stay", async t => {
  const f = catalogPage(t);
  f.catalog.marketplaces.push({
    name: "openai-curated-remote",
    path: null,
    plugins: [
      { id: "hyperframes@openai-curated-remote", name: "hyperframes", installed: false, installPolicy: "AVAILABLE" },
      { id: "video@openai-curated-remote", name: "video", installed: false, installPolicy: "AVAILABLE" },
    ],
  });
  const ids = (await f.page.pluginCatalog({})).plugins.map((plugin: { id: string }) => plugin.id);
  assert.ok(ids.includes("hyperframes@openai-curated") && ids.includes("video@openai-curated-remote"), ids.join());
  assert.ok(!ids.includes("hyperframes@openai-curated-remote"), ids.join());
});

test("two plugins sharing a display name are told apart by their own names; a unique name is left alone", async t => {
  const f = catalogPage(t);
  f.market.plugins.push({
    id: "core-skills@openai-curated",
    name: "core-skills",
    installPolicy: "AVAILABLE",
    interface: { displayName: "HyperFrames by HeyGen" },
  });
  const names = (await f.page.pluginCatalog({})).plugins.map((plugin: { name: string }) => plugin.name);
  assert.deepEqual(names.filter((name: string) => name.startsWith("HyperFrames")).sort(), [
    "HyperFrames by HeyGen (core-skills)",
    "HyperFrames by HeyGen (hyperframes)",
  ]);
  assert.ok(names.includes("notes"), names.join());
});

test("hosted app directory pages and callable mentions use engine state, never an install URL as proof", async () => {
  const { appDirectory, callableApps } = await import("./app-directory.mts");
  const calls: { method: string; params: unknown }[] = [];
  const rpc = async (method: string, params: unknown) => {
    calls.push({ method, params });
    if (method === "account/read") return { account: { type: "chatgpt" } };
    if (method === "app/list") return {
      data: [
        { id: "slack", name: "Slack", isAccessible: false, isEnabled: true, installUrl: "https://chatgpt.com/apps/slack/slack" },
        { id: "bad", name: "Bad", isAccessible: false, isEnabled: true, installUrl: "https://chatgpt.com.evil.test/apps/a" },
      ],
      nextCursor: (params as { cursor?: string }).cursor ? null : "next",
    };
    if (method === "app/installed") return { apps: [
      { id: "slack", runtimeName: "Slack", enabled: true, callable: true },
      { id: "disabled", runtimeName: "No", enabled: false, callable: true },
      { id: "pending", runtimeName: "Pending", enabled: true, callable: false },
    ] };
    if (method === "app/read") return { apps: [{ id: "slack", name: "Slack" }], missingAppIds: [] };
    throw Error(method);
  };
  const first = await appDirectory(rpc, {});
  assert.equal(first.nextCursor, "next");
  assert.deepEqual(calls.find(c => c.method === "account/read")?.params, { refreshToken: false, skipWorkspaceRouting: true });
  assert.equal(first.apps[0]?.callable, true);
  assert.equal(first.apps[1]?.installUrl, null);
  await appDirectory(rpc, { cursor: "next" });
  assert(calls.some(c => c.method === "app/list" && (c.params as { cursor?: string }).cursor === "next"));
  const mentions = await callableApps(rpc, "e4f07a20-21fa-4f13-a041-693c3fbfd287");
  assert.deepEqual(mentions, [{ id: "slack", name: "Slack" }]);
  assert(calls.some(c => c.method === "app/installed" && (c.params as { threadId?: string }).threadId));
  await assert.rejects(callableApps(async () => { throw Error("offline"); }, "e4f07a20-21fa-4f13-a041-693c3fbfd287"), /offline/);
});

test("hosted apps distinguish sign-in, invalid status, repeated pages and metadata failure", async () => {
  const { appDirectory, callableApps } = await import("./app-directory.mts");
  const noAccount = await appDirectory(async method => {
    assert.equal(method, "account/read");
    return { account: null };
  });
  assert.deepEqual(noAccount, { signedIn: false, apps: [], nextCursor: null });
  const rpc = async (method: string) => {
    if (method === "account/read") return { account: { type: "chatgpt" } };
    if (method === "app/list") return { data: [], nextCursor: "repeat" };
    if (method === "app/installed") return { apps: [{ id: "live", runtimeName: "Runtime name", enabled: true, callable: true }] };
    throw Error("metadata unavailable");
  };
  await assert.rejects(appDirectory(rpc, { cursor: "repeat" }), /repeated a page/);
  assert.deepEqual(await callableApps(rpc, "e4f07a20-21fa-4f13-a041-693c3fbfd287"), [{ id: "live", name: "Runtime name" }]);
  await assert.rejects(callableApps(async () => ({ apps: [{ id: "bad", enabled: true }] }), "e4f07a20-21fa-4f13-a041-693c3fbfd287"), /invalid app status/);
  await assert.rejects(callableApps(rpc, "not-a-thread"), /Invalid thread ID/);
});

test("pstack adds Cursor only on install and respects existing catalogs and installation policy", async t => {
  const id = "pstack@cursor-plugins";
  const plugin = { id, name: "pstack", installPolicy: "AVAILABLE", installed: false };
  const market = { name: "cursor-plugins", path: "/cursor/.claude-plugin/marketplace.json", plugins: [plugin] };
  const f = catalogPage(t, market);
  await f.page.pluginCatalog({ search: "pstack" });
  assert.ok(!f.calls.some(call => call.method === "marketplace/add"));
  const result = await f.page.changePlugin({ action: "install", id });
  assert.equal(result.plugins.data?.[0]?.id, id);
  assert.deepEqual(f.calls.filter(call => call.method === "marketplace/add" || call.method === "plugin/install"), [
    { method: "marketplace/add", params: { source: "https://github.com/cursor/plugins.git" } },
    { method: "plugin/install", params: { pluginName: "pstack", marketplacePath: market.path } },
  ]);
  assert.deepEqual(result.skills.data?.filter(skill => skill.enabled).map(skill => skill.id), ["pstack:architect"]);
  const updated = await f.page.changePlugin({ action: "enable-skills", id });
  assert.deepEqual(updated.skills.data?.filter(skill => skill.enabled).map(skill => skill.id), ["pstack:architect", "pstack:arena"]);
  plugin.installed = false;
  plugin.installPolicy = "NOT_AVAILABLE";
  await assert.rejects(f.page.changePlugin({ action: "install", id }), /Installation unavailable/);
  assert.equal(f.calls.filter(call => call.method === "marketplace/add").length, 1);
  assert.equal(f.calls.filter(call => call.method === "plugin/install").length, 1);
});

test("an installed plugin can activate its own skills without enabling unrelated ones", async t => {
  const f = catalogPage(t, { name: "extra", path: null, plugins: [] });
  const plugin = f.market.plugins.find(p => p.name === "notes")!;
  plugin.installed = true;
  plugin.enabled = false;
  const change = { action: "enable-skills", id: plugin.id };
  await assert.rejects(f.page.changePlugin(change), /Turn on the plugin/);
  plugin.enabled = true;
  const updated = await f.page.changePlugin(change);
  assert.deepEqual(updated.skills.data?.filter(skill => skill.enabled).map(skill => skill.id), ["notes:index"]);
});
