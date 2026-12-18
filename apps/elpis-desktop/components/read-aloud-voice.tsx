"use client";

import { useEffect, useState } from "react";
import { OptionSelect } from "@/components/ui/option-select";
import { useReadAloudSource } from "./read-aloud-text";
import { api } from "@/lib/api";
import { errorText } from "@/lib/error-text.mts";

/** Every picker writes the same bridge preference. Calls have a separate voice. */
export function ReadAloudVoice({ voices, active = true }: { voices?: string[]; active?: boolean }) {
  const reader = useReadAloudSource(active);
  const [catalog, setCatalog] = useState<string[]>([]);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!active || voices || !reader.source) return;
    const controller = new AbortController();
    void api<{ available: boolean; voices?: string[] }>("/voice", undefined, controller.signal)
      .then(result => { if (!controller.signal.aborted) setCatalog(result.available ? result.voices ?? [] : []); })
      .catch(() => { if (!controller.signal.aborted) setCatalog([]); });
    return () => controller.abort();
  }, [active, voices, reader.source]);

  if (!reader.source) return null;
  const options: string[] = (voices ?? catalog).filter(name => name === "sol" || name === "juniper");
  const selected = reader.source === "chatgpt" ? reader.voice ?? ""
    : reader.source === "local" ? reader.voice ?? "installed" : "provider";
  const jessica = reader.hasJessica || selected === "af_jessica";
  if (!options.length && !jessica && selected === "installed") return null;
  async function choose(value: string) {
    setPending(value);
    setError("");
    try {
      const source = options.includes(value) ? "chatgpt" : "local";
      await api("/read-aloud/settings", { source, model: null, voice: value === "installed" ? null : value });
      window.dispatchEvent(new Event("elpis-read-aloud-settings"));
      if (typeof window.BroadcastChannel === "function") {
        const channel = new BroadcastChannel("elpis-read-aloud-settings");
        channel.postMessage("changed");
        channel.close();
      }
    } catch (cause) {
      setError(errorText(cause, "Couldn’t save the reading voice."));
    } finally { setPending(null); }
  }
  return (
    <>
      <OptionSelect aria-label="Read aloud voice" title="Read aloud in all chats" className="settings-choice"
        value={pending ?? selected} disabled={pending !== null} aria-busy={pending !== null}
        onChange={event => void choose(event.target.value)}>
        {options.map(name => <option key={name} value={name} data-hint="ChatGPT">{name === "sol" ? "Sol" : "Juniper"}</option>)}
        {jessica && <option value="af_jessica" data-hint="Installed reader">Jessica</option>}
        <option value="installed">Installed reader{reader.streaming ? " · Streaming" : ""}</option>
        {!options.includes(selected) && selected !== "installed" && selected !== "af_jessica" && (
          <option value={selected} disabled>{reader.voice || reader.source}</option>
        )}
      </OptionSelect>
      {(error || reader.reason) && <span role="alert" className="text-xs text-destructive">{error || reader.reason}</span>}
    </>
  );
}
