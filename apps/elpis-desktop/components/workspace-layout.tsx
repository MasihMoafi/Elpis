"use client";

import { createContext, useContext, useState, type CSSProperties, type ReactNode } from "react";
import { useHasActiveFile } from "@/lib/files-pane";
import { SIDEBAR } from "@/lib/use-appearance";
import { ResizeEdge } from "./resize-edge";
import { sideMinWidth, type Item } from "./use-side-panel";

type WidthGroup = "chooser" | "drawing" | "tree" | "content";
type Divider = { width: number | null; min: number; onResize: (width: number) => void };
const DividerContext = createContext<Divider | null>(null);

/** Only the grid and divider need to change when a file opens or the user drags the edge.
 * Keep chat and the rest of the workspace as children supplied by the shell. */
export function WorkspaceLayout({ className, shown, split, cwd, children }: {
  className: string;
  shown: Item | null;
  split: boolean;
  cwd: string;
  children: ReactNode;
}) {
  const hasFile = useHasActiveFile(shown?.kind === "files" ? cwd : "");
  const [widths, setWidths] = useState<Partial<Record<WidthGroup, number>>>({});
  const group = !shown ? "chooser" : shown.kind === "drawing" ? "drawing"
    : shown.kind === "files" && !hasFile ? "tree" : "content";
  const initial = group === "drawing" ? 600 : group === "content" && shown?.kind === "files" ? 640 : null;
  const width = widths[group] ?? initial;
  const min = sideMinWidth(shown);
  const onResize = (next: number) => setWidths(previous => ({ ...previous, [group]: next }));
  const style: CSSProperties & Record<`--${string}`, string | undefined> = {
    "--side-min": `${min}px`,
    "--side-w": width === null ? undefined : `clamp(${min}px, ${width}px, 70%)`,
  };
  return (
    <main className={className} style={split ? style : undefined}>
      <DividerContext.Provider value={{ width, min, onResize }}>{children}</DividerContext.Provider>
    </main>
  );
}

export function SidePanelDivider({ onClose, onDraggingChange }: {
  onClose: () => void;
  onDraggingChange: (dragging: boolean) => void;
}) {
  const size = useContext(DividerContext);
  if (!size) throw new Error("The side panel divider needs a workspace layout.");
  return (
    <ResizeEdge
      {...size}
      className="side-resize"
      label="Resize side panel"
      initial={SIDEBAR.initial}
      grows="left"
      step={32}
      onClose={onClose}
      onDraggingChange={onDraggingChange}
    />
  );
}
