import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { Check, X } from "lucide-react";
import { BellIcon } from "@/components/elpis-icons";
import { createContext, useContext, type CSSProperties } from "react";
import { AgentTaskTooltip } from "@/components/agent-task";
import { agentColor } from "@/lib/canvas";
import type { MapNode } from "@/lib/sessions-map";

// React Flow owns each card's single tab stop and selection keys.
export const FocusedSession = createContext<string | undefined>(undefined);

const statuses = {
  working: "running",
  "needs you": "blocked",
  done: "succeeded",
  failed: "failed",
  idle: "idle",
  closed: "closed",
  unknown: "unknown",
};

export function SessionNode({ id, data }: NodeProps<Node<MapNode>>) {
  const status = statuses[data.state] ?? "unknown";
  const meta = (status === "unknown" ? ["unknown", data.model] : [data.model, data.state]).filter(Boolean).join(" · ");
  const focused = useContext(FocusedSession);
  const agentId = (data.kind === "agent" || data.kind === "worker") && data.threadId;
  const card = (
    <div className="agent-node" data-kind="agent" data-wide data-status={status}
      style={{ "--agent-color": agentColor(id, {
        title: data.title, instruction: "", model: null, writeScopes: [], acceptanceCriteria: [],
      }) } as CSSProperties}>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <span className="agent-node-kind">{data.kind.toUpperCase()}</span>
      <strong className="agent-node-title" title={agentId ? undefined : data.title}>{data.title}</strong>
      <small className="agent-node-meta" title={agentId ? undefined : meta}>{meta}</small>
      <span className="agent-node-mark" data-check={status} role="img" aria-label={data.state ?? "unknown"}>
        {status === "succeeded" && <Check size={12} />}
        {status === "failed" && <X size={12} />}
        {status === "blocked" && <BellIcon size={12} />}
        {status === "unknown" && "?"}
      </span>
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  );
  return agentId ? (
    <AgentTaskTooltip sentence id={agentId} taskTitle={data.taskTitle} metadata={meta} keyboardFocused={focused === id}>{card}</AgentTaskTooltip>
  ) : card;
}
