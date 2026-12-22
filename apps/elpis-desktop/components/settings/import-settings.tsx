"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { api, unreadable } from "@/lib/api";
import { SettingRow, SettingsEmpty, SettingsGroup, SettingsHeader, SettingsNotice } from "@/components/settings/rows";
import { errorText } from "@/lib/error-text.mts";

type Listing = { days: number; atATime: number; sources: { id: string; name: string; chats: number; unavailable?: string }[] };
type Outcome = { source: string; imported: number; skipped: string[]; warnings?: string[] };
const message = (cause: unknown) => errorText(cause);
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** `active`: the page is on screen. Settings keeps a visited page mounted while hidden, so the counts are read again each time it shows. */
export function ImportSettings({ active = true, onImported }: { active?: boolean; onImported?: () => void }) {
  const [listing, setListing] = useState<Listing | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(""),
    [outcome, setOutcome] = useState<Outcome | null>(null);
  const load = useCallback(async () => {
    try {
      const data = await api<Listing>("/import-chats");
      if (!Array.isArray(data.sources)) throw unreadable("the chats to import");
      setListing(data);
      setError("");
    } catch (cause) {
      setError(message(cause));
    }
  }, []);
  useEffect(() => {
    if (active) void load();
  }, [active, load]);
  async function run(id: string, name: string) {
    setBusy(id);
    setOutcome(null);
    setError("");
    try {
      const result = await api<{ imported: number; skipped: string[]; warnings?: string[] }>("/import-chats", { source: id });
      setOutcome({ source: name, imported: result.imported, skipped: result.skipped ?? [], warnings: result.warnings ?? [] });
      if (result.imported) onImported?.();
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy("");
      await load();
    }
  }
  return (
    <>
      <SettingsHeader
        title="Import chats"
        description="Bring your Claude Code and Codex chats over as Elpis chats. For fx, import saved text only, without images or tool logs. Originals stay on this device unchanged."
      />
      {error && <SettingsNotice tone="alert">{error}</SettingsNotice>}
      {/* The page never waits silently (Settings spec S5): it says what it is reading, or that nothing was found. */}
      {!listing && !error && <SettingsNotice>Reading your Claude Code, Codex and fx chats…</SettingsNotice>}
      {listing && listing.sources.length === 0 && (
        <SettingsEmpty title="No chats to import">No Claude Code, Codex or fx chats were found on this computer.</SettingsEmpty>
      )}
      {listing && listing.sources.length > 0 && (
        <SettingsGroup>
          {listing.sources.map(source => (
            <SettingRow
              key={source.id}
              title={source.name}
              description={
                source.unavailable ?? (source.chats
                  ? `${plural(source.chats, "chat")} from the last ${listing.days} days${source.chats > listing.atATime ? `; ${listing.atATime} at a time` : ""}.`
                  : `No chats from the last ${listing.days} days.`)
              }
            >
              <Button
                variant="outline"
                aria-label={`Import ${source.name} chats`}
                disabled={!!busy || !source.chats}
                onClick={() => void run(source.id, source.name)}
              >
                {busy === source.id
                  ? "Importing…"
                  : source.chats
                    ? `Import ${Math.min(source.chats, listing.atATime)}`
                    : "Import"}
              </Button>
            </SettingRow>
          ))}
        </SettingsGroup>
      )}
      {outcome && (
        <SettingsNotice tone={outcome.imported || !outcome.skipped.length ? "status" : "alert"}>
          {`Imported ${plural(outcome.imported, "chat")} from ${outcome.source}.${outcome.skipped.length ? ` ${outcome.skipped.length} skipped: ${outcome.skipped[0]}` : ""}`}
          {outcome.warnings?.length ? ` ${outcome.warnings[0]}` : null}
        </SettingsNotice>
      )}
    </>
  );
}
