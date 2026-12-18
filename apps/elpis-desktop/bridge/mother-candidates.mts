import { CONFIG_OPTIONS } from "./elpis-features.mts";
import { bridgedProviderOf } from "../lib/bridged-models.mts";
import type { DesktopClient } from "./client.mts";
import { BridgeError, object, text } from "./validate.mts";
import {
  MOTHER_ROUTE, resolveMother, workflowModelRoutes,
  type MotherModel, type MotherRoute, type MotherIntent, type Candidates, type Eligible, type CatalogModel,
} from "./workflow-models.mts";

type MotherClient = Pick<DesktopClient, "settings"> & Partial<Pick<DesktopClient, "models" | "providers">>;

export function parseMother(value: unknown): MotherModel {
  const input = object(value, ["model", "provider", "reasoningEffort"]) as Record<string, unknown>;
  const model = text(input.model, "Mother model", 200);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/.test(model)) throw new BridgeError("Invalid Mother model");
  const level = input.reasoningEffort;
  if (level !== undefined && (typeof level !== "string" || !CONFIG_OPTIONS.reasoningEffort.values.includes(level)))
    throw new BridgeError("Choose a thinking level offered by Mother's model.");
  const route: MotherModel = level ? { model, reasoningEffort: level } : { model };
  if (input.provider === undefined) return route;
  const provider = text(input.provider, "Mother model provider", 64);
  if (!/^[a-z][a-z0-9_-]*$/.test(provider)) throw new BridgeError("Invalid Mother model provider");
  return { ...route, provider };
}

export async function choices(client: MotherClient, catalogPromise?: ReturnType<DesktopClient["models"]>) {
  const catalogRead = catalogPromise ?? client.models?.();
  if (!catalogRead) return { models: [], preferences: "" };
  try {
    const [catalog, providers, settings] = await Promise.all([catalogRead, client.providers?.(), client.settings()]);
    if (!providers) return { models: [], preferences: "", catalog };
    const managed = settings?.managed;
    const models = managed?.available
      ? workflowModelRoutes(catalog?.data ?? [], providers ?? {}, { modelProvider: managed.modelProvider as string })
      : [];
    return { models, preferences: settings?.options?.developerInstructions ?? "", catalog, settings, providers };
  } catch {
    // A missing connection or policy blocks Mother. A manual run can still use the child's catalog.
    return { models: [], preferences: "", catalog: await catalogRead.catch(() => undefined) };
  }
}

type Options = Awaited<ReturnType<typeof choices>>;

async function selectedMother(client: MotherClient, route: MotherRoute, options: Options): Promise<Eligible[]> {
  const { model, provider } = route;
  const { settings, catalog, providers } = options;
  if (!settings?.managed?.available || !client.models) return [];
  const bridge = bridgedProviderOf(model);
  if (bridge) {
    if (provider !== bridge.prefix.slice(0, -1)) return [];
    if (bridge.id === "openai-credits") return catalog?.data.some(item => item.model === model) ? [route] : [];
    return options.models;
  }
  // The engine's startup list may belong to a different connection than the one in the picker.
  const configured = settings.providers?.find(item => item.id === provider);
  if (configured?.needsKey || (provider !== "openai" && !configured && provider !== settings.main?.provider)) return [];
  const listed = await client.models({ provider }).catch(() => null);
  const option: CatalogModel | undefined = listed?.data.find(item => item.model === model);
  if (!listed || !option) return [];
  if (route.reasoningEffort && !option.supportedReasoningEfforts?.some(item => item.reasoningEffort === route.reasoningEffort))
    throw new BridgeError("Mother’s selected thinking level is unavailable. Choose a level offered by her model.", 409);
  if (provider === "openai" && providers?.openai?.auth?.method !== "API key")
    return workflowModelRoutes(listed.data, providers ?? {});
  return [route];
}

export async function motherCandidates(client: MotherClient, explicit: MotherModel | undefined, options?: Options): Promise<Candidates> {
  const snapshot = options ?? await choices(client);
  const { settings } = snapshot;
  const policy = { available: !!settings?.managed?.available, modelProvider: settings?.managed?.modelProvider ?? null };
  const intent: MotherIntent = explicit
    ? {
        kind: "selected",
        route: {
          ...explicit,
          provider: explicit.provider ?? bridgedProviderOf(explicit.model)?.prefix.slice(0, -1) ?? settings?.main?.provider ?? "openai",
        },
      }
    : { kind: "automatic" };
  const allowed = policy.available && (!policy.modelProvider || policy.modelProvider ===
    (intent.kind === "selected" ? intent.route.provider : MOTHER_ROUTE.provider));
  const eligible = allowed && intent.kind === "selected"
    ? await selectedMother(client, intent.route, snapshot)
    : snapshot.models;
  const result = resolveMother(intent, eligible, policy);
  if (!("blocked" in result)) return result;
  const name = explicit ? `Mother model ${explicit.model}` : "The default Mother model";
  const advice = result.blocked === "policy" ? "Check the managed connection policy or choose an allowed Mother model."
    : result.blocked === "quota" ? "Check usage limits or choose another Mother model."
    : explicit ? "Choose another model or reconnect." : "Check your Claude connection and usage limits or choose another Mother model.";
  throw new BridgeError(`${name} is unavailable. ${advice}`, 409);
}
