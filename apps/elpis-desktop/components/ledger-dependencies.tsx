"use client";

import { type CSSProperties, memo, type ReactElement, useMemo } from "react";
import { Button } from "@/components/ui/button";
import { dependencyLayout, dependencyPath, dependencyRowHeight } from "@/lib/ledger-dependencies";
import type { LedgerFlowTask } from "@/lib/ledger-flow";
import "./ledger-dependencies.css";

type Props = {
  tasks: LedgerFlowTask[];
  visible: LedgerFlowTask[];
  selected: string;
  onPick: (id: string) => void;
};

export const LedgerDependencies = memo(function LedgerDependencies({ tasks, visible, selected, onPick }: Props) {
  const { width, height, nodes, edges } = useMemo(() => dependencyLayout(tasks, visible), [tasks, visible]);
  const path = useMemo(() => dependencyPath(tasks, selected), [tasks, selected]);
  // Branches can share a lane. Paint the highlighted route last so it stays visible.
  const active: ReactElement[] = [];
  const background: ReactElement[] = [];
  for (const edge of edges) {
    const highlighted = path.has(edge.from) && path.has(edge.to);
    const layer = highlighted ? active : background;
    layer.push(
      <path
        key={`${edge.from}:${edge.to}`}
        d={edge.d}
        data-priority={edge.priority}
        data-active={highlighted || undefined}
      />,
    );
  }
  const geometry = {
    "--ledger-lanes": `${width}px`,
    "--ledger-row-height": `${dependencyRowHeight}px`,
  } as CSSProperties;

  return (
    <section className="ledger-dependencies" aria-label="Task dependencies">
      <div className="ledger-dependency-map" style={geometry}>
        <svg className="ledger-dependency-links" width={width} height={height} aria-hidden="true">
          {background}
          {active}
        </svg>
        {nodes.map(({ task, x, context }) => {
          const title = task.title.trim() || task.id;
          const area = task.area.trim() || "Unassigned";
          return (
            <Button
              key={task.id}
              variant="surface"
              className="ledger-dependency-node"
              style={{ "--ledger-x": `${x}px` } as CSSProperties}
              data-pick={task.id}
              data-priority={task.priority}
              data-group={task.group}
              data-context={context || undefined}
              data-active={path.has(task.id) || undefined}
              aria-pressed={selected === task.id}
              onClick={() => onPick(task.id)}
            >
              <span className="ledger-dependency-dot" aria-hidden="true" />
              <span className="ledger-dependency-copy">
                <span className="ledger-dependency-title" dir="auto" title={title}>{title}</span>
                <span className="ledger-dependency-meta" title={`${task.status} · ${task.priorityLabel} · ${area}`}>
                  <bdi>{task.status}</bdi> · {task.priorityLabel} · <bdi>{area}</bdi>
                </span>
              </span>
              {context && <span className="sr-only">Prerequisite outside the current filters</span>}
            </Button>
          );
        })}
      </div>
    </section>
  );
});
