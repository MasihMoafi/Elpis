"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { api, unreadable } from "@/lib/api";
import { SettingRow, SettingsEmpty, SettingsGroup, SettingsHeader, SettingsNotice } from "@/components/settings/rows";
import { errorText } from "@/lib/error-text.mts";

type Source = { id: string; name: string; chats: number; unavailable?: string };
type Listing = { days: number; atATime: number; sources: Source[] };
type Result = { imported: number; skipped: string[]; warnings?: string[] };
type ImportState = { pending: Source } | { error: string } | { source: string; result: Result };
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

// Use the same change for the expected batch and the actual result. A refusal drops the preview.
function afterImport(listing: Listing, id: string, count: number): Listing {
  return {
    ...listing,
    sources: listing.sources.map(source => source.id === id
      ? { ...source, chats: Math.max(0, source.chats - count) }
      : source),
  };
}

/** `active`: the page is on screen. Settings keeps a visited page mounted while hidden, so the counts are read again each time it shows. */
export function ImportSettings({ active = true, onImported }: { active?: boolean; onImported?: () => void }) {
  const [listing, setListing] = useState<Listing | null>(null),
    [scanError, setScanError] = useState(""),
    [attempt, setAttempt] = useState<ImportState | null>(null);
  const pending = attempt && "pending" in attempt ? attempt.pending : null;
  const preview = listing && pending ? afterImport(listing, pending.id, listing.atATime) : listing;
  const sources = preview?.sources.filter(source => source.chats > 0 || source.unavailable);

  // A scan started before a click must not overwrite the batch or its result.
  useEffect(() => {
    if (!active || pending) return;
    const controller = new AbortController();
    const { signal } = controller;
    void api<Listing>("/import-chats", undefined, signal).then(data => {
      if (!Array.isArray(data?.sources)) throw unreadable("the chats to import");
      if (signal.aborted) return;
      setListing(data);
      setScanError("");
    }).catch(cause => {
      if (!signal.aborted) setScanError(errorText(cause));
    });
    return () => controller.abort();
  }, [active, pending]);

  async function run(source: Source) {
    const { id, name } = source;
    setAttempt({ pending: source });
    setScanError("");
    try {
      const result = await api<Result>("/import-chats", { source: id });
      if (!Number.isSafeInteger(result?.imported) || result.imported < 0) throw unreadable("the import result");
      setAttempt({ source: name, result });
      if (result.imported) {
        setListing(current => current && afterImport(current, id, result.imported));
        onImported?.();
      }
    } catch (cause) {
      setAttempt({ error: `${name}: ${errorText(cause)}` });
    }
  }
  return (
    <>
      <SettingsHeader
        title="Import chats"
        description="Import from Claude Code, Codex or fx without changing the originals. fx imports text only, not images or tool logs."
      />
      {/* The page never waits silently (Settings spec S5): it says what it is reading, or that nothing was found. */}
      {!listing && !scanError && <SettingsNotice>Reading your Claude Code, Codex and fx chats…</SettingsNotice>}
      {listing && sources?.length === 0 && !pending && (
        <SettingsEmpty title="No chats to import">{`No new chats from the last ${listing.days} days.`}</SettingsEmpty>
      )}
      {listing && sources && sources.length > 0 && (
        <SettingsGroup>
          {sources.map(source => {
            const batch = Math.min(source.chats, listing.atATime);
            const limit = source.chats > batch ? `; ${batch} at a time` : "";
            return (
              <SettingRow
                key={source.id}
                title={source.name}
                description={source.unavailable ?? `${plural(source.chats, "chat")} from the last ${listing.days} days${limit}.`}
              >
                <Button
                  variant="outline"
                  aria-label={`Import ${source.name} chats`}
                  disabled={!!pending || !batch}
                  onClick={() => void run(source)}
                >
                  {batch ? `Import ${batch}` : "Import"}
                </Button>
              </SettingRow>
            );
          })}
        </SettingsGroup>
      )}
      {pending && <SettingsNotice>{`Importing from ${pending.name}…`}</SettingsNotice>}
      {attempt && "error" in attempt && <SettingsNotice tone="alert">{attempt.error}</SettingsNotice>}
      {scanError && <SettingsNotice tone="alert">{scanError}</SettingsNotice>}
      {attempt && "result" in attempt && <ImportResult source={attempt.source} result={attempt.result} />}
    </>
  );
}

function ImportResult({ source, result }: { source: string; result: Result }) {
  const { imported, skipped = [], warnings = [] } = result;
  return (
    <SettingsNotice tone={imported || !skipped.length ? "status" : "alert"}>
      {`Imported ${plural(imported, "chat")} from ${source}.`}
      {skipped.length ? ` ${skipped.length} skipped: ${skipped[0]}` : null}
      {warnings.length ? ` ${warnings[0]}` : null}
    </SettingsNotice>
  );
}
