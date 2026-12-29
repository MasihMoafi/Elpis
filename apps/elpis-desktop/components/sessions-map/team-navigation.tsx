"use client";

import { Panel, useReactFlow, useStore } from "@xyflow/react";
import { ChevronDown, ChevronRight, ChevronUp } from "lucide-react";
import { BellIcon, BranchIcon, ChatIcon } from "@/components/elpis-icons";
import { useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { AgentTaskTooltip } from "@/components/agent-task";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SearchField } from "@/components/ui/search-field";
import { Tooltip } from "@/components/ui/tooltip";
import { matchesTeamMember, teamBranches, type MapNode, type SessionsGraph } from "@/lib/sessions-map";

export function TeamNavigation({ graph, rootId, preference }: {
  graph: SessionsGraph;
  rootId: string;
  preference: RefObject<Map<string, boolean>>;
}) {
  const flow = useReactFlow();
  const [expanded, setExpanded] = useState(() => preference.current.get(rootId) ?? true);
  const root = graph.nodes.find(node => node.id === rootId);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [unfolded, setUnfolded] = useState<Set<string>>(() => new Set());
  const triggerRef = useRef<HTMLButtonElement>(null);
  const all = useMemo(() => teamBranches(graph, rootId), [graph, rootId]);
  const nested = all.teams.length > 1;
  // Only subscribe to the resulting boolean. Panning a large team must not redraw every row.
  const room = useStore(state => {
    if (!nested || !state.width || !state.height) return false;
    const [x, , zoom] = state.transform;
    let top = Infinity, bottom = -Infinity;
    for (const node of state.nodeLookup.values()) {
      const { width, height } = node.measured;
      if (!width || !height) return false;
      const position = node.internals.positionAbsolute;
      // Leave space for the 192 px panel, its outer margin and a gap to the nearest card.
      if (x + (position.x + width) * zoom > state.width - 220) return false;
      top = Math.min(top, position.y);
      bottom = Math.max(bottom, position.y + height);
    }
    return (bottom - top) * zoom > state.height;
  });
  if (!root || (!all.teams.length && !all.solo.length)) return null;
  const searching = !!query.trim();
  const { teams, solo } = searching ? teamBranches(graph, rootId, query) : all;
  const showRoot = matchesTeamMember(root, query);
  const groupSolo = !searching && solo.length > 5;
  const role = room ? "button" : "menuitem";
  const count = `${graph.nodes.filter(node => node.id !== rootId && node.state === "working").length} of ${graph.nodes.length - 1} working`;
  const label = "Jump to team member";

  function jump(id: string) {
    if (!flow.getNode(id)) return;
    setOpen(false);
    setQuery("");
    const bounds = flow.getNodesBounds([id]);
    const duration = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 360;
    void flow.setCenter(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2, { zoom: 1, duration });
  }

  function toggle(id: string) {
    const next = new Set(unfolded);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setUnfolded(next);
  }

  function showPanel(value: boolean) {
    preference.current.set(rootId, value);
    setExpanded(value);
  }

  // The app's global arrow handler leaves React Flow and text fields to their owners.
  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return;
    const { key, target, currentTarget } = event;
    if (key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (searching) {
        setQuery("");
        currentTarget.querySelector("input")?.focus();
      } else if (room) {
        showPanel(false);
        triggerRef.current?.focus();
      } else setOpen(false);
      return;
    }
    const input = target instanceof HTMLInputElement;
    if (input && key === "Enter" && searching) {
      event.preventDefault();
      const first = teams[0];
      const match = first ? (matchesTeamMember(first.node, query) ? first.node : first.members[0]) : solo[0];
      if (match) jump(match.id);
      else if (root && showRoot) jump(root.id);
      return;
    }
    if (input && key !== "ArrowDown" && key !== "ArrowUp") return;
    if (!["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft", "Home", "End"].includes(key)) return;
    const stops = [...currentTarget.querySelectorAll<HTMLElement>("input, button")];
    const index = stops.indexOf(target as HTMLElement);
    const next = key === "Home" ? 0 : key === "End" ? stops.length - 1 :
      index + (key === "ArrowDown" || key === "ArrowRight" ? 1 : -1);
    event.preventDefault();
    stops[next]?.focus();
  }

  function member(node: MapNode) {
    return (
      <AgentTaskTooltip sentence key={node.id} id={node.threadId ?? node.id} taskTitle={node.taskTitle} metadata={node.state}>
        <Button type="button" role={role} variant="ghost" size="sm" className="w-full justify-between"
          onClick={() => jump(node.id)} aria-label={node.title} aria-description={node.state}>
          <span dir="auto" className="truncate">{node.title}</span>
          <span className="text-xs text-muted-foreground">{node.state}</span>
        </Button>
      </AgentTaskTooltip>
    );
  }

  const list = (
    <div className="flex min-h-0 flex-col gap-1" onKeyDown={navigate}>
      <SearchField type="search" dir="auto" aria-label="Search team" placeholder="Search team" className="shrink-0"
        value={query} onChange={event => setQuery(event.target.value)} />
      <div role={room ? "group" : "menu"} aria-label="Team branches" className="overflow-y-auto overscroll-contain p-1">
        {showRoot && (
          <Button type="button" role={role} variant="ghost" className="w-full justify-start" onClick={() => jump(root.id)}
            title={root.title} aria-label={root.title}>
            <ChatIcon aria-hidden="true" />
            <span dir="auto" className="truncate">{root.title}</span>
          </Button>
        )}
        {teams.map(({ node, working, waiting, total, members }) => {
          const status = `${working}/${total} working${waiting ? `, ${waiting} ${waiting === 1 ? "needs" : "need"} you` : ""}`;
          const visible = searching || unfolded.has(node.id);
          const action = `${visible ? "Collapse" : "Expand"} ${node.title}`;
          return (
            <div key={node.id}>
              <div className="flex items-center">
                <AgentTaskTooltip sentence id={node.threadId ?? node.id} taskTitle={node.taskTitle} metadata={status}>
                  <Button type="button" role={role} variant="ghost" size="content" className="min-w-0 flex-1 flex-col items-start gap-0 px-2 py-1"
                    onClick={() => jump(node.id)} aria-label={node.title} aria-description={status}>
                    <span dir="auto" className="w-full truncate text-start">{node.title}</span>
                    <span className="flex items-center gap-1 text-xs tabular-nums text-muted-foreground">
                      {working}/{total} working
                      {waiting > 0 && <><BellIcon aria-hidden="true" />{waiting}</>}
                    </span>
                  </Button>
                </AgentTaskTooltip>
                {!searching && (
                  <Tooltip content={action}>
                    <Button type="button" variant="ghost" size="icon-sm" aria-label={action} aria-expanded={visible}
                      onClick={() => toggle(node.id)}>
                      {visible ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
                    </Button>
                  </Tooltip>
                )}
              </div>
              {visible && <div className="ps-3">{members.map(member)}</div>}
            </div>
          );
        })}
        {groupSolo && (
          <Button type="button" variant="ghost" className="w-full justify-start" aria-label="Solo agents"
            aria-expanded={unfolded.has(rootId)} onClick={() => toggle(rootId)}>
            Solo agents <span className="ms-auto text-muted-foreground">{solo.length}</span>
            {unfolded.has(rootId) ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
          </Button>
        )}
        {(!groupSolo || unfolded.has(rootId)) && solo.map(member)}
        {!showRoot && !teams.length && !solo.length && <p role="status" className="p-2 text-sm">No matches. Try another name.</p>}
      </div>
    </div>
  );
  const trigger = {
    type: "button", variant: "outline", "aria-label": label, "aria-description": count, title: label,
  } as const;
  const summary = <>
    <BranchIcon aria-hidden="true" />
    {count}
    {(room ? expanded : open) ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
  </>;

  return (
    <Panel position="top-right" className="nodrag nopan nowheel flex max-h-[calc(100%-2rem)] flex-col items-end gap-1">
      {room ? <>
        <Button {...trigger} ref={triggerRef} aria-expanded={expanded} onClick={() => showPanel(!expanded)}>
          {summary}
        </Button>
        {expanded && <div className="hud-menu flex min-h-0 w-48 flex-col">{list}</div>}
      </> : (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger render={<Button {...trigger} />}>{summary}</PopoverTrigger>
          <PopoverContent align="end" aria-label={label} className="nodrag nopan nowheel flex max-h-(--available-height) w-64 flex-col p-1.5">
            {list}
          </PopoverContent>
        </Popover>
      )}
    </Panel>
  );
}
