"use client";

import { useEffect, useState } from "react";
import { api, unreadable } from "@/lib/api";
import { openPrune, pruneOf, pruneSummary, type PruneTarget } from "@/lib/smart-prune";
import { parseDiff } from "@/lib/diff";
import { DiffLines } from "@/components/diff-view";
import { Button } from "@/components/ui/button";
import { Disclosure, DisclosureSummary } from "@/components/ui/disclosure-summary";
import { errorText } from "@/lib/error-text.mts";

export function SmartPruneLine({ value, mediaBase }: { value: unknown; mediaBase?: string }) {
  const prune = pruneOf(value),
    thread = mediaBase?.match(/^\/api\/threads\/([^/]+)\//)?.[1];
  if (!prune) throw unreadable("Smart Prune");
  const summary = pruneSummary(prune);
  return (
    <div className="text-xs text-muted-foreground">
      <Button
        variant="ghost"
        size="sm"
        className="h-auto max-w-full justify-start whitespace-normal px-1 py-1 text-left text-xs font-normal"
        disabled={!thread}
        onClick={() => thread && openPrune({ threadId: decodeURIComponent(thread), prune })}
      >
        {summary}
      </Button>
    </div>
  );
}

export function SmartPruneDetail({ target }: { target: PruneTarget }) {
  const [detail, setDetail] = useState<{ original: string; compact: string | null; diff: string | null } | null>(null),
    [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    setDetail(null);
    setError("");
    const { prune, threadId } = target;
    void api<{ original: unknown; compact: unknown; diff: unknown }>(
      `/threads/${encodeURIComponent(threadId)}/smart-prune/${encodeURIComponent(prune.attemptId)}/${encodeURIComponent(prune.callId)}`,
    )
      .then(value => {
        if (typeof value.original !== "string" || (value.compact !== null && typeof value.compact !== "string") || (value.diff !== null && typeof value.diff !== "string"))
          throw unreadable("Smart Prune evidence");
        if (current) setDetail({ original: value.original, compact: value.compact, diff: value.diff });
      })
      .catch(cause => {
        if (current) setError(errorText(cause));
      });
    return () => {
      current = false;
    };
  }, [target]);
  return (
    <section aria-label="Smart Prune comparison" className="h-full overflow-auto p-4 text-sm">
      <p className="mb-4 text-xs text-muted-foreground">{pruneSummary(target.prune)}</p>
      {error ? (
        <p role="alert">{error}</p>
      ) : !detail ? (
        <p role="status">Loading pruning evidence…</p>
      ) : (
        <SmartPruneOutput original={detail.original} compact={detail.compact} diff={detail.diff} />
      )}
    </section>
  );
}

export function SmartPruneOutput({ original, compact, diff, unavailable = false }: {
  original: string; compact: string | null; diff?: string | null; unavailable?: boolean;
}) {
  const rows = diff ? parseDiff(diff).filter(line => line.kind !== "hunk" && line.kind !== "note") : [];
  const hasComparison = rows.length > 0;
  const compactVisible = !hasComparison && compact !== null;
  const unchangedVisible = !hasComparison && compact === null && !unavailable;
  return <div className="space-y-4">
    {hasComparison ? (
      <section className="min-w-0" aria-label="Removed and admitted text">
        <h3 className="mb-2 font-medium">What Smart Prune removed and admitted</h3>
        <p className="mb-2 text-xs text-muted-foreground"><span className="text-destructive">- removed</span> · <span className="text-success">+ admitted or retained</span></p>
        <div className="overflow-hidden rounded-md border border-border">
          <DiffLines lines={rows} plain admission />
        </div>
      </section>
    ) : compactVisible ? (
      <section className="min-w-0" aria-label="Admitted output">
        <h3 className="mb-2 font-medium">Admitted output</h3>
        <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-success/10 p-3 text-xs text-success">{compact ?? ""}</pre>
        <p className="mt-2 text-xs text-muted-foreground">A line-level comparison is unavailable for this record.</p>
      </section>
    ) : unavailable ? (
      <p className="text-muted-foreground">Committed replacement evidence is unavailable.</p>
    ) : (
      <section className="min-w-0" aria-label="Original output kept unchanged">
        <h3 className="mb-2 font-medium">Original kept unchanged</h3>
        <p className="mb-2 text-xs text-muted-foreground">Smart Prune removed nothing; the main model received the original output.</p>
        <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-success/10 p-3 text-xs text-success">{original}</pre>
      </section>
    )}
    {!unchangedVisible && <Disclosure>
      <DisclosureSummary>Full original output</DisclosureSummary>
      <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 text-xs">{original}</pre>
    </Disclosure>}
    {compact !== null && !compactVisible && <Disclosure>
      <DisclosureSummary>Full admitted output</DisclosureSummary>
      <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 text-xs">{compact}</pre>
    </Disclosure>}
  </div>;
}
