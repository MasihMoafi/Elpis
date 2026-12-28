"use client";
import { Disclosure, DisclosureSummary } from "@/components/ui/disclosure-summary";
import { useEffect, useMemo, useRef, useState } from "react";
import { Tabs } from "@base-ui/react/tabs";
import { Brain, ChevronDown, Cpu, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SearchField } from "@/components/ui/search-field";
import { OptionSelect } from "@/components/ui/option-select";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
} from "@/components/ui/combobox";
import {
  api,
  choiceById,
  connectionOrder,
  modelLabel,
  modelName,
  subscriptionOf,
  type ProviderChoice,
  type Model,
} from "@/lib/api";
import { providerLogin } from "@/lib/provider-login";
import {
  catalogFor,
  isLoadingFirstModelList,
  refreshModelCatalog,
  requiresProviderKey,
  useModelCatalog,
  useProviderCatalogs,
} from "@/lib/model-catalog";
import { errorText } from "@/lib/error-text.mts";
import { modelLogo } from "@/lib/model-logos";

export const EffortIcon = Brain;
export { Logo as ModelLogo };
/** Only the composer needs a fallback glyph for models without a known maker. */
function Logo({ model, name, fallback }: { model: string; name?: string | undefined; fallback?: boolean }) {
  const logo = modelLogo(model, name);
  if (logo) return <img className={`model-logo${logo.mono ? " mono" : ""}`} src={logo.src} alt="" aria-hidden="true" />;
  return fallback ? <Cpu data-control-glyph="" className="hidden" aria-hidden="true" /> : null;
}
type Choice = {
  key: string;
  model: string;
  choiceId: string;
  label: string;
  providerLabel: string;
  description?: string | undefined;
};

// The bridge appends the billing route to its display name. The picker has a separate provider field.
function pickerName(model: string, label: string) {
  const route = subscriptionOf(model);
  if (route?.id !== "openai-credits") return modelName(label);
  const suffix = ` (${route.label})`;
  if (label === model) return model.slice(route.prefix.length);
  return label.endsWith(suffix) ? label.slice(0, -suffix.length) : label;
}

/** Where each built-in API provider issues keys, as the terminal's /provider names them. */
const KEY_PAGES: Record<string, string> = {
  openrouter: "openrouter.ai/keys",
  anthropic: "console.anthropic.com/settings/keys",
  "google-gemini": "aistudio.google.com/apikey",
};

/** The terminal's "paste the key" step, in the picker: saved where Elpis keeps provider keys, never shown again. */
export function ProviderKeyForm({
  provider,
  label,
  onSaved,
}: {
  provider: string;
  label: string;
  onSaved: () => void;
}) {
  const [key, setKey] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function save(event: React.FormEvent) {
    event.preventDefault();
    event.stopPropagation();
    setBusy(true);
    setError("");
    try {
      await providerLogin.saveBuiltInKey(provider, key);
      setKey("");
      onSaved();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="provider-key-form"
      aria-label={`${label} API key`}
      onSubmit={event => {
        void save(event);
      }}
      onKeyDown={event => event.stopPropagation()}
    >
      <p>
        <strong>Add an API key to use {label} models.</strong> {KEY_PAGES[provider] && <>Get one at {KEY_PAGES[provider]}. </>}It is
        saved on this computer, readable by you alone, and never shown again.
      </p>
      <div className="provider-key-row">
        <Input
          type="password"
          aria-label={`${label} API key`}
          placeholder="Paste the key"
          value={key}
          maxLength={8192}
          autoComplete="off"
          spellCheck={false}
          onChange={event => setKey(event.target.value)}
        />
        <Button type="submit" size="sm" disabled={busy || !key.trim()}>
          {busy ? "Saving…" : "Save key"}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}

/** A connection's model-list failure in plain words: no error codes or request ids, and a network
 *  failure is just "could not reach" (4 Nov). An actionable message such as a missing address stays. */
export function plainCatalogError(error: string, label = "this connection") {
  const message = error.replace(/\s*\((?:ELPIS_[A-Z_]+|request)\b[^)]*\)\s*$/, "").trim();
  return /timed out|timeout|network|fetch|ECONN|ENOTFOUND|socket|unavailable/i.test(message) || !message
    ? `Could not reach ${label}. Try again in a moment.`
    : message;
}

/** The reasoning effort beside a model: the levels it offers, and its own default. One owner for the message box and the
 * Scheduled page (E26, 12 Nov). A saved level the model no longer lists stays shown, so it is never silently changed. */
export function EffortPicker({
  efforts,
  returnFocus,
  value,
  disabled,
  onChange,
}: {
  efforts: string[];
  returnFocus?: React.RefObject<HTMLElement | null>;
  value: string;
  disabled: boolean;
  onChange: (effort: string) => void;
}) {
  const effortLabel = (effort: string) => (
    <>
      <Brain data-control-glyph="" className="hidden" aria-hidden="true" />
      <span data-control-label="">
        {effort || (
          <>
            <span className="effort-long">Default effort</span>
            <span className="effort-short">Default</span>
          </>
        )}
      </span>
    </>
  );
  return (
    <OptionSelect
      aria-label="Reasoning effort"
      aria-description={value || "Default effort"}
      title={`Reasoning effort · ${value || "Default"}`}
      data-composer-control="effort"
      finalFocus={returnFocus}
      size="sm"
      className="model-select"
      value={value}
      onChange={event => onChange(event.target.value)}
      disabled={disabled}
    >
      <option value="">{effortLabel("")}</option>
      {value && !efforts.includes(value) && <option value={value}>{effortLabel(value)}</option>}
      {efforts.map(effort => (
        <option key={effort} value={effort}>
          {effortLabel(effort)}
        </option>
      ))}
    </OptionSelect>
  );
}

/** Cloudroom's searchable model/provider pattern, backed by Elpis's own catalog. */
export function ModelPicker({
  catalogState,
  returnFocus,
  choices,
  models,
  model,
  choiceId,
  defaultModel,
  placeholder = "Choose model",
  showInitialLoading = false,
  disabled,
  allowCustom = true,
  allowDefault = false,
  onChange,
  onConfigure,
  onKeySaved,
}: {
  catalogState?: ReturnType<typeof useProviderCatalogs>;
  returnFocus?: React.RefObject<HTMLElement | null>;
  choices: ProviderChoice[];
  models: Model[];
  model: string;
  choiceId: string;
  defaultModel?: string | null;
  placeholder?: string;
  showInitialLoading?: boolean;
  disabled: boolean;
  allowCustom?: boolean;
  allowDefault?: boolean;
  onChange: (choice: { model: string; choiceId: string }) => void;
  onConfigure?: () => void;
  onKeySaved?: () => void;
}) {
  const [open, setOpen] = useState(false),
    [query, setQuery] = useState(""),
    [chosenTab, setTab] = useState("all");
  const [customProvider, setCustomProvider] = useState(""),
    [customModel, setCustomModel] = useState("");
  const localCatalogs = useProviderCatalogs();
  const [catalogs, setCatalogs] = catalogState ?? localCatalogs;
  const [retry, setRetry] = useState(0);
  const [keysSaved, setKeysSaved] = useState<string[]>([]);
  // Every open lists the models live: the engine's list (shared) and each connection's own.
  const engine = useModelCatalog();
  // The open menu reports its own progress.
  const loadingLabel = showInitialLoading && !open && isLoadingFirstModelList(engine) ? "Loading models…" : undefined;
  // A tab chosen before the connections arrived (the engine's lone unnamed one) is gone once they do: it reads as All
  // (5 Nov: opened early, the menu showed no models and loaded none).
  const tab = chosenTab === "all" || choices.some(choice => choice.id === chosenTab) ? chosenTab : "all";
  const activeConnection = choices.find(choice => choice.id === tab);
  const catalog = catalogFor(catalogs, activeConnection);
  const needsKey = !!activeConnection?.needsKey && !keysSaved.includes(activeConnection.id);
  const showCatalogStatus = !needsKey || (activeConnection?.provider === "openrouter" && !requiresProviderKey(catalog?.error));
  // The open tab's connection lists live; the All tab lists every connection that needs no key (5 Nov: since the ChatGPT
  // default took its own list on 2 Nov, All showed only the Claude models until its OpenAI tab had been opened once).
  const targets = activeConnection
    ? [activeConnection]
    : tab === "all"
      ? choices.filter(choice => !!choice.provider && !choice.needsKey)
      : [];
  const targetKey = targets
    .map(choice => `${choice.id}\u0000${choice.provider}\u0000${choice.catalogVersion ?? ""}`)
    .join("\u0001");
  const catalogsRef = useRef(catalogs);
  catalogsRef.current = catalogs;
  useEffect(() => {
    if (!open || disabled) return;
    let disposed = false;
    for (const choice of targets) {
      const { id, provider } = choice,
        version = choice.catalogVersion ?? "",
        known = catalogsRef.current[id];
      if (!provider || (known?.version === version && known.loaded)) continue;
      // The last list stays shown while the fresh one loads, so the chosen model keeps its name and keys still work.
      setCatalogs(previous => ({
        ...previous,
        [id]: {
          version,
          data: previous[id]?.version === version ? previous[id].data : [],
          loaded: false,
          loading: true,
          error: "",
        },
      }));
      api<{ data: Model[] }>(`/models?provider=${encodeURIComponent(provider)}&refresh=true`)
        .then(result => {
          if (!Array.isArray(result.data)) throw new Error("This connection returned an invalid model list.");
          if (!disposed)
            setCatalogs(previous => ({
              ...previous,
              [id]: { version, data: result.data, loaded: true, loading: false, error: "" },
            }));
        })
        .catch(cause => {
          if (!disposed)
            setCatalogs(previous => ({
              ...previous,
              [id]: { version, data: previous[id]?.data ?? [], loaded: false, loading: false, error: errorText(cause) },
            }));
        });
    }
    return () => {
      disposed = true;
    };
  }, [open, disabled, targetKey, retry]); // targets are keyed by targetKey; reuse successful catalogs only for the same saved configuration.
  const available = useMemo<Choice[]>(() => {
    // A subscription's models (claude/…, agy/…) belong to its own connection, never to another's live list (5 Nov: OpenAI's
    // live list, now loaded in All, carried the engine's Claude subscription models). A connection's own saved models stay.
    const own = (choice: ProviderChoice, item: Model) => {
      const subscription = subscriptionOf(item.model);
      return !subscription || subscription.prefix === choice.id;
    };
    return [
      ...new Map(
        choices
          .flatMap(choice =>
            (catalogFor(catalogs, choice)?.data.filter(item => own(choice, item)) ?? choice.models).map(item => ({
              key: `${choice.id}:${item.model}`,
              model: item.model,
              choiceId: choice.id,
              label: pickerName(item.model, item.displayName || item.model),
              providerLabel: choice.label,
              description: item.description,
            })),
          )
          .map(item => [item.key, item]),
      ).values(),
    ];
  }, [choices, catalogs]);
  const currentModel = model || defaultModel || "";
  const connection = choiceById(choices, choiceId);
  const current = available.find(item => item.model === currentModel && item.choiceId === connection?.id) ?? null;
  const currentLabel = current?.label || pickerName(currentModel, modelLabel(currentModel, models));
  const currentProvider = current?.providerLabel || subscriptionOf(currentModel)?.label || connection?.label;
  const triggerLabel = currentModel ? currentLabel : placeholder;
  const prefix = triggerLabel.match(/^GPT-\d+(?:\.\d+)?-(?=[a-z])/i)?.[0];
  const triggerDescription = [triggerLabel, currentProvider].filter(Boolean).join(" · ");
  const rows = useMemo(() => tab === "all" ? available : available.filter(item => item.choiceId === tab), [available, tab]);
  const groups = connectionOrder(choices);
  const configured = choices.filter(choice => !!choice.provider);
  // Only a committed pick returns to typing. Escape restores the trigger for keyboard navigation.
  const picked = useRef(false);
  const choose = (choice: { model: string; choiceId: string }) => {
    picked.current = true;
    onChange(choice);
    setOpen(false);
    setQuery("");
  };
  return (
    <Combobox
      items={rows}
      value={current}
      inputValue={query}
      onInputValueChange={setQuery}
      open={open}
      onOpenChange={next => {
        setOpen(next);
        if (next) {
          picked.current = false;
          setQuery("");
          setTab(choices.length === 1 ? (choices[0]?.id ?? "all") : "all");
          setCatalogs(previous =>
            Object.fromEntries(Object.entries(previous).map(([key, value]) => [key, { ...value, loaded: false }])),
          );
          void refreshModelCatalog();
        }
      }}
      itemToStringLabel={(item: Choice) => `${item.label} ${item.providerLabel} ${item.model}`}
      itemToStringValue={(item: Choice) => item.key}
      onValueChange={item => {
        if (item) choose(item);
      }}
    >
      <ComboboxTrigger
        role="combobox"
        aria-label={loadingLabel ?? "Model"}
        aria-busy={loadingLabel ? true : undefined}
        disabled={disabled}
        data-value={model}
        data-composer-control="model"
        aria-description={triggerDescription}
        title={loadingLabel ?? triggerDescription}
        className="model-picker-trigger model-select"
      >
        <Logo model={currentModel} name={currentLabel} fallback />
        <span data-control-label="" className="model-trigger-label">
          {prefix && <span className="model-version">{prefix}</span>}
          {triggerLabel.slice(prefix?.length ?? 0)}
        </span>
        {subscriptionOf(currentModel)?.id === "openai-credits" && (
          <span data-control-label="" className="model-trigger-credits">Credits</span>
        )}
        {currentProvider && <span data-control-label="" className="model-trigger-provider">{currentProvider}</span>}
        {loadingLabel ? (
          <LoaderCircle data-control-chevron="" size={16} aria-hidden="true" className="motion-safe:animate-spin" />
        ) : (
          <ChevronDown data-control-chevron="" size={16} aria-hidden="true" />
        )}
      </ComboboxTrigger>
      <ComboboxContent
        finalFocus={() => (picked.current && returnFocus?.current) || true}
        className="model-picker-content"
      >
        <SearchField variant="bare">
          <ComboboxInput aria-label="Search models" placeholder="Search models…" autoFocus />
        </SearchField>
        <Tabs.Root value={tab} onValueChange={setTab}>
          <Tabs.List className="model-provider-tabs" aria-label="Model providers">
            <Tabs.Tab value="all">All</Tabs.Tab>
            {groups.length > 1 &&
              groups.map(group => (
                <Tabs.Tab key={group.id} value={group.id}>
                  {group.label}
                </Tabs.Tab>
              ))}
          </Tabs.List>
          <Tabs.Panel value={tab}>
            {/* A failed refresh keeps the last list without a word; only an empty menu says it is still trying (4 Nov). */}
            {engine.error && !engine.models.length ? (
              <div className="p-3 text-sm text-muted-foreground">
                <p role="status" title={engine.error}>
                  Models are not available yet. Elpis keeps trying.
                </p>
                <Button
                  className="mt-2"
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={engine.loading}
                  onClick={() => void refreshModelCatalog()}
                >
                  Try again
                </Button>
              </div>
            ) : (
              engine.loading &&
              !engine.error && (
                <p role="status" className="px-4 pt-2 text-sm text-muted-foreground">
                  Refreshing models…
                </p>
              )
            )}
            {needsKey && activeConnection?.provider && (
              <ProviderKeyForm
                key={activeConnection.id}
                provider={activeConnection.provider}
                label={activeConnection.label}
                onSaved={() => {
                  setKeysSaved(saved => [...saved, activeConnection.id]);
                  setRetry(value => value + 1);
                  onKeySaved?.();
                }}
              />
            )}
            {!showCatalogStatus ? null : catalog?.loading ? (
              <p role="status" className="p-4 text-sm text-muted-foreground">
                Loading models from {activeConnection?.label}…
              </p>
            ) : catalog?.error ? (
              <div className="p-3 text-sm text-muted-foreground">
                <p role="status" title={catalog.error}>
                  {plainCatalogError(catalog.error, activeConnection?.label)}
                </p>
                <div className="mt-2 flex gap-2">
                  <Button type="button" variant="outline" size="sm" onClick={() => setRetry(value => value + 1)}>
                    Try again
                  </Button>
                  {onConfigure && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setOpen(false);
                        onConfigure();
                      }}
                    >
                      Manage connections
                    </Button>
                  )}
                </div>
              </div>
            ) : (
              <ComboboxEmpty>
                {tab !== "all" && !rows.length
                  ? "This connection has not reported a model list."
                  : "No matching models."}
              </ComboboxEmpty>
            )}
            <ComboboxList>
              {(item: Choice) => (
                <ComboboxItem key={item.key} value={item} data-value={item.model}>
                  <Logo model={item.model} name={item.label} />
                  <span className="model-option-name">
                    {item.label}
                    {item.description && <small title={item.description}>{item.description}</small>}
                  </span>
                  <span className="model-option-provider">{item.providerLabel}</span>
                </ComboboxItem>
              )}
            </ComboboxList>
          </Tabs.Panel>
        </Tabs.Root>
        {allowDefault && (
          <Button type="button" variant="ghost" size="sm" onClick={() => choose({ model: "", choiceId: "" })}>
            Use app default
          </Button>
        )}
        {allowCustom && configured.length > 0 && (
          <Disclosure className="model-custom">
            <DisclosureSummary>Advanced: use an unlisted model</DisclosureSummary>
            <div className="grid gap-2 pt-2">
              <OptionSelect
                aria-label="Provider"
                value={customProvider}
                onChange={e => setCustomProvider(e.target.value)}
              >
                <option value="">Choose connection</option>
                {configured.map(provider => (
                  <option key={provider.id} value={provider.id}>
                    {provider.label}
                  </option>
                ))}
              </OptionSelect>
              <Input
                aria-label="Model ID"
                placeholder="Model name supplied by this connection"
                value={customModel}
                maxLength={200}
                onChange={e => setCustomModel(e.target.value)}
              />
              <Button
                type="button"
                size="sm"
                disabled={!customProvider || !customModel.trim()}
                onClick={() => choose({ model: customModel.trim(), choiceId: customProvider })}
              >
                Use model
              </Button>
            </div>
          </Disclosure>
        )}
      </ComboboxContent>
    </Combobox>
  );
}
