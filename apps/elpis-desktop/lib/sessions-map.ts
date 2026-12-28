export type MapState = "working" | "needs you" | "done" | "failed" | "idle" | "closed" | "unknown";
export type MapNode = {
  id: string;
  kind: "router" | "worker" | "chat" | "agent" | "workflow";
  title: string;
  /** Recorded assignment, without a chat preview fallback. */
  taskTitle?: string;
  state: MapState;
  model?: string;
  threadId?: string;
};

export type SessionsGraph = {
  nodes: (MapNode & { updatedAt?: number })[];
  /** A native parent link has neither a group relation nor a message/dependency type. */
  edges: { source: string; target: string; relation?: "ticket" | "workflow"; type?: string | undefined }[];
};

type TeamBranch = { node: MapNode; working: number; waiting: number; total: number; members: MapNode[] };

export function matchesTeamMember(node: MapNode, query: string): boolean {
  const term = query.trim().toLowerCase();
  return !term || node.title.toLowerCase().includes(term) || !!node.taskTitle?.toLowerCase().includes(term);
}

/** Search keeps each matching descendant under its direct lead, with counts for the whole branch. */
export function teamBranches(graph: SessionsGraph, rootId: string, query = "") {
  const byId = new Map(graph.nodes.map(node => [node.id, node]));
  const children = new Map<string, MapNode[]>();
  for (const { source, target, type, relation } of graph.edges) {
    const node = byId.get(target);
    if (relation || type !== undefined || !node || !byId.has(source)) continue;
    const group = children.get(source) ?? [];
    group.push(node);
    children.set(source, group);
  }
  const teams: TeamBranch[] = [], inactiveTeams: TeamBranch[] = [];
  const solo: MapNode[] = [], inactiveSolo: MapNode[] = [];
  const seen = new Set([rootId]);
  for (const node of children.get(rootId) ?? []) {
    if (seen.has(node.id)) continue;
    seen.add(node.id);
    const branch = [node];
    let working = 0, waiting = 0;
    for (const member of branch) {
      if (member.state === "working") working++;
      if (member.state === "needs you") waiting++;
      for (const child of children.get(member.id) ?? []) {
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        branch.push(child);
      }
    }
    const active = working || waiting;
    if (branch.length === 1) {
      if (matchesTeamMember(node, query)) (active ? solo : inactiveSolo).push(node);
      continue;
    }
    const showAll = matchesTeamMember(node, query);
    const members = branch.filter((member, index) => index > 0 && (showAll || matchesTeamMember(member, query)));
    if (members.length) (active ? teams : inactiveTeams).push({ node, working, waiting, total: branch.length, members });
  }
  return { teams: teams.concat(inactiveTeams), solo: solo.concat(inactiveSolo) };
}

export type TeamScope = { value: string; label: string; members: Set<string>; lead?: boolean };
type RunGroup = { id: string; name: string; members: string[] };

/** A recorded workflow has explicit membership. Ad hoc groups use their actual
 * direct lead and descendant count, never timestamps or similar chat names. */
export function teamScopes(graph: SessionsGraph, runs: RunGroup[] = []): TeamScope[] {
  const root = graph.nodes[0];
  if (!root) return [];
  const { teams, solo } = teamBranches(graph, root.id);
  const scopes: TeamScope[] = [];
  const add = (value: string, label: string, members: Iterable<string>, lead = false) => {
    const ids = new Set(members);
    ids.add(root.id);
    if (ids.size > 1) scopes.push({ value, label, members: ids, lead });
  };
  add("all", "All agents", graph.nodes.map(node => node.id));
  const byThread = new Map(graph.nodes.map(node => [node.threadId, node.id]));
  const parents = new Map(graph.edges.filter(edge => !edge.relation && !edge.type).map(edge => [edge.target, edge.source]));
  for (const run of runs) {
    const ids = new Set<string>();
    for (const member of run.members) {
      let id = byThread.get(member);
      while (id && !ids.has(id)) { ids.add(id); id = parents.get(id); }
    }
    add("run:" + run.id, run.name, ids);
  }
  const sizes = new Map<number, string[]>();
  for (const team of teams) {
    const ids = sizes.get(team.total) ?? [];
    ids.push(team.node.id, ...team.members.map(member => member.id));
    sizes.set(team.total, ids);
  }
  if (teams.length && solo.length) add("teams", "Teams only", Array.from(sizes.values()).flat());
  for (const [size, ids] of sizes) {
    if (ids.length > size) add("size:" + size, ids.length / size + " teams of " + size, ids);
  }
  if (teams.length) add("solo", "Solo agents", solo.map(node => node.id));
  for (const { node, members, total } of teams) {
    add(node.id, node.title + " · " + total, [node.id, ...members.map(member => member.id)], true);
  }
  return scopes;
}

/** Rebuild the union from live branches so a new child follows its selected lead. */
export function selectedTeams(scopes: TeamScope[], leads: readonly string[]): TeamScope | undefined {
  const chosen = scopes.filter(scope => scope.lead && leads.includes(scope.value));
  if (chosen.length < 2) return chosen[0];
  const members = new Set(chosen.flatMap(scope => Array.from(scope.members)));
  return {
    value: "picked:" + JSON.stringify(chosen.map(scope => scope.value).sort()),
    label: chosen.length + " teams · " + (members.size - 1) + " agents",
    members,
  };
}

export function scopedTeam(graph: SessionsGraph, scope?: TeamScope): SessionsGraph {
  if (!scope || scope.value === "all") return graph;
  const { members } = scope;
  return { nodes: graph.nodes.filter(node => members.has(node.id)),
    edges: graph.edges.filter(edge => members.has(edge.source) && members.has(edge.target)) };
}

/** The map's grid: a card is 260 px wide with a title of up to two lines (`.agent-node[data-wide]`). */
export const SESSION_ROW = 130;
const CARD_WIDTH = 260, COLUMN = CARD_WIDTH + 70,
  GROUP_GAP = 40,
  SINGLES_PER_ROW = 3;

type Group = { ids: { id: string; depth: number; row: number }[]; activity: number; leaves: number };

/** Stack groups with a clear gap, the most recently active first. */
export function layoutSessions(graph: SessionsGraph) {
  const byId = new Map(graph.nodes.map(node => [node.id, node]));
  const children = new Map<string, string[]>(), incoming = new Set<string>();
  const nested = new Set<string>(), parented = new Set<string>();
  for (const { source, target, type, relation } of graph.edges) {
    if (type || relation || !byId.has(source) || !byId.has(target)) continue;
    parented.add(target);
    if (byId.get(source)?.kind === "agent" && byId.get(target)?.kind === "agent") {
      nested.add(source);
      nested.add(target);
    }
  }
  for (const { source, target, type, relation } of graph.edges) {
    if (!byId.has(source) || !byId.has(target)) continue;
    // A group can position a standalone member, but its recorded parent always takes precedence.
    if (relation && parented.has(target)) continue;
    // Messages and dependencies still draw wires, but cannot reparent team members.
    if (type && (parented.has(source) || parented.has(target) || nested.has(source) || nested.has(target))) continue;
    const siblings = children.get(source) ?? [];
    siblings.push(target);
    children.set(source, siblings);
    incoming.add(target);
  }
  const visited = new Set<string>();
  const groups: Group[] = [];
  const walk = (id: string, depth: number, group: Group) => {
    if (visited.has(id)) return;
    visited.add(id);
    const first = group.leaves;
    const card = { id, depth, row: first };
    group.ids.push(card);
    group.activity = Math.max(group.activity, byId.get(id)?.updatedAt ?? 0);
    for (const child of children.get(id) ?? []) walk(child, depth + 1, group);
    // Each sibling subtree owns a disjoint run of rows. Center its lead over that run.
    if (group.leaves === first) group.leaves++;
    card.row = (first + group.leaves - 1) / 2;
  };
  const roots = [...graph.nodes.filter(node => !incoming.has(node.id)), ...graph.nodes];
  for (const root of roots) {
    if (visited.has(root.id)) continue;
    const group: Group = { ids: [], activity: 0, leaves: 0 };
    walk(root.id, 0, group);
    groups.push(group);
  }
  groups.sort((a, b) => b.activity - a.activity);
  const place = (id: string, x: number, y: number) => {
    const data = byId.get(id)!;
    return {
      id, type: "session", position: { x, y }, data, focusable: !!data.threadId,
      ...(data.threadId ? { ariaRole: "button" as const, ariaLabel: `${data.title}, ${data.kind}, ${data.state}` } : {}),
    };
  };
  let top = 0;
  const trees = groups.filter(group => group.ids.length > 1).flatMap(group => {
    if (group.ids.some(({ id }) => nested.has(id))) {
      const gap = Math.min(CARD_WIDTH, Math.round(CARD_WIDTH * (0.4 + Math.log2(group.leaves) * 0.06)));
      const cards = group.ids.map(({ id, depth, row }) => place(id, depth * (CARD_WIDTH + gap), top + row * SESSION_ROW));
      top += group.leaves * SESSION_ROW + GROUP_GAP;
      return cards;
    }
    const slots = new Map<number, number>();
    const result = group.ids.map(({ id, depth }) => {
      const slot = slots.get(depth) ?? 0;
      slots.set(depth, slot + 1);
      return place(id, depth * COLUMN, top + slot * SESSION_ROW);
    });
    top += Math.max(...slots.values()) * SESSION_ROW + GROUP_GAP;
    return result;
  });
  // Sessions that started nobody sit together in rows, so a long history is not one tall column.
  const singles = groups
    .filter(group => group.ids.length === 1)
    .map((group, index) =>
      place(group.ids[0]!.id, (index % SINGLES_PER_ROW) * COLUMN, top + Math.floor(index / SINGLES_PER_ROW) * SESSION_ROW),
    );
  return [...trees, ...singles];
}

/**
 * The cards of a new reading, each keeping the size the map measured for it. A card laid out again without its size
 * is hidden until it is measured again, and stays hidden when a second reading lands before that.
 */
export function keepMeasured<Card extends { id: string; measured?: { width?: number; height?: number } }>(
  next: Card[],
  current: Card[],
): Card[] {
  const sizes = new Map(current.map(card => [card.id, card.measured]));
  return next.map(card => {
    const measured = sizes.get(card.id);
    return measured ? { ...card, measured } : card;
  });
}
