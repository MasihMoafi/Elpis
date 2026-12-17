"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { editable, reloadSettings, saveOptions, type ElpisSettings } from "@/lib/settings-store";
import { SaveFeedback, SettingRow, SettingsActions, SettingsGroup, SettingsNotice } from "./rows";
import { useSaver } from "./use-saver";

export function SubagentLimit({ settings }: { settings: ElpisSettings }) {
  const saved = settings.options?.subagentLimit ?? null;
  const fallback = settings.agents?.chatDefault;
  const [draft, setDraft] = useState<string | null>(null);
  const saver = useSaver();
  const value = draft ?? String(saved ?? "");
  const count = Number(value);
  const valid = /^[0-9]+$/.test(value) && Number.isSafeInteger(count) && count > 0 && count < Number.MAX_SAFE_INTEGER;
  const writable = editable(settings);
  const busy = saver.pending !== null;
  const save = (limit: number | null) => void saver.run(
    "limit",
    async () => {
      const updated = await saveOptions(settings, { subagentLimit: limit });
      if (limit !== null && updated.options?.subagentLimit !== limit)
        throw new Error("Another configuration overrides this limit. Reload settings to see the active value.");
      setDraft(null);
    },
    "Saved. Running helpers can finish.",
  );
  return (
    <SettingsGroup title="Subagents">
      <SettingRow
        title="Parallel subagents"
        description={fallback === undefined ? "Helpers at once, excluding the main chat."
          : `The engine allows ${fallback} helpers by default. The main chat is separate.`}
      >
        <Input
          type="number"
          className="w-32 max-w-full"
          min={1}
          step={1}
          placeholder={String(fallback ?? "Engine default")}
          aria-label="Parallel subagents"
          aria-invalid={draft !== null && !valid}
          value={value}
          disabled={!writable || busy}
          onChange={event => {
            saver.clear();
            setDraft(event.target.value);
          }}
          onKeyDown={event => {
            if (event.key === "Enter" && valid && count !== saved && !busy) {
              event.preventDefault();
              save(count);
            }
          }}
        />
      </SettingRow>
      {writable ? (
        <SettingsActions feedback={
          draft !== null && !valid ? (
            <SettingsNotice tone="alert">Enter a whole number greater than zero.</SettingsNotice>
          ) : (
            <SaveFeedback outcome={saver.outcome} onReload={() => void saver.run(
              "reload", async () => { await reloadSettings(); setDraft(null); }, "Settings reloaded.",
            )} />
          )
        }>
          {saved !== null && (
            <Button variant="ghost" disabled={busy} onClick={() => save(null)}>
              {fallback === undefined ? "Use engine default" : `Use default (${fallback})`}
            </Button>
          )}
          <Button
            aria-label="Save subagent limit"
            disabled={busy || !valid || count === saved}
            onClick={() => save(count)}
          >
            {saver.pending === "limit" ? "Saving…" : "Save"}
          </Button>
        </SettingsActions>
      ) : <SettingsNotice>{settings.write.reason}</SettingsNotice>}
    </SettingsGroup>
  );
}
