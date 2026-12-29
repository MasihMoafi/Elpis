"use client";

import { useEffect, useRef, useState } from "react";
import { ChatIcon, CloseIcon } from "@/components/elpis-icons";
import { Button } from "@/components/ui/button";
import { OptionSelect } from "@/components/ui/option-select";
import { Disclosure, DisclosureSummary } from "@/components/ui/disclosure-summary";
import { api } from "@/lib/api";
import { agentColor } from "@/lib/canvas";
import { ExchangeDetails } from "@/components/roadmap-connections";
import type { Exchange } from "@/bridge/roadmap-messages.mts";
import type { SiblingDetail } from "@/bridge/sibling-messages.mts";

type Person = { id: string; name: string; task: string };
type Pair = { key: string; left: Person; right: Person; parent: string; count: number };
export type Selection = { key: string; direction: string };

export const pairKey = (from: string, to: string) => JSON.stringify([from, to].sort());

// The same pair can have many deliveries in both directions. Keep its orientation stable on refresh.
export function siblingPairs(messages: Exchange[], visible: Map<string, string>) {
  const groups = new Map<string, Pair>();
  for (const { from, to, sibling } of messages) {
    if (!sibling || !visible.has(from) || !visible.has(to)) continue;
    const key = pairKey(from, to);
    const group = groups.get(key);
    if (group) { group.count++; continue; }
    const a = { id: from, name: sibling.sender, task: visible.get(from)! };
    const b = { id: to, name: sibling.recipient, task: visible.get(to)! };
    const [left, right] = a.name.localeCompare(b.name) < 0 || (a.name === b.name && a.id < b.id) ? [a, b] : [b, a];
    groups.set(key, { key, left, right, parent: sibling.parentName, count: 1 });
  }
  return [...groups.values()];
}

const stamp = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const date = (at: number) => new Date(at).toLocaleDateString(undefined, { dateStyle: "medium" });

export function SiblingMessages({ pairs, pair, selection, select, close, open, earlier, messages }: {
  messages: Exchange[]; pairs: Pair[]; pair: Pair; selection: Selection; select: (next: Selection) => void; close: () => void;
  open: (id: string) => void; earlier: React.ReactNode;
}) {
  const section = useRef<HTMLElement>(null);
  const { left, right, count } = pair;
  const [detail, setDetail] = useState<SiblingDetail>();
  const [error, setError] = useState(false);
  const [retry, refresh] = useState(0);
  useEffect(() => { section.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    const controller = new AbortController();
    const url = "/workflows/sibling-messages?" + new URLSearchParams({ from: left.id, to: right.id });
    setError(false);
    void api<SiblingDetail>(url, undefined, controller.signal).then(result => {
      if (!controller.signal.aborted) setDetail(result);
    }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [left.id, right.id, count, retry]);

  const otherMessages = messages.filter(m => !m.sibling && pairKey(m.from, m.to) === pair.key);
  const all = detail?.messages ?? [];
  const visible = all.filter(m => !selection.direction || m.from === selection.direction);
  const name = (id: string) => id === left.id ? left.name : right.name;
  const by = (id: string) => all.filter(m => m.from === id).length;
  const reports = detail?.reports ?? [];
  const first = all[0], last = all.at(-1);
  const direction = (person: Person, other: Person) => {
    const active = selection.direction === person.id;
    return <Button size="sm" variant={active ? "default" : "outline"} aria-pressed={active}
      disabled={!by(person.id)} onClick={() => select({ key: pair.key, direction: active ? "" : person.id })}
      aria-label={`Messages from ${person.name} to ${other.name}`}>
      {person === right && <span aria-hidden="true">←</span>}{by(person.id)}{person === left && <span aria-hidden="true">→</span>}
    </Button>;
  };
  const chat = (person: Person) => (
    <Button size="content" variant="outline" className="min-w-0 flex-col gap-1 px-2 py-3 [overflow-wrap:anywhere]"
      style={{ borderInlineStart: "3px solid " + agentColor("thread:" + person.id) }}
      aria-label={"Open chat with " + person.name} onClick={() => open(person.id)}>
      <strong className="text-base">{person.name}</strong>
      {person.task !== person.name && <span className="line-clamp-2 text-sm" dir="auto">{person.task}</span>}
      <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><ChatIcon aria-hidden="true" />Open chat</span>
    </Button>
  );
  return <section ref={section} tabIndex={-1} aria-label="Sibling messages"
    className="absolute inset-0 z-30 flex min-h-0 flex-col bg-background outline-none"
    onKeyDown={event => {
      if (event.key === "Escape" && !event.defaultPrevented && event.currentTarget.contains(event.target as Node)) {
        event.stopPropagation(); close();
      }
    }}>
    <div className="flex flex-wrap items-center gap-2 border-b border-border bg-card px-4 py-2">
      <strong className="mr-auto text-sm">Sibling messages</strong>
      {pairs.length > 1 && <OptionSelect aria-label="Agent pair" size="sm" className="max-w-64" value={pair.key}
        onChange={event => select({ key: event.target.value, direction: "" })}>
        {pairs.map(p => <option key={p.key} value={p.key}>{p.left.name} ↔ {p.right.name} · {p.count}</option>)}
      </OptionSelect>}
      {earlier}
      <Button size="icon-sm" variant="ghost" aria-label="Back to Map" title="Back to Map" onClick={close}><CloseIcon /></Button>
    </div>
    <div className="@container min-h-0 flex-1 overflow-auto" data-select-all-scope="">
      <div className="mx-auto max-w-5xl space-y-4 p-4 @2xl:p-6">
        <div className="hud-cut border border-border bg-card px-3 py-3">
          <div className="text-center text-sm text-muted-foreground [overflow-wrap:anywhere]">Shared parent · {pair.parent}</div>
          <div className="mx-auto grid max-w-2xl grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 py-3 @xl:gap-5">
            {chat(left)}
            <div className="flex flex-col items-stretch gap-1">{direction(left, right)}{direction(right, left)}</div>
            {chat(right)}
          </div>
          {first && last && <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
            <span>{date(first.sent)}{date(first.sent) !== date(last.sent) && " – " + date(last.sent)}</span>
            <span>{all.filter(m => m.delivered !== undefined).length} of {all.length} delivered</span>
            {selection.direction && <Button variant="link" size="sm" onClick={() => {
              section.current?.focus({ preventScroll: true });
              select({ key: pair.key, direction: "" });
            }}>Show both directions</Button>}
          </div>}
        </div>
        {error ? <div role="alert">Could not read the exchange. <Button variant="outline" size="sm" onClick={() => refresh(n => n + 1)}>Retry</Button></div>
          : !detail ? <p role="status">Reading both agents’ records…</p>
            : !all.length ? <p role="status">This pair is no longer available.</p>
              : <div className="grid gap-4 @3xl:grid-cols-2 @3xl:gap-y-2">
          <section aria-label="Delivery history" className="grid min-w-0 gap-2 @3xl:row-span-2 @3xl:grid-rows-subgrid">
            <div className="space-y-2">
              <h3 className="text-base font-semibold">Delivery history</h3>
              {visible.some(m => m.encrypted) && <p className="text-sm text-muted-foreground">Encrypted messages show delivery times only.</p>}
            </div>
            <div className="min-w-0 space-y-2">
              <ol className="hud-cut divide-y divide-border border border-border bg-card">
                {visible.map(m => <li key={JSON.stringify([m.from, m.item])} className="text-sm">
                  <Disclosure>
                    <DisclosureSummary className="cursor-pointer gap-2 px-3 py-2 focus-visible:-outline-offset-2">
                      <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
                        <strong className="min-w-0 [overflow-wrap:anywhere]">{name(m.from)} → {m.from === left.id ? right.name : left.name}</strong>
                        <span className="text-xs tabular-nums text-muted-foreground" title={new Date(m.sent).toLocaleString()}>
                          {stamp(m.sent)} · {m.delivered === undefined ? "Unconfirmed" : "Delivered " + stamp(m.delivered)}
                        </span>
                      </span>
                    </DisclosureSummary>
                    <p dir="auto" className="whitespace-pre-wrap px-3 pb-2 [overflow-wrap:anywhere]">
                      {m.encrypted ? "This message is encrypted. Its text is unavailable." : m.text || "No matching message text was saved."}
                    </p>
                  </Disclosure>
                </li>)}
              </ol>
              {otherMessages.length > 0 && <Disclosure><DisclosureSummary>Other recorded messages · {otherMessages.length}</DisclosureSummary>
                <ExchangeDetails messages={otherMessages} name={name} open={open} /></Disclosure>}
            </div>
          </section>
          <section aria-label="Work reports" className="grid min-w-0 gap-2 @3xl:row-span-2 @3xl:grid-rows-subgrid">
            <div className="space-y-2">
              <h3 className="text-base font-semibold">Work reports</h3>
              <p className="text-sm text-muted-foreground">Updates from each chat in the same turns.</p>
            </div>
            <div className="min-w-0 space-y-2">
              {!reports.length && <p>No work reports were saved for these turns.</p>}
              {reports.map(report => <article key={report.author + report.item} className="hud-cut space-y-2 border border-border bg-card p-3">
                <div className="flex flex-wrap items-center justify-between gap-1 text-sm">
                  <strong className="text-primary [overflow-wrap:anywhere]">{name(report.author)}</strong>
                  <time className="tabular-nums text-muted-foreground" dateTime={new Date(report.at).toISOString()}>{stamp(report.at)}</time>
                </div>
                {report.text.length > 480 ? <Disclosure><DisclosureSummary>Read full report</DisclosureSummary>
                  <p dir="auto" className="whitespace-pre-wrap [overflow-wrap:anywhere]">{report.text}</p></Disclosure>
                  : <p dir="auto" className="whitespace-pre-wrap [overflow-wrap:anywhere]">{report.text}</p>}
              </article>)}
            </div>
          </section>
        </div>}
      </div>
    </div>
  </section>;
}
