import { z } from "zod";
import { BridgeError, object, text, threadId } from "./validate.mts";

type Rpc = (method: string, params: unknown) => Promise<unknown>;
const id = z.string().min(1).max(512).regex(/^[^\s/\\?#\x00-\x1f]+$/);
const installedSchema = z.object({ apps: z.array(z.object({ id, runtimeName: z.string().nullish(), enabled: z.boolean(), callable: z.boolean() })) });
const listSchema = z.object({
  data: z.array(z.object({
    id, name: z.string().min(1).max(200), description: z.string().nullish(), installUrl: z.string().nullish(),
    isAccessible: z.boolean(), isEnabled: z.boolean(),
  })),
  nextCursor: z.string().nullish(),
});
const readSchema = z.object({ apps: z.array(z.object({ id, name: z.string().min(1).max(200) })) });
function parse<T>(schema: z.ZodType<T>, value: unknown, label: string): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new BridgeError(`Elpis returned an invalid ${label}.`, 502);
  return result.data;
}
function installUrl(raw: string | null | undefined) {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && url.hostname === "chatgpt.com" && !url.port && !url.username && !url.password && url.pathname.startsWith("/apps/") ? url.href : null;
  } catch { return null; }
}
export async function appDirectory(rpc: Rpc, raw: unknown = {}) {
  const input = object(raw, ["cursor", "refresh"]) as { cursor?: unknown; refresh?: unknown };
  if (input.cursor !== undefined) text(input.cursor, "app catalog cursor", 4096);
  if (input.refresh !== undefined && typeof input.refresh !== "boolean") throw new BridgeError("Invalid refresh");
  const account = await rpc("account/read", { refreshToken: false, skipWorkspaceRouting: true }) as { account?: { type?: string } | null };
  if (account?.account?.type !== "chatgpt") return { signedIn: false, apps: [], nextCursor: null };
  const [list, installed] = await Promise.all([
    rpc("app/list", { limit: 50, ...(input.cursor ? { cursor: input.cursor } : {}), ...(input.refresh ? { forceRefetch: true } : {}) }),
    rpc("app/installed", input.refresh ? { forceRefresh: true } : {}),
  ]);
  const data = parse(listSchema, list, "app catalog"), state = parse(installedSchema, installed, "app status");
  if (input.cursor && data.nextCursor === input.cursor) throw new BridgeError("The app catalog repeated a page. Refresh and try again.", 502);
  return {
    signedIn: true,
    apps: data.data.map(app => ({
      ...app,
      installUrl: installUrl(app.installUrl),
      callable: app.isEnabled && state.apps.some(item => item.id === app.id && item.enabled && item.callable),
    })),
    nextCursor: data.nextCursor ?? null,
  };
}
export async function callableApps(rpc: Rpc, thread: unknown) {
  const threadIdValue = threadId(thread);
  const state = parse(installedSchema, await rpc("app/installed", { threadId: threadIdValue }), "app status");
  const callable = state.apps.filter(app => app.enabled && app.callable);
  if (!callable.length) return [];
  const names = new Map<string, string>();
  for (let i = 0; i < callable.length; i += 100) {
    const batch = callable.slice(i, i + 100);
    try {
      const metadata = parse(readSchema, await rpc("app/read", { appIds: batch.map(app => app.id), threadId: threadIdValue }), "app metadata");
      for (const app of metadata.apps) names.set(app.id, app.name);
    } catch { /* Runtime names remain usable if metadata is unavailable. */ }
  }
  return callable.map(app => ({
    id: app.id,
    name: (names.get(app.id) || app.runtimeName || app.id).replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 200) || app.id.slice(0, 200),
  }));
}
