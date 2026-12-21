import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { CatalogResult,ProviderAgent } from "./bridge-types.mts";

type TierInfo = {
  additionalSpeedTiers: unknown[];
  serviceTiers: unknown[];
  defaultServiceTier: unknown;
};

function readCachedOpenAiTiers(): Map<string, TierInfo> {
  const map = new Map<string, TierInfo>();
  const home = process.env.ELPIS_HOME || join(homedir(), ".elpis-next");
  try {
    const parsed = JSON.parse(readFileSync(join(home, "models_cache.json"), "utf8")) as { models?: Record<string, unknown>[] };
    for (const entry of parsed.models ?? []) {
      const slug = typeof entry.slug === "string" ? entry.slug : typeof entry.model === "string" ? entry.model : null;
      if (!slug) continue;
      map.set(slug, {
        additionalSpeedTiers: Array.isArray(entry.additional_speed_tiers) ? entry.additional_speed_tiers : Array.isArray(entry.additionalSpeedTiers) ? entry.additionalSpeedTiers : [],
        serviceTiers: Array.isArray(entry.service_tiers) ? entry.service_tiers : Array.isArray(entry.serviceTiers) ? entry.serviceTiers : [],
        defaultServiceTier: entry.default_service_tier ?? entry.defaultServiceTier ?? null,
      });
    }
  } catch {}
  return map;
}

/** Add available subscription models to the native list without blocking it indefinitely. */
export async function addSubscriptionModels(data: Record<string, unknown>[], AGENTS: ProviderAgent[], catalogFor: (agent: ProviderAgent) => Promise<CatalogResult>, log: (message: string) => void) {
      // A subscription Elpis is signed out of offers no models (and is not even started).
      const noModels: { models: CatalogResult["models"]; efforts: CatalogResult["efforts"]; fallback: CatalogResult["fallback"] | null } = { models: [], efforts: {}, fallback: null };
      const catalogWithin = (agent: ProviderAgent) => {
        let timer: NodeJS.Timeout;
        return Promise.race([catalogFor(agent), new Promise<typeof noModels>((resolve) => { timer = setTimeout(resolve, 30000, noModels); })])
          .finally(() => clearTimeout(timer));
      };
      const lists = await Promise.all(AGENTS.map((agent) => agent.available?.() === false || agent.signedOut?.() ? noModels : catalogWithin(agent)));
      const nativeTiers = new Map<string, TierInfo>();
      for (const entry of data) {
        const key = typeof entry.model === "string" ? entry.model : typeof entry.id === "string" ? entry.id : null;
        if (!key) continue;
        nativeTiers.set(key, {
          additionalSpeedTiers: Array.isArray(entry.additionalSpeedTiers) ? entry.additionalSpeedTiers : [],
          serviceTiers: Array.isArray(entry.serviceTiers) ? entry.serviceTiers : [],
          defaultServiceTier: entry.defaultServiceTier ?? null,
        });
      }
      const cachedTiers = AGENTS.some(agent => agent.key === "openai-credits") ? readCachedOpenAiTiers() : null;
      const nonEmptyTiers = (info: TierInfo | undefined) =>
        info && (info.serviceTiers.length > 0 || info.additionalSpeedTiers.length > 0) ? info : null;
      const tpl = data[0] ?? {};
      const added: Record<string, unknown>[] = [];
      AGENTS.forEach((agent, i) => {
        const { models, efforts, fallback } = lists[i] as typeof noModels;
        for (const m of models) {
          const id = `${agent.prefix}${m.value}`;
          const e = efforts[m.value] ?? { levels: fallback?.levels ?? [], current: "default" };
          const catalogTiers = agent.key === "openai-credits"
            ? (m.serviceTiers?.length || m.additionalSpeedTiers?.length
              ? { additionalSpeedTiers: m.additionalSpeedTiers ?? [], serviceTiers: m.serviceTiers ?? [], defaultServiceTier: m.defaultServiceTier ?? null }
              : (nonEmptyTiers(nativeTiers.get(m.value)) ?? nonEmptyTiers(cachedTiers?.get(m.value)) ?? { additionalSpeedTiers: [], serviceTiers: [], defaultServiceTier: null }))
            : { additionalSpeedTiers: [], serviceTiers: [], defaultServiceTier: null };
          added.push({ ...tpl, id, model: id, inputModalities: ["text", "image"], displayName: `${m.name} (${agent.label})`, description: m.description ?? agent.description, hidden: false, isDefault: false, upgrade: null, upgradeInfo: null, supportedReasoningEfforts: e.levels, defaultReasoningEffort: e.current ?? "default",
            // The template's GPT-only options, which a subscription model does not have (Claude's
            // Fast mode bills extra usage, not the plan).
            ...catalogTiers, availabilityNux: null, availableAccessPrograms: null, modelSpecialty: null, supportsPersonality: false });
        }
      });
      data.unshift(...added);
      log(`model/list: added ${added.length} subscription models`);
}
