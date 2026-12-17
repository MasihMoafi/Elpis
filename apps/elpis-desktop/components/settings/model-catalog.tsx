"use client";

import { Disclosure, DisclosureSummary } from "@/components/ui/disclosure-summary";
import { useEffect, useRef, useState } from "react";
import {
  api,
  SUBSCRIPTIONS,
  connectionOrder,
  isListedProvider,
  providerLabel,
  subscriptionOf,
  type Model,
} from "@/lib/api";
import { OptionSelect } from "@/components/ui/option-select";
import { Input } from "@/components/ui/input";
import { type ElpisSettings, type SettingsPreview } from "@/lib/settings-store";
import { modelCatalogSnapshot, loadModelsOnOpen, subscribeModelCatalog } from "@/lib/model-catalog";
import { errorText } from "@/lib/error-text.mts";

// Background model, Smart Prune and memory settings (formerly the "Elpis" page), each saved
// through the bridge's versioned config writer.
export const shown = (value: string | boolean | null | undefined) =>
  typeof value === "boolean" ? (value ? "Enabled" : "Disabled") : value || "Not reported";

export const reloaded = { ok: true, text: "Settings reloaded. Unsaved edits were discarded." };

/** Settings' model menus: the shared live list (lib/model-catalog.ts), refreshed as the page opens. */
export function useModelCatalog() {
  const [catalog, setCatalog] = useState(modelCatalogSnapshot);
  useEffect(() => {
    const stop = subscribeModelCatalog(() => setCatalog(modelCatalogSnapshot()));
    loadModelsOnOpen();
    return stop;
  }, []);
  return { models: catalog.models, error: catalog.error };
}

/** Model lists by configured connection; another connection's catalog is read from its own endpoint. */
export function useProviderCatalogs(value: SettingsPreview, models: Model[], selected: (string | null)[]) {
  const catalogProvider = value.catalogProvider === undefined ? value.main.provider : value.catalogProvider;
  const mainModels = models.filter(model => !subscriptionOf(model.model));
  const [catalogs, setCatalogs] = useState<
    Record<string, { version: string | null | undefined; models: Model[]; loading?: boolean; error?: string }>
  >({});
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const catalogFor = (provider: string) =>
    catalogs[provider]?.version === value.version ? catalogs[provider] : undefined;
  const wanted = selected.join("\n");
  useEffect(() => {
    const version = value.version;
    for (const provider of new Set(wanted.split("\n"))) {
      if (
        !provider ||
        provider === catalogProvider ||
        catalogFor(provider) ||
        !value.providers?.some(item => item.id === provider)
      )
        continue;
      setCatalogs(old => ({ ...old, [provider]: { version, models: [], loading: true } }));
      api<{ data: Model[] }>("/models?provider=" + encodeURIComponent(provider) + "&refresh=true")
        .then(result => {
          if (!Array.isArray(result?.data)) throw new Error("Model catalog response did not contain models.");
          if (active.current)
            setCatalogs(old =>
              old[provider]?.version === version ? { ...old, [provider]: { version, models: result.data } } : old,
            );
        })
        .catch(error => {
          if (active.current)
            setCatalogs(old =>
              old[provider]?.version === version
                ? { ...old, [provider]: { version, models: [], error: errorText(error) } }
                : old,
            );
        });
    }
  }, [wanted, catalogProvider, value.providers, value.version, catalogs]);
  return {
    mainModels,
    forProvider: (provider: string | null) =>
      !provider || provider === catalogProvider ? mainModels : (catalogFor(provider)?.models ?? []),
    connectionLabel: (provider: string | null) =>
      providerLabel(null, provider ?? value.main.provider, value.providers) || "the conversation provider",
    catalogStatus: (provider: string | null) => {
      const catalog = provider ? catalogFor(provider) : undefined;
      return catalog?.loading
        ? "Loading model choices…"
        : catalog?.error
          ? "Model choices could not be loaded: " + catalog.error
          : undefined;
    },
  };
}

export function ModelChoice({
  label,
  value,
  models,
  provider,
  catalogStatus,
  disabled,
  inheritLabel,
  paired = false,
  onChange,
}: {
  label: string;
  value: string | null;
  models: Model[];
  provider: string;
  catalogStatus?: string | undefined;
  disabled: boolean;
  inheritLabel?: string | undefined;
  /** Keep the menu aligned with its peers when only custom entry is available. */
  paired?: boolean;
  onChange: (value: string | null) => void;
}) {
  return (
    <div role="group" aria-label={`${label} choices`} className="settings-field-stack text-sm">
      {models.length || paired ? (
        <OptionSelect
          aria-label={label}
          className="settings-choice"
          value={value ?? ""}
          onChange={event => onChange(event.target.value || null)}
          disabled={disabled || !models.length}
        >
          {inheritLabel ? (
            <option value="">{inheritLabel}</option>
          ) : (
            !value && (
              <option value="" disabled>
                {models.length ? "Choose a model" : "No model chosen"}
              </option>
            )
          )}
          {value && !models.some(model => model.model === value) && (
            <option value={value}>{value}</option>
          )}
          {models.map(model => (
            <option key={model.model} value={model.model}>
              {model.displayName || model.model}
            </option>
          ))}
        </OptionSelect>
      ) : (
        <span className="text-muted-foreground">
          {value || (inheritLabel ?? "No model chosen")}
        </span>
      )}
      {catalogStatus && (
        <span role="status" className="text-xs text-muted-foreground">
          {catalogStatus}
        </span>
      )}
      <Disclosure>
        <DisclosureSummary className="cursor-pointer">Advanced: custom model</DisclosureSummary>
        <p className="text-xs text-muted-foreground">
          {models.length
            ? `Enter a model ID supported by ${provider}.`
            : `No model catalog is available for ${provider}.`}
        </p>
        <Input
          aria-label={models.length || paired ? `Custom ${label}` : label}
          value={value ?? ""}
          onChange={event => onChange(event.target.value.trim() || null)}
          placeholder="Model name supplied by this connection"
          maxLength={200}
          disabled={disabled}
        />
      </Disclosure>
    </div>
  );
}

/** Connections in one order. Subscriptions are named by model prefix (claude/…), so they need no configured connection. */
export function providerOptions(
  current: string,
  providers: ElpisSettings["providers"] = [],
  subscribed?: { models: Model[]; valueOf: (item: (typeof SUBSCRIPTIONS)[number]) => string },
) {
  const listed = providers
    .filter(item => item.id === current || isListedProvider(item.id))
    .map(item => ({ id: item.id, label: providerLabel(null, item.id, providers), value: item.id }));
  const subscriptions = subscribed
    ? SUBSCRIPTIONS.filter(item => subscribed.models.some(model => model.model.startsWith(item.prefix))).map(item => ({
        id: item.prefix,
        label: item.label,
        value: subscribed.valueOf(item),
      }))
    : [];
  return (
    <>
      {current && !providers.some(item => item.id === current) && <option value={current}>{current}</option>}
      {connectionOrder([...subscriptions, ...listed]).map(item => (
        <option key={item.id} value={item.value}>
          {item.label}
        </option>
      ))}
    </>
  );
}
