import { useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { ChevronRight, ListFilter } from "lucide-react";
import { AgentTaskTooltip, agentAction } from "@/components/agent-task";
import { AgentIdentity } from "@/components/agent-identity";
import { AgentsIcon } from "@/components/elpis-icons";
import { Button } from "@/components/ui/button";
import { agentModelLabel, title, type Model, type Thread } from "@/lib/api";
import { teamParentId } from "@/lib/agent-family";
import { Tooltip } from "@/components/ui/tooltip";
import "@/components/chat-team-panel.css";
import { agentState, stateLabels } from "@/lib/agents";

export function ChatTeamPanel({
  selected,
  teamRoot,
  team,
  workingTeam,
  shownTeam,
  workingAgentsOnly,
  setWorkingAgentsOnly,
  waitingIds,
  activity,
  models,
  agentColours,
  openById,
  openThread,
}: {
  selected: Thread;
  teamRoot: Thread;
  team: Thread[];
  workingTeam: Thread[];
  shownTeam: Thread[];
  workingAgentsOnly: boolean;
  setWorkingAgentsOnly: Dispatch<SetStateAction<boolean>>;
  waitingIds: Set<string>;
  activity: Record<string, string>;
  models: Model[];
  agentColours: Map<string, number>;
  openById: (id: string) => Promise<void>;
  openThread: (thread: Thread) => Promise<void>;
}) {
  const [expansion, setExpansion] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const byId = new Map(team.map(thread => [thread.id, thread]));
  const children = new Map<string, Thread[]>();
  // A deliberately moved agent may belong to a different panel. Keep its actual
  // descendants together, without inventing a connection to an unrelated lead.
  const owner = (thread: Thread) => {
    const parent = teamParentId(thread);
    return parent && byId.has(parent) ? parent : teamRoot.id;
  };
  for (const thread of byId.values()) {
    const parent = owner(thread);
    const group = children.get(parent) ?? [];
    group.push(thread);
    children.set(parent, group);
  }
  const visible = new Set<string>();
  for (const member of shownTeam) {
    let current: Thread | undefined = member;
    while (current && !visible.has(current.id)) {
      visible.add(current.id);
      current = byId.get(owner(current));
    }
  }
  const direct = (id: string) => children.get(id) ?? [];
  const included = (thread: Thread) => visible.has(thread.id);
  // The filter determines the initial view. Deliberately opening a lead reveals all its reports.
  const leads = [...children.keys()].filter(id => visible.has(id));
  const isExpanded = (id: string) => expansion.get(id) ?? direct(id).some(included);
  // A collapsed lead hides the open state retained by its descendants.
  const allClosed = !direct(teamRoot.id).some(thread => included(thread) && direct(thread.id).length > 0 && isExpanded(thread.id));
  const rootReports = direct(teamRoot.id).filter(thread => teamParentId(thread) === teamRoot.id).length;
  const nested = children.size > 1;
  function expand(ids: string[], open: boolean) {
    setExpansion(previous => {
      const next = new Map(previous);
      for (const id of ids) next.set(id, open);
      return next;
    });
  }
  function branch(thread: Thread): ReactNode {
    const state = agentState(thread, waitingIds);
    const runtime = agentModelLabel(thread, models);
    const name = title(thread);
    const task = state === "working" ? agentAction(activity[thread.id]) : undefined;
    const reports = direct(thread.id);
    const expanded = isExpanded(thread.id);
    const shown = expansion.get(thread.id) ? reports : reports.filter(included);
    const parent = byId.get(owner(thread));
    const placement = parent ? `Under ${title(parent)}` : teamParentId(thread) !== teamRoot.id ? "Moved here" : undefined;
    const metadata = [stateLabels[state], runtime, placement].filter(Boolean).join(" · ");
    const countLabel = `${reports.length} ${reports.length === 1 ? "agent" : "agents"} reporting directly to ${name}`;
    const count = reports.length > 0 && <span className="text-xs tabular-nums text-muted-foreground">{reports.length}</span>;
    return (
      <li key={thread.id} className="team-branch" data-agent-id={thread.id}>
        <div className="flex min-w-0 items-center">
          <AgentTaskTooltip id={thread.id} metadata={metadata}>
            <Button
              variant="surface"
              data-slot="team-row"
              data-thread-id={thread.id}
              className={`team-row min-w-0 flex-1 ${state}${selected.id === thread.id ? " active" : ""}`}
              aria-current={selected.id === thread.id ? "page" : undefined}
              onClick={() => void openThread(thread)}
            >
              <span className="team-state" aria-label={stateLabels[state]}><i /></span>
              <AgentIdentity
                compact
                id={thread.id}
                colourSlot={agentColours.get(thread.id)}
                name={name}
                nameClassName="team-title"
                {...(!nested && team.length === 1 && runtime ? { role: runtime } : {})}
                detail={nested ? stateLabels[state] : task ?? stateLabels[state]}
              />
            </Button>
          </AgentTaskTooltip>
          {reports.length > 0 && (
            <Tooltip content={countLabel} detail={shown.length < reports.length ? `${shown.length} shown with this filter` : undefined}>
              <Button
                variant="ghost"
                size="sm"
                className="gap-1 px-1"
                aria-expanded={expanded}
                aria-label={`${expanded ? "Collapse" : "Expand"} ${name}`}
                aria-description={countLabel}
                onClick={() => expand([thread.id], !expanded)}
              >
                {count}
                <ChevronRight className={expanded ? "rotate-90" : ""} aria-hidden="true" />
              </Button>
            </Tooltip>
          )}
        </div>
        {expanded && shown.length > 0 && (
          <ul className="team-children" aria-label={`Agents under ${name}`}>{shown.map(branch)}</ul>
        )}
      </li>
    );
  }
  return (
    <aside className="team-panel" aria-label="Agents in this chat">
      <div className="team-heading">
        <span className="inline-flex items-center gap-2">
          <AgentsIcon size={16} />
          Agents
        </span>
        <span className="inline-flex items-center gap-1">
          <small>
            {workingTeam.length} working · {team.length} total
          </small>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Working agents only"
            aria-pressed={workingAgentsOnly}
            title={workingAgentsOnly ? "Show all agents" : "Show working agents only"}
            className={workingAgentsOnly ? "text-primary" : "text-muted-foreground"}
            onClick={() => { setExpansion(new Map()); setWorkingAgentsOnly(value => !value); }}
          >
            {/* The Recents filter turned upside down (Masih, 31 Oct: "a simple ^ opposite of this ^"). */}
            <ListFilter size={16} className="-scale-y-100" aria-hidden="true" />
          </Button>
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Button
          variant="surface"
          data-slot="team-row"
          className={`team-row root min-w-0 flex-1${selected.id === teamRoot.id ? " active" : ""}`}
          onClick={() => void openById(teamRoot.id)}
          title={title(teamRoot)}
        >
          <span className="team-state"><i /></span>
          <span className="team-title">{title(teamRoot)}</span>
          <small>Main chat{nested ? ` · ${rootReports} direct` : ""}</small>
        </Button>
        {leads.length > 1 && (
          <Button variant="ghost" size="xs" onClick={() => expand(leads, allClosed)}>
            {allClosed ? "Expand all" : "Collapse all"}
          </Button>
        )}
      </div>
      {workingAgentsOnly && !shownTeam.length && (
        <p className="px-2 text-xs text-muted-foreground">No working agents</p>
      )}
      <ul className="team-list" key={teamRoot.id} aria-label="Agent hierarchy">
        {direct(teamRoot.id).filter(included).map(branch)}
      </ul>
    </aside>
  );
}
