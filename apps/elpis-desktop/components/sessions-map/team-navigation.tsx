"use client";

import { Panel, useReactFlow } from "@xyflow/react";
import { ChevronDown, GitBranch, MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { SessionsGraph } from "@/lib/sessions-map";

export function TeamNavigation({ graph, rootId }: { graph: SessionsGraph; rootId: string }) {
  const flow = useReactFlow();
  const root = graph.nodes.find(node => node.id === rootId);
  const members = graph.nodes.filter(node => node.id !== rootId);
  if (!root || !members.length) return null;
  const direct = new Set(graph.edges.filter(edge => edge.source === rootId).map(edge => edge.target));
  const destinations = [root, ...members.filter(node => direct.has(node.id))];
  const count = `${members.filter(node => node.state === "working").length} of ${members.length} working`;

  function jump(id: string) {
    if (!flow.getNode(id)) return;
    const bounds = flow.getNodesBounds([id]);
    void flow.setCenter(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2, { zoom: 1 });
  }

  return (
    <Panel position="top-right" className="nodrag nopan">
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button type="button" variant="outline" aria-label="Jump to team member"
            aria-description={count} title="Jump to team member" />}
        >
          <GitBranch aria-hidden="true" />
          {count}
          <ChevronDown aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          {destinations.map(node => (
            <DropdownMenuItem key={node.id} onClick={() => jump(node.id)} title={node.title}>
              {node.id === rootId ? <MessageSquare aria-hidden="true" /> : <GitBranch aria-hidden="true" />}
              <span dir="auto" className="truncate">{node.title}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </Panel>
  );
}
