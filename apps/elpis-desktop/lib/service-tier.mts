export type SpeedTier = { id: string; name: string; description?: string };

type CatalogModelTiers = {
  serviceTiers?: { id: string; name?: string; description?: string }[];
  additionalSpeedTiers?: string[];
};

const TIER_NAMES: Record<string, string> = {
  priority: "Fast",
  fast: "Fast",
  ultrafast: "Ultrafast",
};

/** Catalog-backed speed tiers offered for a model. */
export function speedTiers(model: CatalogModelTiers | null | undefined): SpeedTier[] {
  if (!model) return [];
  const listed = (model.serviceTiers ?? [])
    .filter(tier => typeof tier?.id === "string" && tier.id.length > 0)
    .map(tier => ({
      id: tier.id,
      name: tier.name || TIER_NAMES[tier.id] || tier.id,
      ...(tier.description ? { description: tier.description } : {}),
    }));
  if (listed.length > 0) return listed;
  const fallback: SpeedTier[] = [];
  for (const raw of model.additionalSpeedTiers ?? []) {
    const id = raw === "fast" ? "priority" : raw;
    if (!id || fallback.some(tier => tier.id === id)) continue;
    fallback.push({ id, name: TIER_NAMES[id] || id });
  }
  return fallback;
}

/** The catalog calls OpenAI Fast "priority"; older engines may call it "fast". */
export const fastServiceTier = (model: CatalogModelTiers | null | undefined) =>
  speedTiers(model).find(tier => tier.id === "priority" || tier.id === "fast")?.id ?? null;

export const serviceTierById = (model: CatalogModelTiers | null | undefined, requested: string | null | undefined) => {
  if (!requested) return null;
  const key = requested.trim().toLowerCase();
  const tiers = speedTiers(model);
  if (key === "fast" || key === "priority") {
    return tiers.find(tier => tier.id === "priority" || tier.id === "fast") ?? null;
  }
  return tiers.find(tier => tier.id.toLowerCase() === key || tier.name.toLowerCase() === key) ?? null;
};

export const isSpeedTierActive = (serviceTier: string | null | undefined) =>
  !!serviceTier && !["default", "auto", "flex"].includes(serviceTier.toLowerCase());

export const speedTierLabel = (model: CatalogModelTiers | null | undefined, serviceTier: string | null | undefined) => {
  if (!isSpeedTierActive(serviceTier)) return "Standard";
  const match = serviceTierById(model, serviceTier);
  if (match) return match.name;
  const key = serviceTier!.toLowerCase();
  return TIER_NAMES[key] ?? serviceTier!;
};

export const isOpenAISpeedProvider = (provider: string | null | undefined, model?: string | null) =>
  provider === "openai" || provider === "openai-credits" || Boolean(model?.startsWith("openai-credits/"));
