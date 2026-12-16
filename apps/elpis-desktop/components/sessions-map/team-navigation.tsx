"use client";

import { Panel, useReactFlow, useStore } from "@xyflow/react";
import { Bell, ChevronDown, ChevronUp, GitBranch, MessageSquare } from "lucide-react";
import { useState, type RefObject } from "react";
import { AgentTaskTooltip } from "@/components/agent-task";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { SessionsGraph } from "@/lib/sessions-map";

/** The focused graph is a tree. Include the lead in its own branch, even when only a child is working. */
function teamBranches(graph: SessionsGraph, rootId: string) {
  const byId = new Map(graph.nodes.map(node => [node.id, node]));
  const children = new Map<string, string[]>();
  for (const { source, target } of graph.edges) {
    const group = children.get(source) ?? [];
    group.push(target);
    children.set(source, group);
  }
  return (children.get(rootId) ?? []).flatMap(id => {
    const node = byId.get(id);
    if (!node) return [];
    const branch = [id];
    let working = 0, waiting = 0;
    for (const member of branch) {
      const state = byId.get(member)?.state;
      if (state === "working") working++;
      if (state === "needs you") waiting++;
      branch.push(...(children.get(member) ?? []));
    }
    return [{ node, working, waiting, total: branch.length }];
  });
}

export function TeamNavigation({ graph, rootId, preference }: {
  graph: SessionsGraph;
  rootId: string;
  preference: RefObject<Map<string, boolean>>;
}) {
  const flow = useReactFlow();
  const [expanded, setExpanded] = useState(() => preference.current.get(rootId) ?? true);
  const root = graph.nodes.find(node => node.id === rootId);
  const branches = teamBranches(graph, rootId);
  const nested = branches.filter(branch => branch.total > 1).length > 1;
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
  if (!root || !branches.length) return null;
  const count = `${graph.nodes.filter(node => node.id !== rootId && node.state === "working").length} of ${graph.nodes.length - 1} working`;
  const label = "Jump to team member";

  function jump(id: string) {
    if (!flow.getNode(id)) return;
    const bounds = flow.getNodesBounds([id]);
    void flow.setCenter(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2, { zoom: 1 });
  }

  const trigger = {
    type: "button", variant: "outline", "aria-label": label, "aria-description": count, title: label,
  } as const;
  const summary = <>
    <GitBranch aria-hidden="true" />
    {count}
    {room && expanded ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
  </>;

  return (
    <Panel position="top-right" className="nodrag nopan nowheel flex max-h-[calc(100%-2rem)] flex-col gap-1">
      {room ? <>
        <Button {...trigger} aria-expanded={expanded} onClick={() => {
          preference.current.set(rootId, !expanded);
          setExpanded(!expanded);
        }}>
          {summary}
        </Button>
        {expanded && (
          <div role="group" aria-label="Team branches" className="hud-menu flex w-48 flex-col overflow-y-auto overscroll-contain">
            <Button type="button" variant="ghost" className="justify-start" onClick={() => jump(root.id)} title={root.title} aria-label={root.title}>
              <MessageSquare aria-hidden="true" />
              <span dir="auto" className="truncate">{root.title}</span>
            </Button>
            {branches.sort((a, b) => Number(!!(b.working || b.waiting)) - Number(!!(a.working || a.waiting)))
              .map(({ node, working, waiting, total }) => {
                const status = `${working}/${total} working${waiting ? `, ${waiting} ${waiting === 1 ? "needs" : "need"} you` : ""}`;
                return (
                  <AgentTaskTooltip key={node.id} id={node.threadId ?? node.id} taskTitle={node.taskTitle} metadata={status}>
                    <Button type="button" variant="ghost" size="content" className="flex-col items-start gap-0 px-2 py-1"
                      onClick={() => jump(node.id)} aria-label={node.title} aria-description={status}>
                      <span dir="auto" className="w-full truncate text-start">{node.title}</span>
                      <span className="flex items-center gap-1 text-xs tabular-nums text-muted-foreground">
                        {working}/{total} working
                        {waiting > 0 && <><Bell aria-hidden="true" />{waiting}</>}
                      </span>
                    </Button>
                  </AgentTaskTooltip>
                );
              })}
          </div>
        )}
      </> : (
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button {...trigger} />}>{summary}</DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64">
            <DropdownMenuItem onClick={() => jump(root.id)} title={root.title}>
              <MessageSquare aria-hidden="true" />
              <span dir="auto" className="truncate">{root.title}</span>
            </DropdownMenuItem>
            {branches.map(({ node }) => (
              <AgentTaskTooltip key={node.id} id={node.threadId ?? node.id} taskTitle={node.taskTitle} metadata={node.state}>
                <DropdownMenuItem onClick={() => jump(node.id)}>
                  <GitBranch aria-hidden="true" />
                  <span dir="auto" className="truncate">{node.title}</span>
                </DropdownMenuItem>
              </AgentTaskTooltip>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </Panel>
  );
}
