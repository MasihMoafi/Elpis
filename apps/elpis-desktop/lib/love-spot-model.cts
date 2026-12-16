const preferredModel = "gpt-6.3-astra";
const defaultEffort = "medium";

type Selection = {
  modelChosen?: boolean;
  model?: string | null | undefined;
  provider?: string | null | undefined;
};

type EffortModel = {
  supportedReasoningEfforts?: { reasoningEffort: string }[];
  defaultReasoningEffort?: string;
};

/** A cleared model means follow the main model. Never switch connections to look for Astra. */
function preferAstra(mainProvider: string | null | undefined, settings: Selection) {
  return (!mainProvider || mainProvider === "openai") && !settings.modelChosen && !settings.model && !settings.provider;
}

/** Keep the saved choice intact if a different model temporarily needs another effort. */
function resolveEffort(requested: string | undefined, model?: EffortModel | null) {
  const preferred = requested || defaultEffort;
  const offered = model?.supportedReasoningEfforts?.map(item => item.reasoningEffort);
  if (!offered || offered.includes(preferred)) return preferred;
  if (model?.defaultReasoningEffort && offered.includes(model.defaultReasoningEffort)) return model.defaultReasoningEffort;
  return offered.includes(defaultEffort) ? defaultEffort : offered[0];
}

export declare const LOVE_SPOT_MODEL: typeof preferredModel;
export declare const LOVE_SPOT_EFFORT: typeof defaultEffort;
export declare const preferLoveSpotAstra: typeof preferAstra;
export declare const loveSpotEffort: typeof resolveEffort;
module.exports.LOVE_SPOT_MODEL = preferredModel;
module.exports.LOVE_SPOT_EFFORT = defaultEffort;
module.exports.preferLoveSpotAstra = preferAstra;
module.exports.loveSpotEffort = resolveEffort;
