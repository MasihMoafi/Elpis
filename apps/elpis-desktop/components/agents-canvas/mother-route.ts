import type { MotherSettings } from "@/lib/canvas";

export function motherSelection({ model, provider, reasoningEffort }: MotherSettings) {
  if (!model) return {};
  return { motherModel: { model, ...(provider ? { provider } : {}), ...(reasoningEffort ? { reasoningEffort } : {}) } };
}
