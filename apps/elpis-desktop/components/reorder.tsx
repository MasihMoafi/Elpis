"use client";

import {
  cloneElement,
  useRef,
  type DragEvent,
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactElement,
  type Ref,
} from "react";

type Mark = "before" | "after" | "into";
type Place = { target: string; after: boolean; into: boolean };
type Options = {
  dragType: string;
  order: (id: string) => readonly string[];
  onMove: (id: string, place: Place) => void | Promise<void>;
  canDrop?: (id: string, target: string, place: Place) => boolean;
  dropInto?: (id: string, target: string) => boolean | "middle";
};

/** Chromium can capture the whole composited settings pane when it snapshots a row. */
function setRowDragImage({ currentTarget: row, dataTransfer }: DragEvent<HTMLElement>) {
  const title = row.querySelector(".settings-row-title, .thread-title, .sidebar-group-name")?.textContent?.trim()
    || row.getAttribute("aria-label")?.trim();
  if (!title) return;
  const preview = row.ownerDocument.createElement("span");
  preview.className = "reorder-preview hud-cut";
  preview.dir = "auto";
  preview.setAttribute("aria-hidden", "true");
  preview.textContent = title;
  row.ownerDocument.body.append(preview);
  // The browser takes the snapshot after dragstart has finished.
  requestAnimationFrame(() => preview.remove());
  dataTransfer.setDragImage(preview, 12, 12);
}

/** The chat list's native drag interaction. Lists own their membership and save transaction; every row shares
 * the preview, insertion line, cancellation and keyboard movement. No wrapper changes the row or its menu. */
export function useReorder({ dragType, order, onMove, canDrop = () => true, dropInto = () => false }: Options) {
  // Native drag feedback only touches the source and destination, even for long lists.
  const dragging = useRef<{ id: string; source: HTMLElement; target: HTMLElement | null } | null>(null);
  const clearPreview = () => {
    const drag = dragging.current;
    if (!drag?.target) return;
    delete drag.target.dataset.drop;
    delete drag.target.dataset.dropTarget;
    delete drag.source.dataset.dragging;
    drag.target = null;
  };
  const clear = () => {
    clearPreview();
    dragging.current = null;
  };
  const allowed = (id: string, place: Place) => id !== place.target && canDrop(id, place.target, place);
  function targetProps(key: string, into = false) {
    const markAt = (event: DragEvent<HTMLElement>, id: string): Mark => {
      if (into) return "into";
      const nest = dropInto(id, key);
      if (nest === true) return "into";
      const box = event.currentTarget.getBoundingClientRect(),
        fraction = (event.clientY - box.top) / box.height;
      if (nest === "middle" && fraction > 0.25 && fraction < 0.75) return "into";
      return fraction > 0.5 ? "after" : "before";
    };
    const over = (event: DragEvent<HTMLElement>) => {
      const drag = dragging.current;
      if (!drag || !event.dataTransfer.types.includes(dragType)) return;
      const mark = markAt(event, drag.id),
        place = { target: key, after: mark === "after", into: mark === "into" };
      if (!allowed(drag.id, place)) {
        clearPreview();
        event.stopPropagation();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = "move";
      const target = event.currentTarget;
      if (drag.target !== target) {
        clearPreview();
        drag.target = target;
        drag.source.dataset.dragging = "";
      } else if (target.dataset.drop === mark) return;
      target.dataset.drop = mark;
      if (mark === "into") target.dataset.dropTarget = "true";
      else delete target.dataset.dropTarget;
    };
    return {
      "data-reorder": "target",
      onDragEnter: over,
      onDragOver: over,
      onDragLeave: (event: DragEvent<HTMLElement>) => {
        if (dragging.current?.target !== event.currentTarget) return;
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) clearPreview();
      },
      onDrop: (event: DragEvent<HTMLElement>) => {
        const id = dragging.current?.id,
          mark = id ? markAt(event, id) : null;
        const place = { target: key, after: mark === "after", into: mark === "into" };
        const accept = !!id && event.dataTransfer.types.includes(dragType) && allowed(id, place);
        clear();
        if (!id || !event.dataTransfer.types.includes(dragType)) return;
        if (!accept) {
          event.stopPropagation();
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        void onMove(id, place);
      },
    };
  }
  function itemProps(id: string) {
    return {
      ...targetProps(id),
      "data-reorder": "item",
      draggable: true,
      "aria-keyshortcuts": "Alt+ArrowUp Alt+ArrowDown",
      onDragStart: (event: DragEvent<HTMLElement>) => {
        clearPreview();
        dragging.current = { id, source: event.currentTarget, target: null };
        event.stopPropagation();
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData(dragType, id);
        setRowDragImage(event);
      },
      onDragEnd: clear,
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
        if (
          !event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          (event.key !== "ArrowUp" && event.key !== "ArrowDown")
        )
          return;
        if ((event.target as HTMLElement).closest('input, textarea, select, [contenteditable="true"]')) return;
        event.preventDefault();
        event.stopPropagation();
        const ids = order(id),
          at = ids.indexOf(id),
          by = event.key === "ArrowUp" ? -1 : 1;
        const target = at < 0 ? undefined : ids[at + by];
        if (!target) return;
        const place = { target, after: by > 0, into: dropInto(id, target) === true };
        if (!allowed(id, place)) return;
        const focused = document.activeElement;
        const saved = onMove(id, place);
        void Promise.resolve(saved).then(() =>
          requestAnimationFrame(() => {
            if (focused instanceof HTMLElement && document.activeElement === document.body) {
              const next = focused.isConnected ? focused : focused.id ? document.getElementById(focused.id) : null;
              next?.focus();
            }
          }),
        );
      },
    };
  }
  return { targetProps, itemProps };
}

export function ReorderItem({
  reorder,
  itemId,
  enabled = true,
  render,
  ...props
}: {
  reorder: ReturnType<typeof useReorder>;
  itemId: string;
  enabled?: boolean;
  render: ReactElement<HTMLAttributes<HTMLElement>>;
  ref?: Ref<HTMLElement>;
} & HTMLAttributes<HTMLElement>) {
  const bindings = enabled ? reorder.itemProps(itemId) : undefined;
  return cloneElement(render, {
    ...props,
    ...bindings,
    style: { ...render.props.style, ...props.style },
    className: [render.props.className, props.className].filter(Boolean).join(" "),
    onKeyDown: event => {
      bindings?.onKeyDown(event);
      if (!event.defaultPrevented) (props.onKeyDown ?? render.props.onKeyDown)?.(event);
    },
  });
}
