import type { Edge } from "@xyflow/react";
import { AgentsIcon, ChatIcon } from "@/components/elpis-icons";
import type { MapNode } from "@/lib/sessions-map";

const categories = {
  team: { name: "Team", color: "var(--muted-foreground)" },
  chat: { name: "Chat", color: "var(--map-chat)", icon: ChatIcon },
  agents: { name: "Agent to agent", color: "var(--map-agents)", icon: AgentsIcon },
  dependency: { name: "Dependency", color: "var(--warning)" },
};

type Kind = keyof typeof categories;
export const messageMark = (agents: boolean) => agents ? categories.agents : categories.chat;
export const dependencyMark = categories.dependency;

export function agentEndpoint(node: MapNode) {
  return node.kind === "agent" || node.kind === "worker";
}

export function ConnectionKey({ edges }: { edges: Edge[] }) {
  const active = new Set<Kind>();
  for (const edge of edges) {
    if (edge.type === "message") active.add(edge.data?.agents ? "agents" : "chat");
    else active.add(edge.type === "smoothstep" ? "dependency" : "team");
  }
  if (!active.size || (active.size === 1 && active.has("team"))) return null;
  return (
    <span role="group" aria-label="Map connections" className="map-connection-key flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
      {(Object.keys(categories) as Kind[]).filter(key => active.has(key)).map(key => {
        const mark = categories[key];
        const Icon = "icon" in mark ? mark.icon : undefined;
        return <span key={key} className="inline-flex items-center gap-1" style={{ color: mark.color }}>
          <span aria-hidden="true" className="map-key-line" data-kind={key} />
          {Icon && <Icon size={16} aria-hidden="true" />}{mark.name}
        </span>;
      })}
    </span>
  );
}
