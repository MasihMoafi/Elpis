"use client";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, ChevronLeft, ChevronRight, X } from "lucide-react";
import { ChatIcon } from "@/components/elpis-icons";
import { Disclosure, DisclosureSummary } from "@/components/ui/disclosure-summary";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import type { Connection } from "@/lib/roadmap";
import type { Exchange, MessagePage } from "@/bridge/roadmap-messages.mts";

export function useExchanges() {
  const [messages, setMessages] = useState<Exchange[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [before, setBefore] = useState<number | null>();
  const [error, setError] = useState("");
  const [older, setOlder] = useState(false);
  async function read(signal?: AbortSignal, cursor?: number) {
    try {
      const page = await api<MessagePage>("/workflows/messages" + (cursor ? "?before=" + cursor : ""), undefined, signal);
      if (signal?.aborted || !Array.isArray(page.messages)) return;
      setMessages(previous => {
        const byId = new Map([...previous, ...page.messages].map(m => [messageId(m), m]));
        const next = [...byId.values()].sort((a, b) => b.at - a.at);
        return JSON.stringify(previous) === JSON.stringify(next) ? previous : next;
      });
      setLoaded(true);
      setBefore(value => cursor || value === undefined ? page.before : value);
      setError("");
    } catch { if (!signal?.aborted) setError("Message history could not be refreshed."); }
  }
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      if (!document.hidden) await read(controller.signal);
      if (!controller.signal.aborted) timer = setTimeout(() => { void refresh(); }, 5000);
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, []);
  return { messages, error, loaded, earlier: before ? (
    <Button size="sm" variant="ghost" disabled={older} onClick={() => {
      setOlder(true); void read(undefined, before).finally(() => setOlder(false));
    }}>{older ? "Reading history…" : "Load earlier messages"}</Button>
  ) : null };
}

type People = { name: (id: string) => string; open: (id: string) => void };
const stamp = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" });

export function ExchangeDetails({ messages, name, open }: People & { messages: Exchange[] }) {
  return <ol className="divide-y divide-border">
    {messages.map(m => <li key={messageId(m)} className="space-y-2 py-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <strong className="text-primary">{name(m.from)}</strong><ArrowRight size={14} aria-label="to" /><strong>{name(m.to)}</strong>
        <time dateTime={new Date(m.at).toISOString()}>{stamp(m.at)}</time>
      </div>
      <p className="whitespace-pre-wrap [overflow-wrap:anywhere]" dir="auto">{m.text}</p>
      <p className="text-sm text-muted-foreground">
        {m.source === "inbox"
          ? (m.opened ? "Opened by recipient" : "In recipient inbox")
          : m.receipt ? "Recorded in recipient chat" : "Sent · Receipt unconfirmed"}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => open(m.from)}>Open source chat</Button>
        <Button size="sm" variant="ghost" onClick={() => open(m.to)}>Open recipient</Button>
      </div>
      <Disclosure>
        <DisclosureSummary>Message source</DisclosureSummary>
        <div className="break-all text-xs text-muted-foreground">{m.source} · {m.turn && m.turn + " / "}{m.item}
        {m.receipt && <p>Receipt · {m.receipt.turn} / {m.receipt.item}</p>}
        </div>
      </Disclosure>
    </li>)}
  </ol>;
}

const messageId = (m: Exchange) => JSON.stringify([m.from, m.turn, m.item, m.to]);

/** Open on the selected direction and keep the same line visible if a reply arrives. */
export function ExchangeDialogue({ messages, from, to, name, open, close, pending, error, earlier }: People & {
  messages: Exchange[]; from: string; to: string; close: () => void; pending: boolean; error: string; earlier?: React.ReactNode;
}) {
  const panel = useRef<HTMLElement>(null);
  const [chosen, choose] = useState("");
  const items = messages.filter(m => (m.from === from && m.to === to) || (m.from === to && m.to === from));
  const current = items.find(m => messageId(m) === chosen) ?? items.find(m => m.from === from) ?? items[0];
  const index = current ? items.indexOf(current) : -1;
  useEffect(() => { panel.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    if (current && !chosen) choose(messageId(current));
  }, [chosen, current]);
  function step(delta: number) {
    const next = items[index + delta];
    if (next) choose(messageId(next));
  }
  return <section ref={panel} tabIndex={-1} aria-label="Message exchange"
    className="hud-cut z-10 mx-2 mb-2 flex max-h-[48%] min-h-0 flex-col border border-border border-t-2 border-t-primary bg-card shadow-lg"
    data-select-all-scope=""
    onKeyDown={event => {
      if (event.key === "Escape") close();
      else if (items.length > 1 && (event.key === "ArrowLeft" || event.key === "ArrowRight"))
        step(event.key === "ArrowLeft" ? 1 : -1);
      else return;
      event.stopPropagation();
      event.preventDefault();
    }}>
    <div className="flex items-center gap-2 border-b border-border bg-muted/40 px-3 py-1">
      <ChatIcon className="text-primary" size={16} />
      <strong className="mr-auto text-sm">{current ? "Messages" : "Connection"}</strong>
      {earlier}
      {items.length > 1 && <>
        <Button size="icon-sm" variant="ghost" focusableWhenDisabled aria-label="Older message" title="Older message"
          disabled={!items[index + 1]} onClick={() => step(1)}><ChevronLeft /></Button>
        <span className="text-xs tabular-nums">{items.length - index} / {items.length}</span>
        <Button size="icon-sm" variant="ghost" focusableWhenDisabled aria-label="Newer message" title="Newer message"
          disabled={!index} onClick={() => step(-1)}><ChevronRight /></Button>
      </>}
      <Button size="icon-sm" variant="ghost" aria-label="Close exchange" title="Close exchange" onClick={close}><X /></Button>
    </div>
    <div key={current && messageId(current)} aria-live="polite" className="min-h-0 select-text overflow-auto px-4 [overflow-wrap:anywhere]">
      {current ? <ExchangeDetails messages={[current]} name={name} open={open} /> :
        <div className="space-y-2 py-3">
          <strong>{name(from)} · {name(to)}</strong>
          <p>{error || (pending ? "Reading message history…" : "No recorded message between these agents in the loaded history.")}</p>
        </div>}
    </div>
  </section>;
}

export function RoadmapConnections({ links, name, open }: People & { links: Connection[] }) {
  const [chosen, choose] = useState("");
  const key = (edge: Connection) => JSON.stringify([edge.kind, edge.from, edge.to]);
  if (!links.length) return <p className="text-muted-foreground">No connections recorded in this history.</p>;
  return <ul className="divide-y divide-border">
    {links.map(link => {
      const message = link.messages[0], expanded = chosen === key(link);
      const exchange = message && links.find(edge => edge.kind === "Messages" && edge.to === link.from && edge.from === link.to);
      return <li key={key(link)}>
        <Button variant="ghost" aria-expanded={expanded} className="roadmap-link" data-kind={link.kind}
          onClick={() => choose(expanded ? "" : key(link))}>
          <span>{name(link.from)}</span>
          <span className="roadmap-arrow">
            {message && <ChatIcon size={14} />}{message ? link.messages.length + (link.messages.length === 1 ? " message" : " messages") : link.kind}
            <ArrowRight size={16} />
          </span>
          <span>{name(link.to)}</span>
          {message && <time className="text-muted-foreground">{stamp(message.at)}</time>}
        </Button>
        {expanded && <div className="bg-muted/40 px-4 py-2">
          {message ? <ExchangeDetails messages={[...link.messages, ...(exchange?.messages ?? [])].sort((a,b) => a.at - b.at)}
            name={name} open={open} /> : <>
            <p>{link.kind === "Delegated" ? "Workflow assignment" : "Task prerequisite"} · No message implied</p>
            <Button size="sm" variant="ghost" onClick={() => open(link.from)}>Open {name(link.from)}</Button>
            <Button size="sm" variant="ghost" onClick={() => open(link.to)}>Open {name(link.to)}</Button>
          </>}
        </div>}
      </li>;
    })}
  </ul>;
}
