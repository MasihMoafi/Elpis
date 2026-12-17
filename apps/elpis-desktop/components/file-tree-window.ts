import { useLayoutEffect, useState, type RefObject } from "react";
import type { Row } from "@/lib/files-pane";

type Gap = { kind: "gap"; start: number; count: number };
const overscan = 8;

// Keep the tab stop, keyboard focus and the first row mounted even when the
// pointer scrolls elsewhere. A reply can reveal the selected path directly.
export function useTreeWindow(
  box: RefObject<HTMLDivElement | null>,
  rows: Row[],
  enabled: boolean,
  stop: string | null | undefined,
  focus: string | null,
): (Row | Gap)[] {
  const [range, setRange] = useState({ start: 0, end: 40 });
  const firstPath = rows[0]?.kind === "entry" ? rows[0].path : undefined;
  useLayoutEffect(() => {
    const list = box.current;
    const first = list?.firstElementChild;
    if (!list || !first) return;
    let viewport = list.clientHeight;
    let height = enabled ? first.getBoundingClientRect().height : 0;
    const update = () => {
      if (!height) return;
      const start = Math.max(0, Math.floor(list.scrollTop / height) - overscan);
      const end = Math.ceil((list.scrollTop + list.clientHeight) / height) + overscan;
      setRange(old => old.start === start && old.end === end ? old : { start, end });
    };
    const observer = new ResizeObserver(() => {
      // Full view can shorten the list just after a link reveals its file.
      // Keep that row visible only if the user hasn't scrolled away from it.
      const next = list.clientHeight;
      if (next && next < viewport) {
        const active = list.querySelector('[role="treeitem"]:focus') ?? list.querySelector('[aria-selected="true"]');
        if (active) {
          const bottom = active.getBoundingClientRect().bottom - list.getBoundingClientRect().top;
          if (bottom > next && bottom <= viewport + 1) list.scrollTop += Math.ceil(bottom - next);
        }
      }
      viewport = next;
      if (enabled) {
        height = first.getBoundingClientRect().height;
        update();
      }
    });
    observer.observe(list);
    if (enabled) {
      observer.observe(first);
      list.addEventListener("scroll", update, { passive: true });
      update();
    }
    return () => {
      observer.disconnect();
      list.removeEventListener("scroll", update);
    };
  }, [box, enabled, rows.length, firstPath]);

  if (!enabled) return rows;
  const visible: (Row | Gap)[] = [];
  let next = 0;
  rows.forEach((row, index) => {
    if (index && (index < range.start || index >= range.end) &&
        !(row.kind === "entry" && (row.path === stop || row.path === focus))) return;
    if (index > next) visible.push({ kind: "gap", start: next, count: index - next });
    visible.push(row);
    next = index + 1;
  });
  if (next < rows.length) visible.push({ kind: "gap", start: next, count: rows.length - next });
  return visible;
}
