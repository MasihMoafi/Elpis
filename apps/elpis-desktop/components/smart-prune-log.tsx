"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronRight, RefreshCw } from "lucide-react";
import { Disclosure, DisclosureSummary } from "@/components/ui/disclosure-summary";
import { ObservabilityStatus } from "@/components/observability-status";
import { Button } from "@/components/ui/button";
import { SettingsEmpty } from "@/components/settings/rows";
import { PruneActions, SmartPruneOutput, dismissPrune } from "@/components/smart-prune";
import { api } from "@/lib/api";
import { errorText } from "@/lib/error-text.mts";
import type { SmartPruneLogListResponse, SmartPruneLogRecord, SmartPruneLogSummary } from "@/lib/smart-prune";

const count = (value: number | null) => value === null ? "Unavailable" : value.toLocaleString();

function Tokens({ record }: { record: SmartPruneLogSummary }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
      <span>
        {count(record.estimatedSourceTokens)} → {count(record.estimatedAdmittedTokens)} estimated tokens ·{" "}
        {record.estimatedSavedTokens === null ? "Savings unavailable" : `${count(record.estimatedSavedTokens)} saved`}
      </span>
      {record.estimatedSourceTokens !== null && record.estimatedSourceTokens > 0 && record.estimatedAdmittedTokens !== null && (
        <meter className="h-2 w-full max-w-48 accent-primary" aria-label="Estimated tokens retained"
          min={0} max={Math.max(record.estimatedSourceTokens, record.estimatedAdmittedTokens)} value={record.estimatedAdmittedTokens} />
      )}
    </div>
  );
}

// During a handover the earlier engine can still return unsuccessful attempts.
function savedTokens(row: SmartPruneLogSummary) {
  const { estimatedSourceTokens: before, estimatedAdmittedTokens: after, estimatedSavedTokens: saved } = row;
  return before !== null && after !== null && after >= 0 && after < before && saved !== null && saved > 0;
}

export function SmartPruneLog() {
  const [page, setPage] = useState<SmartPruneLogListResponse | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const listButtons = useRef(new Map<string, HTMLButtonElement>());
  const restoreKey = useRef<string | null>(null);
  const [selected, setSelected] = useState<SmartPruneLogSummary | null>(null);
  const [record, setRecord] = useState<SmartPruneLogRecord | null>(null);
  const [detailError, setDetailError] = useState("");
  const [detailRevision, setDetailRevision] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    setLoading(true);
    setError("");
    void api<SmartPruneLogListResponse>(`/smart-prune${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`, undefined, abort.signal)
      .then(value => {
        if (abort.signal.aborted) return;
        const data = value.data.filter(savedTokens);
        setPage(previous => ({ ...value, data: cursor ? [...(previous?.data ?? []), ...data] : data }));
      })
      .catch(cause => { if (!abort.signal.aborted) setError(errorText(cause)); })
      .finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [cursor, revision]);
  useEffect(() => {
    const abort = new AbortController();
    setRecord(null);
    setDetailError("");
    if (selected) void api<{ record: SmartPruneLogRecord }>(
      `/smart-prune/${encodeURIComponent(selected.threadId)}/${encodeURIComponent(selected.attemptId)}`, undefined, abort.signal,
    ).then(value => {
      if (!abort.signal.aborted) setRecord(value.record);
    }).catch(cause => { if (!abort.signal.aborted) setDetailError(errorText(cause)); });
    return () => abort.abort();
  }, [selected, detailRevision]);
  const closeDetail = () => {
    if (selected) restoreKey.current = JSON.stringify([selected.threadId, selected.attemptId]);
    setSelected(null);
  };
  useEffect(() => {
    if (selected || !restoreKey.current) return;
    listButtons.current.get(restoreKey.current)?.focus();
    restoreKey.current = null;
  }, [selected]);
  const refresh = () => { setCursor(null); setRevision(value => value + 1); };
  const current = record?.threadId === selected?.threadId && record?.attemptId === selected?.attemptId ? record : null;
  if (!selected && loading && !page) return <ObservabilityStatus>Loading prune history…</ObservabilityStatus>;
  return (
    <section className="page-scroll prune-history text-sm" aria-label="Smart Prune history" tabIndex={-1}
      onKeyDown={event => selected && dismissPrune(event, closeDetail)}>
      {selected && <PruneActions label="Back to prune history" close={closeDetail} report={current ? {
        title: current.chatTitle || "Pruning report",
        summary: [current.timestamp, current.model,
          current.estimatedSavedTokens === null ? "Savings unavailable" : count(current.estimatedSavedTokens) + " estimated tokens saved",
          current.note].filter(Boolean).join(" · "),
        tools: current.items.map(item => ({
          title: item.description || item.callId, summary: [item.decision, item.kept && "Kept: " + item.kept].filter(Boolean).join(" · "),
          original: item.original, compact: item.compact, diff: item.diff,
        })),
      } : null} />}
      <div className="settings-group-heading">
        <h2>{selected ? selected.chatTitle || selected.threadId : "All chats"}</h2>
        {!selected && (
          <Button variant="ghost" size="sm" aria-label="Refresh prune history" disabled={loading} onClick={refresh}>
            <RefreshCw /> Refresh
          </Button>
        )}
      </div>
      {selected ? (
        detailError ? <p role="alert">{detailError} <Button variant="ghost" onClick={() => setDetailRevision(value => value + 1)}>Retry</Button></p>
          : !current ? <ObservabilityStatus>Loading pruning evidence…</ObservabilityStatus>
            : <div className="space-y-4">
              <p>{current.timestamp} · {current.model} · {current.reasoningEffort}{current.turnNumber !== null ? ` · Turn ${current.turnNumber}` : ""}</p>
              <Tokens record={current} />
              {current.note && <p className="text-muted-foreground">{current.note}</p>}
              {current.items.map((item, index) => <Disclosure key={item.callId} open={index === 0} className="space-y-2 border-t border-border pt-4">
                <DisclosureSummary>{item.description || item.callId}</DisclosureSummary>
                <p className="text-xs text-muted-foreground">{item.decision}{item.kept ? ` · Kept: ${item.kept}` : ""}</p>
                {current.estimatedSavedTokens !== null && <p className="text-xs text-muted-foreground">
                  {count(item.estimatedSourceTokens)} → {count(item.estimatedAdmittedTokens)} estimated tokens
                </p>}
                <SmartPruneOutput original={item.original} compact={item.compact} diff={item.diff} unavailable={current.estimatedSavedTokens === null} />
              </Disclosure>)}
              {!current.items.length && <p>No tool-output comparison was recorded for this attempt.</p>}
            </div>
      ) : (
        <>
          {error && <p role="alert">{error} <Button variant="ghost" onClick={() => setRevision(value => value + 1)}>Retry</Button></p>}
          {!!page?.unreadable && <p className="mb-4 text-muted-foreground">
            {page.unreadable} saved {page.unreadable === 1 ? "record could" : "records could"} not be read. The list is incomplete.
          </p>}
          {!loading && !error && !page?.data.length && !page?.nextCursor && (
            <SettingsEmpty title="No token savings recorded yet.">
              When Smart Prune reduces a tool result, you can compare the original and shorter versions here.
            </SettingsEmpty>
          )}
          <div className="divide-y divide-border">
            {page?.data.map(row => <Button key={`${row.threadId}:${row.attemptId}`} variant="ghost"
              ref={node => { const key = JSON.stringify([row.threadId, row.attemptId]); if (node) listButtons.current.set(key, node); else listButtons.current.delete(key); }}
              className="h-auto w-full justify-start whitespace-normal p-3 text-left" onClick={() => setSelected(row)}>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="break-words">{row.chatTitle || row.threadId}</span>
                <span className="text-xs font-normal text-muted-foreground">{row.timestamp} · {row.model}{row.turnNumber !== null ? ` · Turn ${row.turnNumber}` : ""}</span>
                <Tokens record={row} />
                {row.note && <span className="text-xs font-normal text-muted-foreground">{row.note}</span>}
              </div>
              <ChevronRight className="text-muted-foreground" aria-hidden="true" />
            </Button>)}
          </div>
          {loading ? <ObservabilityStatus>Loading prune history…</ObservabilityStatus> : page?.nextCursor && !error && (
            <Button variant="ghost" onClick={() => setCursor(page.nextCursor)}>Load earlier savings</Button>
          )}
        </>
      )}
    </section>
  );
}
