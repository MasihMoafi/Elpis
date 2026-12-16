import { type CanvasGraph } from "@/lib/canvas";

/** Older document workflows saved the original request in Mother's brief. */
export const plannedRequestOf = (graph: CanvasGraph) => {
  const document = graph.result && (graph.planningPattern === "translate" || graph.planningPattern === "transcribe");
  return graph.plannedRequest ?? (document ? graph.mother?.brief : undefined);
};

export const requestChanged = (graph: CanvasGraph) => {
  const planned = plannedRequestOf(graph);
  return typeof planned === "string" && graph.request?.trim() !== planned.trim();
};

/** Auto-arrange may move cards while Run waits for the repository or root chat. */
export const launchKey = (graph: CanvasGraph) =>
  JSON.stringify({
    ...graph,
    nodes: graph.nodes.filter(node => node.type === "agent").map(({ id, data }) => ({ id, data })),
    frames: undefined,
    minimap: undefined,
  });

/** A board's structure, without positions: its agents and wires. */
export const shapeKey = (graph: CanvasGraph) =>
  `${graph.nodes
    .filter(node => node.type === "agent")
    .map(node => node.id)
    .join(",")}|${graph.edges.map(edge => `${edge.id}${edge.kind ?? ""}`).join(",")}`;

/** Measurements belong to the renderer, not to an undoable user edit. */
export const editKey = (graph: CanvasGraph) =>
  JSON.stringify({
    ...graph,
    nodes: graph.nodes.map(({ id, type, position, isoPosition, data }) => ({ id, type, position, isoPosition, data })),
  });
