"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { notifyReadingChoice, useReadAloudSource } from "@/components/read-aloud-text";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { OptionSelect } from "@/components/ui/option-select";
import { Disclosure, DisclosureSummary } from "@/components/ui/disclosure-summary";
import { api, unreadable, type Model } from "@/lib/api";
import {
  Segmented,
  SettingRow,
  SettingsActions,
  SettingsGroup,
  SettingsHeader,
  SettingsNotice,
} from "@/components/settings/rows";
import { isWhisperModel, transcriptionCatalog } from "@/lib/dictation-model.mts";
import { requiresProviderKey } from "@/lib/model-catalog";
import { errorText, plainMessage } from "@/lib/error-text.mts";

type Backend = "openrouter" | "codex" | "local";
/** "auto" saves no explicit engine: the bridge then uses the ChatGPT sign-in while Elpis is signed in to ChatGPT, else Local. */
type Fallback = Backend | "auto";
type Mode = Backend | "provider";
type Route = { available: boolean; backend?: string; label?: string; reason?: string };
type VoiceServer = {
  name: string;
  enabled?: boolean;
  whispertype?: { backend: Backend | null; model: string | null; everyChat?: boolean; explicit?: boolean };
};
type VoiceConfig = { version: string | null; write: { available: boolean }; servers: VoiceServer[] };
function readVoice(data: VoiceConfig): VoiceConfig {
  if (!Array.isArray(data.servers)) throw unreadable("voice settings");
  return data;
}
const message = (e: unknown) => errorText(e);
const ENGINE = { auto: "Automatic", codex: "ChatGPT", local: "Local WhisperType", openrouter: "OpenRouter" };

function Details({ detail }: { detail: string }) {
  return (
    <Disclosure className="min-w-0 text-xs text-muted-foreground">
      <DisclosureSummary>Technical details</DisclosureSummary>
      <p className="select-text [overflow-wrap:anywhere]" dir="auto">{detail}</p>
    </Disclosure>
  );
}

function VoiceProblem({ summary, detail }: { summary: string; detail: string }) {
  return (
    <div className="settings-field-stack">
      <SettingsNotice tone="alert">{summary}</SettingsNotice>
      <Details detail={detail} />
    </div>
  );
}

const FALLBACK_NOTE: Record<Fallback, string> = {
  auto: "Uses the ChatGPT sign-in while Elpis is signed in to ChatGPT, otherwise Local WhisperType.",
  local: "Audio stays on this computer. Uses your installed WhisperType model.",
  codex: "Audio goes to ChatGPT, using Elpis's ChatGPT sign-in.",
  openrouter: "Save a model without a key. Dictation requires a key and sends audio to OpenRouter. Charges apply per use.",
};

/** One engine for every chat, or let each chat choose and keep its existing fallback. */
function WhisperTypeSettings({
  server,
  route,
  refreshing,
  save,
  active,
  refreshKey,
  disabled = false,
}: {
  server: Pick<VoiceServer, "whispertype">;
  route: Route | null;
  refreshing: boolean;
  save: (body: Record<string, unknown>) => Promise<void>;
  active: boolean;
  refreshKey: number;
  disabled?: boolean;
}) {
  const [modeDraft, setModeDraft] = useState<Mode | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [backendDraft, setBackendDraft] = useState<Fallback | null>(null),
    [modelDraft, setModelDraft] = useState<string | null>(null);
  const savedBackend = server.whispertype?.backend ?? "auto",
    savedModel = server.whispertype?.model ?? "";
  const savedMode: Mode = server.whispertype?.everyChat && savedBackend !== "auto" ? savedBackend : "provider";
  const mode = modeDraft ?? savedMode;
  const backend = backendDraft ?? (savedMode === "provider" ? savedBackend : "auto"),
    model = modelDraft ?? savedModel;
  const showModels = mode === "openrouter" || (mode === "provider" && expanded);
  const selected = mode === "provider" ? backend : mode;
  const needsModel = selected === "openrouter" && !model.trim();
  const [models, setModels] = useState<Model[]>([]);
  const [catalogError, setCatalogError] = useState("");
  const [readingModels, setReadingModels] = useState(true);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [saved, setSaved] = useState(false);
  useEffect(() => {
    if (!active || !showModels) return;
    let disposed = false;
    setReadingModels(true);
    setCatalogError("");
    setModels([]);
    api<{ data: Model[] }>(transcriptionCatalog("openrouter"))
      .then(result => {
        if (!Array.isArray(result?.data)) throw unreadable("OpenRouter transcription models");
        if (!disposed) setModels(result.data.filter(isWhisperModel));
      })
      .catch(e => {
        if (!disposed) setCatalogError(message(e));
      })
      .finally(() => { if (!disposed) setReadingModels(false); });
    return () => {
      disposed = true;
    };
  }, [active, refreshKey, showModels]);
  const customModels = [...new Set([server.whispertype?.model, model])].filter(
    (value): value is string => !!value && !models.some(item => item.model === value),
  );
  // The bridge describes the saved route. A different radio or fallback is
  // only a draft, and the model catalog alone cannot confirm transcription.
  const changed = mode !== savedMode || selected !== savedBackend || (selected === "openrouter" && model !== savedModel);
  const mismatch = selected !== "auto" && route?.backend && route.backend !== selected;
  const missingKey = selected === "openrouter" && savedBackend === "openrouter" && requiresProviderKey(route?.reason);
  const configured = !changed && !mismatch && route?.available;
  const status = busy ? "Saving…" : missingKey ? "API key needed" : refreshing ? "Checking…"
    : needsModel ? "Model needed" : changed ? "Not saved" : configured ? "Configured" : "Unavailable";
  const reason = !changed && !route?.available && route?.reason ? plainMessage(route.reason) : "";
  const knownReason = [
    "WhisperType is disabled.", "Sign in to ChatGPT ", "Set up WhisperType ",
    "Choose a transcription engine ", "Set the OpenRouter transcription model ",
  ].some(prefix => reason.startsWith(prefix));
  const provider = mode === "provider" ? `Per chat · ${ENGINE[selected]} fallback` : ENGINE[selected];
  const savedProvider = route?.label || ENGINE[selected];
  const statusHelp = missingKey ? "Add your OpenRouter API key in Models & accounts."
    : changed || refreshing || busy ? provider
    : configured ? (mode === "provider" ? `Per chat · ${savedProvider} fallback` : savedProvider)
    : knownReason ? reason : `Check ${ENGINE[selected]} dictation settings.`;
  const catalogHelp = readingModels ? "Loading Whisper models…"
    : requiresProviderKey(catalogError) ? "Add an API key for this connection. Go to Models & accounts."
    : catalogError ? "Couldn’t load Whisper models. Paste a custom model ID below."
    : !models.length ? "No Whisper models found. Paste a custom model ID below."
    : mode === "openrouter" ? "Used for dictation in every chat." : "Choose Whisper or paste a custom model ID below.";
  const blocked = disabled || busy || refreshing || needsModel;
  const warning = status === "Unavailable" || status === "API key needed" || status === "Model needed";
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    event.stopPropagation();
    if (blocked) return;
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      await save({
        action: "whispertype",
        backend: selected === "auto" ? null : selected,
        model: model.trim() || null,
        ...(mode !== savedMode ? { everyChat: mode !== "provider" } : {}),
      });
      setModeDraft(null);
      setBackendDraft(null);
      setModelDraft(null);
      setSaved(true);
    } catch (e) {
      setModeDraft(null);
      setBackendDraft(null);
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  const modelRow = (
    <>
      <SettingRow
        title="OpenRouter transcription model"
        description={
          <>
            <span id="openrouter-transcription-status" role="status">{catalogHelp}</span>
            {catalogError && !requiresProviderKey(catalogError) && <Details detail={catalogError} />}
          </>
        }
      >
        <OptionSelect
          name="transcriptionModel"
          aria-label="OpenRouter transcription model"
          aria-describedby="openrouter-transcription-status"
          className="settings-choice"
          value={model}
          disabled={disabled || busy || (!models.length && !model)}
          onChange={e => {
            setSaved(false);
            setModelDraft(e.target.value === savedModel ? null : e.target.value);
          }}
        >
          <option value="">Not set</option>
          {customModels.map(value => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
          {models.map(item => (
            <option key={item.model} value={item.model}>
              {item.displayName || item.model}
            </option>
          ))}
        </OptionSelect>
      </SettingRow>
      <Disclosure>
        <DisclosureSummary className="px-4 py-3 text-sm text-muted-foreground">Advanced: custom model</DisclosureSummary>
        <SettingRow title="Model ID">
          <Input
            className="settings-choice"
            aria-label="Custom OpenRouter transcription model"
            placeholder="Paste a model ID"
            value={model}
            onChange={e => {
              setSaved(false);
              setModelDraft(e.target.value === savedModel ? null : e.target.value);
            }}
            maxLength={200}
            disabled={disabled || busy}
          />
        </SettingRow>
      </Disclosure>
    </>
  );
  return (
    <form
      onSubmit={event => {
        void submit(event);
      }}
      aria-label="Transcription settings"
    >
      <SettingRow title="Status" description={
        <>
          {statusHelp}
          {!knownReason && reason && !missingKey && <Details detail={route?.reason ?? reason} />}
        </>
      }>
        <span role="status" className={`settings-badge${status === "Configured" ? " ok" : warning ? " warn" : ""}`}>
          {status}
        </span>
      </SettingRow>
      <SettingRow
        title="Dictate with"
        description={mode === "provider" ? "Use each chat’s provider when available." : FALLBACK_NOTE[mode]}
      >
        <Segmented<Mode>
          label="Dictate with"
          value={mode}
          disabled={disabled || busy}
          options={[
            { value: "codex", label: "ChatGPT" },
            { value: "openrouter", label: "OpenRouter" },
            ...(savedBackend === "local" ? [{ value: "local" as const, label: "Local" }] : []),
            { value: "provider", label: "Per chat" },
          ]}
          onChange={next => {
            setSaved(false);
            setError("");
            if (next !== mode) setExpanded(false);
            setModeDraft(next === savedMode ? null : next);
          }}
        />
      </SettingRow>
      {mode === "openrouter" && modelRow}
      {mode === "provider" && (
        <Disclosure onToggle={event => setExpanded(event.currentTarget.open)}>
          <DisclosureSummary className="cursor-pointer px-4 py-3 text-sm text-muted-foreground">
            Advanced: transcription
          </DisclosureSummary>
          {modelRow}
          <SettingRow title="Fallback transcription" description={FALLBACK_NOTE[backend]}>
            <OptionSelect
              aria-label="Fallback transcription engine"
              className="settings-choice"
              value={backend}
              disabled={disabled || busy}
              onChange={e => {
                setSaved(false);
                setBackendDraft(e.target.value as Fallback);
              }}
            >
              <option value="auto">Automatic</option>
              <option value="local">Local WhisperType</option>
              <option value="codex">ChatGPT sign-in</option>
              <option value="openrouter">OpenRouter</option>
            </OptionSelect>
          </SettingRow>
        </Disclosure>
      )}
      <SettingsActions
        feedback={
          error ? (
            <VoiceProblem summary="Couldn’t save dictation. Check your settings and try again." detail={error} />
          ) : saved ? (
            <SettingsNotice>Transcription settings saved.</SettingsNotice>
          ) : null
        }
      >
        <Button
          type="submit"
          variant="outline"
          aria-label="Save transcription settings"
          disabled={blocked}
        >
          {busy ? "Saving…" : "Save"}
        </Button>
      </SettingsActions>
    </form>
  );
}

type Speaking = { available: boolean; voices?: string[]; voice?: string };
const named = (voice: string) => voice.charAt(0).toUpperCase() + voice.slice(1);

function useActiveSettings(active: boolean, refreshKey: number, load: () => Promise<void>, request: { current: number }) {
  const showing = useRef(active);
  useEffect(() => {
    showing.current = active;
    if (active) void load();
    return () => {
      showing.current = false;
      request.current++;
    };
  }, [active, refreshKey, load, request]);
  return showing;
}

function VoiceChoice({ active, refreshKey }: { active: boolean; refreshKey: number }) {
  const reader = useReadAloudSource(active);
  const [speaking, setSpeaking] = useState<Speaking | null>(null);
  const [pendingVoice, setPendingVoice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [saved, setSaved] = useState(false);
  const request = useRef(0);
  const load = useCallback(async () => {
    const read = ++request.current;
    try {
      const value = await api<Speaking>("/voice");
      if (read === request.current) {
        setSpeaking(value);
        setPendingVoice(null);
        setError("");
      }
    } catch (e) {
      if (read === request.current) setError(message(e));
    }
  }, []);
  const showing = useActiveSettings(active, refreshKey, load, request);
  const separate = !!reader.hasChatGPTReader || reader.voice === "af_ChatGPT";
  async function choose(voice: string) {
    const write = ++request.current;
    setPendingVoice(voice);
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      if (voice === "installed" || voice === "af_jessica" || voice === "af_ChatGPT") {
        await api("/read-aloud/settings", { source: "local", model: null, voice: voice === "installed" ? null : voice });
      } else {
        const value = await api<Speaking>("/voice/choice", separate ? { voice, callsOnly: true } : { voice });
        if (write === request.current) setSpeaking(value);
        else if (showing.current) await load();
      }
      notifyReadingChoice();
      setSaved(true);
    } catch (e) {
      if (write === request.current) setError(message(e));
    } finally {
      setPendingVoice(null);
      setBusy(false);
    }
  }
  const voices = speaking?.available ? (speaking.voices ?? []) : [];
  const installed = reader.localAvailable || (reader.source === "local" && reader.available);
  const local = reader.source === "local";
  const selected = local ? reader.voice ?? "installed"
    : reader.source && reader.source !== "chatgpt" ? "provider"
    : reader.source === "chatgpt" ? reader.voice ?? "" : speaking?.voice ?? "";
  const voiceOptions = voices.map(voice => <option key={voice} value={voice}>{named(voice)}</option>);
  const changingCall = separate && !!pendingVoice && voices.includes(pendingVoice);
  const readingLabel = separate ? "Read Aloud" : "Voice for calls and reading";
  const visible = !!(voices.length || installed || reader.hasJessica || separate);
  const other = selected && !voices.includes(selected) && selected !== "installed" && selected !== "af_jessica";
  return (
    <SettingsGroup title="Voice">
      {separate && voices.length > 0 && (
        <SettingRow title="Voice calls">
          <OptionSelect aria-label="Voice calls" className="settings-choice" disabled={busy}
            value={changingCall ? pendingVoice ?? "" : speaking?.voice ?? ""}
            onChange={e => void choose(e.target.value)}>
            {voiceOptions}
          </OptionSelect>
        </SettingRow>
      )}
      <SettingRow
        title={readingLabel}
        description={separate
          ? selected === "af_ChatGPT" ? "ChatGPT chooses the reading voice. No voice call is started."
            : "Choose ChatGPT to read text with your subscription without starting a call."
          : local || selected === "provider"
            ? `This reader works in every chat, Matilda and Love Spot. Calls use ${speaking?.voice ? named(speaking.voice) : "ChatGPT"}.`
            : speaking && !speaking.available
              ? "Connect ChatGPT under Models & accounts to choose a voice."
              : "ChatGPT streams this voice for calls and Read Aloud in every chat, Matilda and Love Spot."}
      >
        <OptionSelect
          aria-label={readingLabel}
          className="settings-choice"
          value={pendingVoice && !changingCall ? pendingVoice : visible ? selected : ""}
          aria-busy={busy}
          disabled={busy || !visible}
          onChange={e => void choose(e.target.value)}
        >
          {separate && <option value="af_ChatGPT" disabled={!reader.hasChatGPTReader}>ChatGPT</option>}
          {separate && reader.source === "chatgpt" && selected && <option value={selected} disabled>Live Voice</option>}
          {!separate && voiceOptions}
          {(reader.hasJessica || selected === "af_jessica") && (
            <option value="af_jessica" data-hint={separate ? undefined : "Read Aloud only"}>Jessica</option>
          )}
          {(!separate || selected === "installed") && (installed || local) &&
            <option value="installed" data-hint="Read Aloud only">Installed reader</option>}
          {other && selected !== "af_ChatGPT" && !(separate && reader.source === "chatgpt") &&
            <option value={selected} disabled>{reader.voice || reader.source}</option>}
          {(!visible || !selected) && <option value="" disabled>{speaking ? "Unavailable" : "Reading…"}</option>}
        </OptionSelect>
      </SettingRow>
      {reader.reason && <SettingsNotice>{reader.reason}</SettingsNotice>}
      {(busy || error || saved) && (
        <SettingsActions
          feedback={
            busy ? <SettingsNotice>Saving voice…</SettingsNotice> : error ? (
              <VoiceProblem summary="Couldn’t update the voice. Check ChatGPT and try again." detail={error} />
            ) : (
              <SettingsNotice>Voice saved.</SettingsNotice>
            )
          }
        />
      )}
    </SettingsGroup>
  );
}

/** Settings → Voice: the voice chat's voice, then dictation status and route, backed by the whispertype MCP server. */
export function VoiceSettings({
  onOpenMcp,
  active = true,
  refreshKey = 0,
}: {
  onOpenMcp: () => void;
  active?: boolean;
  refreshKey?: number;
}) {
  const [config, setConfig] = useState<VoiceConfig | null>(null);
  const [route, setRoute] = useState<Route | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const request = useRef(0);
  const load = useCallback(async () => {
    const read = ++request.current;
    setError("");
    setLoading(true);
    try {
      const [mcp, status] = await Promise.all([api<VoiceConfig>("/mcp"), api<Route>("/tools/transcription")]);
      const config = readVoice(mcp);
      if (read === request.current) {
        setConfig(config);
        setRoute(status);
      }
    } catch (e) {
      if (read === request.current) setError(message(e));
    } finally {
      if (read === request.current) setLoading(false);
    }
  }, []);
  const showing = useActiveSettings(active, refreshKey, load, request);
  const server = config?.servers.find(item => item.name === "whispertype");
  async function save(body: Record<string, unknown>) {
    const write = ++request.current;
    try {
      const next = readVoice(
        await api<VoiceConfig>("/mcp", { version: config?.version, name: "whispertype", ...body }),
      );
      if (write !== request.current) {
        if (showing.current) await load();
        return;
      }
      setConfig(next);
      setRoute(null);
      // The write already succeeded. A failed follow-up read must not claim
      // the choice was rolled back or display the previous provider's status.
      try {
        const status = await api<Route>("/tools/transcription");
        if (write === request.current) setRoute(status);
      } catch (e) {
        if (write === request.current) setRoute({ available: false, reason: message(e) });
      }
    } catch (e) {
      if (write === request.current && showing.current) void load();
      throw e;
    }
  }
  return (
    <div aria-label="Voice">
      <SettingsHeader title="Voice" description="Voice preferences for this device." />
      {error && <VoiceProblem summary="Couldn’t load voice settings. Reopen Voice to retry." detail={error} />}
      {!config && !error && <SettingsNotice>Reading voice settings…</SettingsNotice>}
      <VoiceChoice active={active} refreshKey={refreshKey} />
      {config && (
        <SettingsGroup title="Dictation">
          {server ? (
            <WhisperTypeSettings
              server={server}
              route={route}
              refreshing={loading}
              active={active}
              refreshKey={refreshKey}
              disabled={!config.write?.available}
              save={save}
            />
          ) : (
            <p className="text-xs text-muted-foreground">
              Dictation uses the whispertype server. Add it under{" "}
              <Button variant="link" className="h-auto p-0 text-xs" onClick={onOpenMcp}>
                MCP servers
              </Button>
              .
            </p>
          )}
        </SettingsGroup>
      )}
    </div>
  );
}
