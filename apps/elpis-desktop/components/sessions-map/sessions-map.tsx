"use client";

import { Background, BackgroundVariant, Controls, MarkerType, ReactFlow, useNodesState, type Edge, type Node, type Viewport } from "@xyflow/react";
import { BaseEdge, EdgeLabelRenderer, getSmoothStepPath, type EdgeProps } from "@xyflow/react";
import { ArrowLeft, ArrowRight, MessageSquare } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { Switch } from "@/components/ui/switch";
import { EDGE_TYPES, KeepSpeakersVisible } from "@/components/agents-canvas/edges";
import { api, type Thread } from "@/lib/api";
import { keepMeasured, layoutSessions, SESSION_ROW, type MapNode, type SessionsGraph } from "@/lib/sessions-map";
import { Button } from "@/components/ui/button";
import { ExchangeDialogue, useExchanges } from "@/components/roadmap-connections";
import { connections } from "@/lib/roadmap";
import type { WorkflowRun } from "@/lib/workflow-identity";
import { sessionTeamMap } from "@/lib/session-team-map";
import { TeamNavigation } from "./team-navigation";
import { FocusedSession, SessionNode } from "./session-node";

function MessageEdge({ id, label, style, markerEnd, data, ...ends }: EdgeProps) {
  const { sourceX, sourceY, targetX, targetY } = ends;
  const backward = targetX < sourceX;
  const Direction = backward ? ArrowLeft : ArrowRight;
  // The receiving card owns the outgoing label. Its reply travels in the gap
  // immediately below it. Midpoints collide when one coordinator talks to siblings.
  let [path, x, y] = getSmoothStepPath(ends);
  if (backward) {
    y = sourceY + SESSION_ROW / 2;
    x = (sourceX + targetX) / 2;
    const sign = targetY < y ? -1 : 1;
    path = `M${sourceX},${sourceY} h12 q8,0 8,8 V${y - 8} q0,8 -8,8 H${targetX - 12} ` +
      `q-8,0 -8,${8 * sign} V${targetY - 8 * sign} q0,${8 * sign} 8,${8 * sign} H${targetX}`;
  } else if (targetY !== sourceY) {
    // Separate the paths at the sender so a click on the fork selects that branch.
    const bend = Math.min(28, (targetX - sourceX) / 4);
    x = (sourceX + targetX) / 2;
    y = targetY;
    path = `M${sourceX},${sourceY} Q${sourceX + bend},${targetY} ${sourceX + 2 * bend},${targetY} H${targetX}`;
  }
  const inspect = data?.inspect;
  return <>
    <BaseEdge id={id} path={path} {...(style ? { style } : {})} {...(markerEnd ? { markerEnd } : {})} />
    <EdgeLabelRenderer>
      <Button variant="outline" size="sm" className="nodrag nopan pointer-events-auto absolute"
        style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` }}
        aria-label={String(data?.description)} onClick={e => { if (typeof inspect === "function") inspect(e.currentTarget); }}>
        <MessageSquare size={16} />{label}<Direction size={16} />
      </Button>
    </EdgeLabelRenderer>
  </>;
}
const MAP_EDGES = { ...EDGE_TYPES, message: MessageEdge };
const NODE_TYPES = { session: SessionNode };
/** The map opens zoomed out, to show more of his sessions at once, and zooms out far enough to see them all
 * (11 Nov, Masih: "I like the map to be more zoomed-out, to have that option"); the controls zoom in, out and to fit. */
const OPEN_ZOOM = 0.7;
const MIN_ZOOM = 0.15;
/** A change in his chats refreshes the map at once; this beat catches what sends no event, such as a workflow run. */
const REFRESH_MS = 5000;

const empty: SessionsGraph = { nodes: [], edges: [] };

export function SessionsMap({
  teamRoot, teamLoading, teamViews, branchPreferences, waitingIds, threads, dark, viewport, showAll, onShowAll, onOpenChat, runNames, runs,
}: {
  teamRoot: Thread | null | undefined;
  teamLoading: boolean;
  teamViews: RefObject<Map<string, Viewport>>;
  branchPreferences: RefObject<Map<string, boolean>>;
  waitingIds: ReadonlySet<string | undefined>;
  threads: Thread[];
  runs?: WorkflowRun[];
  dark: boolean;
  viewport: RefObject<Viewport | null>;
  showAll: boolean;
  onShowAll: (value: boolean) => void;
  onOpenChat: (id: string) => void;
  /** The names he gave his workflow runs, by run id. A run's card shows that name, as History and the sidebar do. */
  runNames?: Record<string, { name: string }>;
}) {
  const [keyboardCard, setKeyboardCard] = useState<string>();
  const [focused, setFocused] = useState<SessionsGraph | null>(null);
  const [nodes, setNodes, onNodesChange] = useNodesState<Node<MapNode>>([]);
  const [edges, setEdges] = useState<Edge[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const refresh = useRef<() => void>(() => {});
  const redraw = useRef<(() => void) | null>(null);
  const named = useRef(runNames);
  const { messages, earlier, loaded, error: historyError } = useExchanges();
  const [selected, select] = useState<string>();
  const trigger = useRef<HTMLElement | SVGElement | null>(null);
  function inspect(id: string, element: HTMLElement | SVGElement) {
    trigger.current = element;
    select(id);
  }
  function close() {
    select(undefined);
    trigger.current?.focus({ preventScroll: true });
  }
  const sources = useRef({ messages, runs, threads, teamRoot, waitingIds });
  useEffect(() => {
    const previous = sources.current;
    sources.current = { messages, runs, threads, teamRoot, waitingIds };
    // History and chat names can arrive after the cards. Draw them before the next request completes.
    redraw.current?.();
    if (previous.runs !== runs || previous.threads !== threads) refresh.current();
  }, [messages, runs, threads, teamRoot, waitingIds]);
  // A run he renames shows its new name at once, without restarting a reading that is under way.
  useEffect(() => { named.current = runNames; refresh.current(); }, [runNames]);
  useEffect(() => {
    let disposed = false, pending = false, again = false, shown = "";
    const show = (read: SessionsGraph) => {
      const { messages, runs, threads, teamRoot, waitingIds } = sources.current;
      const family = teamRoot ? sessionTeamMap(teamRoot, threads, waitingIds, read) : empty;
      const focus = !showAll && family.nodes.length > 0;
      const value = focus ? family : { ...read, nodes: read.nodes.map(node => {
        const own = node.kind === "workflow" ? named.current?.[node.id.slice("workflow:".length)]?.name : undefined;
        return own ? { ...node, title: own } : node;
      }) };
      // The global list may not have learned about a newly spawned family yet.
      if (showAll && family.nodes.length) {
        const ids = new Set(value.nodes.map(node => node.id));
        const links = new Set(value.edges.map(edge => JSON.stringify([edge.source, edge.target])));
        value.nodes.push(...family.nodes.filter(node => !ids.has(node.id)));
        value.edges = [...value.edges, ...family.edges.filter(edge => !links.has(JSON.stringify([edge.source, edge.target])))];
      }
      const people = new Map(threads.map(thread => [thread.id, thread]));
      const lookup = new Map(value.nodes.map(n => [n.threadId, n.id]));
      const endpoint = (id: string) => {
        if (!lookup.has(id)) {
          const chat = people.get(id);
          const key = "thread:" + id;
          value.nodes.push({ id: key, threadId: id, title: chat?.name || chat?.preview?.slice(0, 60) || "Chat " + id.slice(-8),
            state: chat?.status?.type === "active" ? "working" : "idle", kind: "chat" });
          lookup.set(id, key);
        }
        return lookup.get(id)!;
      };
      const extra: Edge[] = [];
      for (const link of connections(runs ?? [], messages)) {
        if (focus && (!lookup.has(link.from) || !lookup.has(link.to))) continue;
        const first = link.messages[0];
        if (!first && (link.kind !== "Depends on" || !lookup.has(link.from) || !lookup.has(link.to))) continue;
        const source = endpoint(link.from), target = endpoint(link.to);
        const label = first
          ? link.messages.length + " · " + new Date(first.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
          : "Depends on";
        const color = first ? "var(--primary)" : "var(--muted-foreground)";
        const id = JSON.stringify([link.kind, source, target]);
        extra.push({ id, source, target, type: first ? "message" : "smoothstep", label,
          ariaLabel: first ? "Messages from " + link.from + " to " + link.to : "Task dependency",
          style: { stroke: color, strokeDasharray: first ? undefined : "5 4" },
          markerEnd: { type: MarkerType.ArrowClosed, color },
          data: first ? { inspect: (button: HTMLElement) => inspect(id, button),
            description: "Inspect messages from " + (people.get(link.from)?.name || link.from) + " to " + (people.get(link.to)?.name || link.to) } : {} });
      }
      const layout = { nodes: value.nodes, edges: [...value.edges, ...extra] };
      // A reading that says the same as the one on screen changes nothing.
      const reading = JSON.stringify([focus, layout]);
      if (reading === shown) return;
      shown = reading;
      setFocused(focus ? family : null);
      setNodes(current => keepMeasured<Node<MapNode>>(layoutSessions(layout).map(node => extra.length
        ? { ...node, position: { ...node.position, x: node.position.x * 1.4 } } : node), current));
      setEdges([...value.edges.map(edge => ({ ...edge, id: `${edge.source}:${edge.target}` })), ...extra]);
    };
    const read = () => {
      // A change that comes while a reading runs is read once more after it, not dropped and not run beside it.
      if (pending) { again = true; return; }
      pending = true;
      void api<SessionsGraph>(`/sessions-map${showAll ? "?all=1" : ""}`).then(value => {
        if (disposed) return;
        setError(""); setLoading(false);
        redraw.current = () => show(value);
        show(value);
      }, reason => {
        if (!disposed) { setError(String(reason)); setLoading(false); }
      }).finally(() => {
        pending = false;
        if (again && !disposed) { again = false; read(); }
      });
    };
    refresh.current = read;
    redraw.current = () => show(empty);
    show(empty);
    read();
    const timer = setInterval(read, REFRESH_MS);
    return () => { disposed = true; redraw.current = null; clearInterval(timer); };
  }, [showAll, setNodes]);
  const name = (id: string) => nodes.find(n => n.data.threadId === id)?.data.title ?? id;
  const teamId = focused?.nodes[0]?.id;
  const initialViewport = teamId
    ? teamViews.current.get(teamId) ?? { x: 48, y: 48 - (nodes[0]?.position.y ?? 0) * OPEN_ZOOM, zoom: OPEN_ZOOM }
    : viewport.current ?? { x: 48, y: 48, zoom: OPEN_ZOOM };
  const edge = edges.find(item => item.id === selected);
  const endpoint = (id: string) => nodes.find(n => n.id === id)?.data;
  const from = edge && endpoint(edge.source);
  const to = edge && endpoint(edge.target);
  return (
    <section className="flex min-h-0 flex-1 flex-col" aria-label="Sessions map"
      onFocusCapture={event => {
        if (event.target.matches(".react-flow__node")) setKeyboardCard(event.target.dataset.id);
      }}
      onBlurCapture={() => setKeyboardCard(undefined)}
      onKeyDownCapture={event => {
        if (event.key === "Escape") setKeyboardCard(undefined);
        if (event.key === "Escape" && selected) {
          close();
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (event.key !== "Enter" && event.key !== " ") return;
        const line = event.target;
        if (line instanceof HTMLElement && line.matches(".react-flow__node")) {
          const threadId = line.dataset.id && endpoint(line.dataset.id)?.threadId;
          if (threadId) {
            event.preventDefault();
            event.stopPropagation();
            onOpenChat(threadId);
          }
          return;
        }
        if (!(line instanceof SVGElement) || !line.matches(".react-flow__edge")) return;
        const id = line.dataset.id;
        if (id) {
          event.stopPropagation();
          event.preventDefault();
          inspect(id, line);
        }
      }}>
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2">
        <Switch aria-label="Show all chats" checked={showAll} onCheckedChange={onShowAll} />
        <span>Show all chats</span>
        {focused && <span className="truncate text-sm" dir="auto">{focused.nodes[0]?.title}</span>}
        {messages.length > 0 && !focused && <span className="text-sm text-muted-foreground">Messages show count and time · Dashed arrows show dependencies</span>}
        {!focused && earlier}
        {!focused && historyError && <span role="alert">{historyError}</span>}
      </div>
      {error && !focused ? <p role="alert" className="p-4">Could not load the map: {error}</p> :
        !focused && (loading || (!showAll && teamLoading)) ? <p className="p-4">Loading map…</p> : !nodes.length ? (
          <p className="p-4">No chats with agents yet. Start a workflow on the Board, or ask Elpis to run something.</p>
        ) : (
          <div className="canvas-board relative flex-1 min-h-0">
            <FocusedSession.Provider value={keyboardCard}>
            <ReactFlow key={focused ? "team" : "sessions"} nodes={nodes}
              edges={edge ? edges.map(e => e.id === selected ? { ...e, selected: true } : e) : edges}
              nodeTypes={NODE_TYPES} edgeTypes={MAP_EDGES}
              // The map keeps what it measures of its cards, and nothing else: a card is not moved or selected.
              onNodesChange={changes => onNodesChange(changes.filter(change => change.type === "dimensions"))}
              defaultViewport={initialViewport}
              onMoveEnd={(_, next) => {
                if (teamId) teamViews.current.set(teamId, next);
                else viewport.current = next;
              }}
              minZoom={focused ? Math.min(MIN_ZOOM, 320 / (nodes.length * SESSION_ROW)) : MIN_ZOOM} maxZoom={2} nodesDraggable={false} nodesConnectable={false}
              onPaneClick={() => select(undefined)}
              onEdgeClick={(event, link) => {
                const line = (event.target as Element).closest<SVGElement>(".react-flow__edge");
                if (line) inspect(link.id, line);
              }}
              onNodeClick={(_, node) => { if (node.data.threadId) onOpenChat(node.data.threadId); }}
              colorMode={dark ? "dark" : "light"} proOptions={{ hideAttribution: true }}>
              {focused && teamId && (
                <TeamNavigation key={teamId} graph={focused} rootId={teamId} preference={branchPreferences} />
              )}
              {edge && <KeepSpeakersVisible source={edge.source} target={edge.target} />}
              <Background variant={BackgroundVariant.Dots} gap={22} size={1.2} />
              <Controls showInteractive={false} fitViewOptions={{ padding: 0.08, maxZoom: 1 }} />
            </ReactFlow>
            </FocusedSession.Provider>
            {edge && from && to && <ExchangeDialogue key={edge.id}
              messages={messages} from={from.threadId ?? from.id} to={to.threadId ?? to.id}
              pending={!loaded} error={historyError} close={close} open={onOpenChat}
              name={id => id === from.id ? from.title : id === to.id ? to.title : name(id)} />}
          </div>
        )}
    </section>
  );
}
