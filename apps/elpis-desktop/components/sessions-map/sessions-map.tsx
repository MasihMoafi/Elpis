"use client";

import { Background, BackgroundVariant, Controls, MarkerType, ReactFlow, useNodesState, type Edge, type Node, type Viewport } from "@xyflow/react";
import { BaseEdge, EdgeLabelRenderer, getSmoothStepPath, type EdgeProps } from "@xyflow/react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { ChatIcon } from "@/components/elpis-icons";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { ConnectionKey, agentEndpoint, dependencyMark, messageMark } from "./connection-key";
import { TeamFilter } from "./team-filter";
import { OptionSelect } from "@/components/ui/option-select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { EDGE_TYPES, KeepSpeakersVisible } from "@/components/agents-canvas/edges";
import { api, type Thread } from "@/lib/api";
import { keepMeasured, layoutSessions, SESSION_ROW, scopedTeam, selectedTeams, teamScopes, type MapNode, type SessionsGraph } from "@/lib/sessions-map";
import { Button } from "@/components/ui/button";
import { ExchangeDetails, ExchangeDialogue, useExchanges } from "@/components/roadmap-connections";
import { connections } from "@/lib/roadmap";
import { workflowMembers, type WorkflowRun } from "@/lib/workflow-identity";
import { mapThreadState, mergeSessionTeam, sessionTeamMap } from "@/lib/session-team-map";
import { TeamNavigation } from "./team-navigation";
import { FocusedSession, SessionNode } from "./session-node";
import { pairKey, siblingPairs, SiblingMessages, type Selection } from "./sibling-messages";

function MessageEdge({ id, label, style, markerEnd, data, ...ends }: EdgeProps) {
  const { sourceX, sourceY, targetX, targetY } = ends;
  const backward = targetX < sourceX;
  const Direction = backward ? ArrowLeft : ArrowRight;
  const vertical = data?.sameColumn && backward && sourceY !== targetY;
  const { icon: Icon, color, name } = messageMark(data?.agents === true);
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
      <Button variant="outline" size="sm" className="map-message-label nodrag nopan pointer-events-auto absolute" title={name}
        style={{ color, borderColor: color, transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` }}
        aria-label={String(data?.description)} onClick={e => { if (typeof inspect === "function") inspect(e.currentTarget); }}>
        <Icon size={16} aria-hidden="true" />{label}<Direction size={16} className={vertical ? (sourceY < targetY ? "-rotate-90" : "rotate-90") : undefined} />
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
  const [filter, setFilter] = useState({ root: "", value: "all", leads: [] as string[] });
  const [roots, setRoots] = useState<{ id: string; name: string }[]>([]);
  const [scopes, setScopes] = useState<ReturnType<typeof teamScopes>>([]);
  const [selectedScope, setSelectedScope] = useState("all");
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
  const [siblings, setSiblings] = useState<Selection>();
  const pairs = siblingPairs(messages, new Map(nodes.flatMap(node => node.data.threadId ? [[node.data.threadId, node.data.title] as const] : [])));
  const pair = siblings && pairs.find(p => p.key === siblings.key);
  const trigger = useRef<HTMLElement | SVGElement | null>(null);
  function inspect(id: string, element: HTMLElement | SVGElement, conversation?: Selection) {
    trigger.current = element;
    setSiblings(conversation);
    select(conversation ? undefined : id);
  }
  // The toolbar is inert until React commits the reader's removal.
  const restoreFocus = useRef<HTMLElement | SVGElement | null>(null);
  useLayoutEffect(() => {
    if (siblings || selected !== undefined) return;
    restoreFocus.current?.focus({ preventScroll: true });
    restoreFocus.current = null;
  }, [siblings, selected]);
  function close() {
    restoreFocus.current = trigger.current;
    select(undefined);
    setSiblings(undefined);
  }
  const sources = useRef({ messages, runs, threads, teamRoot, waitingIds, filter });
  useEffect(() => {
    const previous = sources.current;
    sources.current = { messages, runs, threads, teamRoot, waitingIds, filter };
    // History and chat names can arrive after the cards. Draw them before the next request completes.
    redraw.current?.();
    if (previous.runs !== runs) refresh.current();
  }, [messages, runs, threads, teamRoot, waitingIds, filter]);
  // A run he renames shows its new name at once, without restarting a reading that is under way.
  useEffect(() => { named.current = runNames; refresh.current(); }, [runNames]);
  useEffect(() => {
    let disposed = false, pending = false, again = false, shown = "";
    const show = (read: SessionsGraph) => {
      const { messages, runs, threads, teamRoot, waitingIds, filter } = sources.current;
      const currentTeam = teamRoot ? sessionTeamMap(teamRoot, threads, waitingIds, read) : empty;
      const parents = new Set(read.edges.filter(edge => !edge.type).map(edge => edge.source));
      const choices = read.nodes.flatMap(node => node.kind === "chat" && node.threadId && parents.has(node.id)
        ? [{ id: node.threadId, name: node.title }] : []);
      if (teamRoot && currentTeam.nodes[0] && !choices.some(root => root.id === teamRoot.id))
        choices.unshift({ id: teamRoot.id, name: currentTeam.nodes[0].title });
      const picked = choices.find(root => root.id === filter.root);
      const full = picked && picked.id !== teamRoot?.id && !showAll
        ? sessionTeamMap(threads.find(thread => thread.id === picked.id) ?? picked, threads, waitingIds, read)
        : currentTeam;
      const options = showAll ? [] : teamScopes(full, (runs ?? []).map(run => ({
        id: run.id, name: named.current?.[run.id]?.name || run.name || "Workflow",
        members: workflowMembers(run).map(member => member.threadId),
      })));
      const current = filter.root === full.nodes[0]?.threadId ? filter : undefined;
      const scope = current?.leads.length ? selectedTeams(options, current.leads)
        : options.find(item => current?.value === item.value);
      if (scope && !options.includes(scope)) options.splice(1, 0, scope);
      const family = scopedTeam(full, scope);
      const focus = !showAll && family.nodes.length > 0;
      const value = focus ? family : mergeSessionTeam({ ...read, nodes: read.nodes.map(node => {
        const own = node.kind === "workflow" ? named.current?.[node.id.slice("workflow:".length)]?.name : undefined;
        return own ? { ...node, title: own } : node;
      }) }, showAll ? family : empty);
      const people = new Map(threads.map(thread => [thread.id, thread]));
      const lookup = new Map(value.nodes.map(n => [n.threadId, n.id]));
      const endpoint = (id: string) => {
        if (!lookup.has(id)) {
          const chat = people.get(id);
          const key = "thread:" + id;
          value.nodes.push({ id: key, threadId: id, title: chat?.name || chat?.preview?.slice(0, 60) || "Chat " + id.slice(-8),
            state: mapThreadState(chat ?? { id }, waitingIds), kind: "chat" });
          lookup.set(id, key);
        }
        return lookup.get(id)!;
      };
      const agentIds = new Set(value.nodes.filter(agentEndpoint).map(node => node.id));
      const extra: Edge[] = [];
      for (const link of connections(runs ?? [], messages)) {
        if (focus && (!lookup.has(link.from) || !lookup.has(link.to))) continue;
        const first = link.messages[0];
        if (!first && (link.kind !== "Depends on" || !lookup.has(link.from) || !lookup.has(link.to))) continue;
        const source = endpoint(link.from), target = endpoint(link.to);
        const sibling = link.messages.find(message => message.sibling)?.sibling;
        const conversation = sibling ? { key: pairKey(link.from, link.to), direction: link.from } : undefined;
        const label = first
          ? link.messages.length + " · " + new Date(first.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
          : "Depends on";
        const agents = !!sibling || (agentIds.has(source) && agentIds.has(target));
        const { color } = first ? messageMark(agents) : dependencyMark;
        const id = JSON.stringify([link.kind, source, target]);
        extra.push({ id, source, target, type: first ? "message" : "smoothstep", label,
          ariaLabel: first ? "Messages from " + link.from + " to " + link.to : "Task dependency",
          className: first ? "map-message" : "map-dependency",
          style: { stroke: color, strokeDasharray: first ? undefined : "6 5" },
          markerEnd: { type: MarkerType.ArrowClosed, color, markerUnits: "userSpaceOnUse", width: 15, height: 15 },
          data: first ? { conversation, agents, inspect: (button: HTMLElement) => inspect(id, button, conversation),
            description: "Inspect messages from " + (sibling?.sender || people.get(link.from)?.name || link.from)
              + " to " + (sibling?.recipient || people.get(link.to)?.name || link.to) } : {} });
      }
      const layout = { nodes: value.nodes, edges: [...value.edges, ...extra] };
      // A reading that says the same as the one on screen changes nothing.
      const reading = JSON.stringify([focus, scope?.value, layout, choices, options.map(({ value, label }) => [value, label])]);
      if (reading === shown) return;
      shown = reading;
      setRoots(choices);
      setScopes(options);
      setSelectedScope(scope?.value ?? "all");
      setFocused(focus ? family : null);
      const arranged = layoutSessions(layout);
      const columns = new Map(arranged.map(node => [node.id, node.position.x]));
      for (const edge of extra) {
        if (edge.type === "message" && edge.data) edge.data.sameColumn = columns.get(edge.source) === columns.get(edge.target);
      }
      setNodes(current => keepMeasured<Node<MapNode>>(arranged.map(node => extra.length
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
  const viewId = teamId && selectedScope !== "all" ? teamId + "/" + selectedScope : teamId;
  const recipients = new Set(focused?.nodes.map(node => node.threadId));
  const notes = focused ? messages.filter(m => m.from === focused.nodes[0]?.threadId && recipients.has(m.to)) : [];
  const initialViewport = viewId
    ? teamViews.current.get(viewId) ?? { x: 48, y: 48 - (nodes[0]?.position.y ?? 0) * OPEN_ZOOM, zoom: OPEN_ZOOM }
    : viewport.current ?? { x: 48, y: 48, zoom: OPEN_ZOOM };
  function inspectWire(id: string, line: SVGElement) {
    inspect(id, line, edges.find(item => item.id === id)?.data?.conversation as Selection | undefined);
  }
  const edge = edges.find(item => item.id === selected);
  const endpoint = (id: string) => nodes.find(n => n.id === id)?.data;
  const from = edge && endpoint(edge.source);
  const to = edge && endpoint(edge.target);
  return (
    <section className="sessions-map relative flex min-h-0 flex-1 flex-col" aria-label="Sessions map"
      onFocusCapture={event => {
        if (event.target.matches(".react-flow__node")) setKeyboardCard(event.target.dataset.id);
      }}
      onBlurCapture={() => setKeyboardCard(undefined)}
      onKeyDownCapture={event => {
        if (pair) return;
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
          inspectWire(id, line);
        }
      }}>
      {pair && siblings && <SiblingMessages key={pair.key} pairs={pairs} pair={pair} selection={siblings}
        select={setSiblings} close={close} open={onOpenChat} earlier={earlier} messages={messages} />}
      <div inert={!!pair} className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2">
        <Switch aria-label="Show all chats" checked={showAll} onCheckedChange={onShowAll} />
        <span>Show all chats</span>
        {!showAll && roots.length > (focused ? 1 : 0) ? (
          <OptionSelect aria-label="Main chat" size="sm" className="max-w-48" value={focused?.nodes[0]?.threadId ?? ""}
            onChange={event => {
              select(undefined);
              setFilter({ root: event.target.value, value: "all", leads: [] });
            }}>
            {!focused && <option value="" disabled>Choose a chat</option>}
            {roots.map(root => <option key={root.id} value={root.id}>{root.name}</option>)}
          </OptionSelect>
        ) : focused && <span className="max-w-44 truncate text-sm" dir="auto">{focused.nodes[0]?.title}</span>}
        {focused && scopes.length > 1 && (
          <TeamFilter scopes={scopes} value={selectedScope}
            onChange={(value, leads) => {
              select(undefined);
              setFilter({ root: focused.nodes[0]?.threadId ?? "", value, leads });
            }} />
        )}
        {pairs.length > 0 && <Button size="sm" variant="outline" aria-label="Sibling messages"
          onClick={event => inspect("", event.currentTarget, { key: pairs[0]!.key, direction: "" })}>
          <ChatIcon aria-hidden="true" />Sibling messages · {pairs.reduce((total, item) => total + item.count, 0)}
        </Button>}
        {focused && (
          <Popover>
            <PopoverTrigger render={<Button type="button" size="sm" variant="ghost" />}>
              <ChatIcon aria-hidden="true" />Main agent messages · {notes.length}
            </PopoverTrigger>
            <PopoverContent aria-label="Main agent messages" className="max-h-(--available-height) w-96 overflow-auto p-3">
              {historyError ? <p role="alert">{historyError}</p> : !loaded ? <p>Loading messages…</p> :
                !notes.length ? <p>No messages from the main agent in the loaded history.</p> :
                  <ExchangeDetails messages={notes} name={name} open={onOpenChat} />}
              {earlier}
            </PopoverContent>
          </Popover>
        )}
        <ConnectionKey edges={edges} />
        {!focused && earlier}
        {!focused && historyError && <span role="alert">{historyError}</span>}
      </div>
      {error && !focused ? <p role="alert" className="p-4">Could not load the map: {error}</p> :
        !focused && (loading || (!showAll && teamLoading)) ? <p className="p-4">Loading map…</p> : !nodes.length ? (
          <p className="p-4">No chats with agents yet. Start a workflow on the Board, or ask Elpis to run something.</p>
        ) : (
          <div inert={!!pair} className="canvas-board relative flex-1 min-h-0">
            <FocusedSession.Provider value={keyboardCard}>
            <ReactFlow key={viewId ?? "sessions"} nodes={nodes}
              // Let Space toggle disclosures while the map behind the exchange is inert.
              panActivationKeyCode={pair ? null : "Space"}
              edges={edge ? edges.map(e => e.id === selected ? { ...e, selected: true } : e) : edges}
              nodeTypes={NODE_TYPES} edgeTypes={MAP_EDGES}
              // The map keeps what it measures of its cards, and nothing else: a card is not moved or selected.
              onNodesChange={changes => onNodesChange(changes.filter(change => change.type === "dimensions"))}
              defaultViewport={initialViewport}
              onMoveEnd={(_, next) => {
                if (viewId) teamViews.current.set(viewId, next);
                else viewport.current = next;
              }}
              minZoom={focused ? Math.min(MIN_ZOOM, 320 / (nodes.length * SESSION_ROW)) : MIN_ZOOM} maxZoom={2} nodesDraggable={false} nodesConnectable={false}
              onPaneClick={() => select(undefined)}
              onEdgeClick={(event, link) => {
                const line = (event.target as Element).closest<SVGElement>(".react-flow__edge");
                if (line) inspectWire(link.id, line);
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
