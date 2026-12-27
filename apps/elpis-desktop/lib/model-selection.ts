import {
  subscriptionOf,
  chatProvider,
  choiceById,
  choiceOf,
  findCatalogModel,
  providerChoices,
  type Model,
  type ProviderSettings,
  type Thread,
} from "@/lib/api";
import { catalogFor, type ProviderCatalogs } from "@/lib/model-catalog";
import {
  isOpenAISpeedProvider,
  isSpeedTierActive,
  speedTiers,
} from "@/lib/service-tier.mts";
import type { NextTurn } from "@/lib/workspace-types";

type Inputs = {
  catalogs: ProviderCatalogs;
  models: Model[];
  providerSettings: ProviderSettings | null;
  selected: Thread | null;
  choiceId: string;
  model: string;
  effort: string;
  nextTurn: Record<string, NextTurn>;
};

export function modelSelection({ catalogs, models, providerSettings, selected, choiceId, model, effort, nextTurn }: Inputs) {
  const choices = providerChoices(models, providerSettings);
  const newChoice = choiceById(choices, choiceId);
  const missingChoiceNotice =
    !selected && choiceId && !newChoice ? "This connection is no longer available. Choose another model." : "";
  const needsModelId = !selected && !!newChoice?.provider && newChoice.provider !== providerSettings?.main.provider;
  const pending = selected ? nextTurn[selected.id] : undefined;
  const turnModel = selected ? (pending?.model ?? selected.model ?? "") : model;
  const selectedChoice = selected ? choiceOf({ ...selected, model: turnModel }, choices) : null;
  const chatChoices =
    selected && !subscriptionOf(selected.model)
      ? choices.filter(choice => !choice.provider || choice.provider === selected.modelProvider)
      : choices;
  const modelChoices =
    selectedChoice?.provider && !chatChoices.some(choice => choice.id === selectedChoice.id)
      ? [selectedChoice, ...chatChoices]
      : chatChoices;
  const dictationProvider = chatProvider(
    turnModel,
    selected ? selected.modelProvider : newChoice?.provider,
    providerSettings?.main.provider,
  );
  // The connection's own list, else the engine's: a ChatGPT default carries no list of its own since 2 Nov (fc2cd0fa6), and
  // without one a text-only model was not known as such (5 Nov: an image went to it with no notice).
  const targetModel = turnModel || providerSettings?.main.model;
  const connection = selected ? selectedChoice : newChoice;
  const knownModel =
    findCatalogModel(catalogFor(catalogs, connection)?.data ?? connection?.models ?? [], targetModel) ??
    findCatalogModel(models, targetModel);
  const turnEfforts = knownModel?.supportedReasoningEfforts?.map(item => item.reasoningEffort) ?? [];
  // Resolve a switch against the destination's catalog without changing the saved chat or draft before send.
  const configured = providerSettings?.options?.reasoningEffort ?? "";
  const preferred = selected ? (selected.reasoningEffort ?? (pending?.model ? configured : "")) : effort;
  const switching = selected ? pending?.model : model;
  const turnEffort = switching && preferred && !turnEfforts.includes(preferred)
    ? (turnEfforts.includes(configured) ? configured : "")
    : preferred;
  const speedProvider = isOpenAISpeedProvider(dictationProvider, targetModel);
  const availableSpeedTiers = speedProvider ? speedTiers(knownModel) : [];
  const fastAvailable = availableSpeedTiers.length > 0;
  const activeServiceTier = (selected ? selected.serviceTier : providerSettings?.options?.serviceTier) ?? null;
  // The catalog controls what can be chosen. A missing offer cannot revoke the
  // speed acknowledged for this chat, or transfer it to a different model.
  const confirmedModel = selected && turnModel === selected.model && speedProvider;
  const fastOn = isSpeedTierActive(activeServiceTier) && (fastAvailable || !!confirmedModel);
  return {
    newChoice,
    missingChoiceNotice,
    needsModelId,
    pending,
    turnModel,
    selectedChoice,
    modelChoices,
    dictationProvider,
    turnEfforts,
    turnEffort,
    knownModel,
    availableSpeedTiers,
    activeServiceTier,
    fastAvailable,
    fastOn,
  };
}
