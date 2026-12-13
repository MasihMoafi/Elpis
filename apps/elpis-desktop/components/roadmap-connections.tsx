"use client";
import { useEffect, useState } from "react";
import { ArrowRight, MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { connections, type Connection } from "@/lib/roadmap";
import type { Exchange, MessagePage } from "@/bridge/roadmap-messages.mts";

export function useExchanges() {
  const [messages, setMessages] = useState<Exchange[]>([]);
  const [before, setBefore] = useState<number | null>();
  const [error, setError] = useState("");
  const [older, setOlder] = useState(false);
  async function read(signal?: AbortSignal, cursor?: number) {
    try {
      const page = await api<MessagePage>("/workflows/messages" + (cursor ? "?before=" + cursor : ""), undefined, signal);
      if (signal?.aborted || !Array.isArray(page.messages)) return;
      setMessages(previous => {
        const byId = new Map([...previous, ...page.messages].map(m => [m.from + ":" + m.item + ":" + m.to, m]));
        const next = [...byId.values()].sort((a, b) => b.at - a.at);
        return JSON.stringify(previous) === JSON.stringify(next) ? previous : next;
      });
      setBefore(value => cursor || value === undefined ? page.before : value);
      setError("");
    } catch { if (!signal?.aborted) setError("Message history could not be refreshed."); }
  }
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      if (!document.hidden) await read(controller.signal);
      if (!controller.signal.aborted) timer = setTimeout(refresh, 5000);
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, []);
  return { messages, error, earlier: before ? (
    <Button size="sm" variant="ghost" disabled={older} onClick={() => {
      setOlder(true); void read(undefined, before).finally(() => setOlder(false));
    }}>{older ? "Reading history…" : "Load earlier messages"}</Button>
  ) : null };
}

type People = { name: (id: string) => string; open: (id: string) => void };
const stamp = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" });

export function ExchangeDetails({ messages, name, open }: People & { messages: Exchange[] }) {
  return <ol className="divide-y divide-border">
    {messages.map(m => <li key={m.from + m.item + m.to} className="space-y-2 py-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <strong>{name(m.from)}</strong><ArrowRight size={14} aria-label="to" /><strong>{name(m.to)}</strong>
        <time dateTime={new Date(m.at).toISOString()}>{stamp(m.at)}</time>
      </div>
      <p className="whitespace-pre-wrap break-words" dir="auto">{m.text}</p>
      <p className="text-sm text-muted-foreground">{m.receipt ? "Recorded in recipient chat" : "Sent · Receipt unconfirmed"}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => open(m.from)}>Open source chat</Button>
        <Button size="sm" variant="ghost" onClick={() => open(m.to)}>Open recipient</Button>
      </div>
      <div className="break-all font-mono text-xs text-muted-foreground">{m.source} · {m.turn} / {m.item}
        {m.receipt && <p>Receipt · {m.receipt.turn} / {m.receipt.item}</p>}
      </div>
    </li>)}
  </ol>;
}

export function RoadmapConnections({ links, name, open }: People & { links: ReturnType<typeof connections> }) {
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
            {message && <MessageSquare size={14} />}{message ? link.messages.length + (link.messages.length === 1 ? " message" : " messages") : link.kind}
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
