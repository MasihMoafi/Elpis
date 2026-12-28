"use client";

import { BookOpen, Scissors, UsersRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { composerVisibility } from "@/lib/composer-display";
import { useComposerDisplay } from "@/components/use-composer-display";
import { switchLocked, switchRows, useContextSwitches } from "@/components/context-usage";

export const featureIcons = { smartPrune: Scissors, subagents: UsersRound, rag: BookOpen };

/** Elpis's own features under the message box, as the TUI's ledger sits beside its composer: the
 * Smart Prune, Subagents and RAG switches, one click each (the chat accent when on). The Elpis chat has no Subagents
 * switch: it always hands work to worker chats, whatever the switch says (13 Nov, Masih: "here we shouldn't have the
 * subagents option ... because they are on by default"). */
export function ElpisFeatures({ subagents = true }: { subagents?: boolean }) {
  const { state, saving, error, save, retry } = useContextSwitches();
  const visible = composerVisibility(useComposerDisplay());
  const shown = (field: keyof typeof featureIcons) => visible(field) && (subagents || field !== "subagents");
  if (!state) {
    if (!retry || !(shown("smartPrune") || shown("subagents") || shown("rag"))) return null;
    return <Button variant="link" size="sm" onClick={retry}>Retry chat settings</Button>;
  }
  const rows = switchRows(state).filter(row => shown(row.field));
  if (!rows.length) return null;
  return (
    <div role="group" aria-label="Elpis features" className="elpis-features max-w-full">
      {error && <span role="alert" className="basis-full px-2 text-xs text-destructive wrap-anywhere">{error}</span>}
      {rows.map(row => {
        const on = saving === row.field ? !row.on : row.on;
        const Icon = featureIcons[row.field];
        return (
          <Button
            variant="surface"
            data-slot="feature-chip"
            data-composer-control={row.field}
            key={row.field}
            type="button"
            className="feature-chip"
            aria-label={row.label}
            aria-pressed={on}
            disabled={switchLocked(state, saving, row.field)}
            title={`${row.label}: ${error || (!state.write.available && state.write.reason) || (saving === row.field ? row.saving : row.detail)}`}
            onClick={() => void save(row.field, !row.on)}
          >
            <i className="feature-dot" aria-hidden="true" />
            <Icon data-control-icon="" aria-hidden="true" />
            <span data-control-label="">{row.label}</span>
          </Button>
        );
      })}
    </div>
  );
}
