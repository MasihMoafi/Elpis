"use client";

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { appStorage } from "@/lib/projects";
import { errorText } from "@/lib/error-text.mts";
import type { CompanionState } from "./matilda-companion-state";
import { savedPlace, chromeBottom, BEHIND, sized, FLOAT_KEY, SIZE, watchSavedPlace } from "./matilda-companion-shared";
import { minPanelWidth, panelSize, type PanelSize } from "./matilda-place";

const phone = { width: 320, height: 658 };

const PANEL_HEIGHT = 180, GAP = 12, EDGE = 4;
const sideRoom = () => minPanelWidth + GAP + EDGE;
const reserved = '.composer > [role="alert"], .composer-controls';

export function useCompanionPlacement(previous: CompanionState) {
  const { setError, suppressClick, state } = previous;
  // `place` is where she was put, and is what is saved. `shown` fits it to the window and keeps her off native browser
  // pages (they sit above the app renderer); fitting never rewrites `place`, so she goes back to it when there is room.
  const [place, setPlace] = useState(savedPlace),
    [shown, setShown] = useState({ left: 0, top: 0 });
  const placeRef = useRef(place);
  const sizing = useRef<{ id: number; x: number; y: number; box: PanelSize } | null>(null);
  const [preview, setPreview] = useState<PanelSize>();
  const [, refreshWindow] = useState(0);
  placeRef.current = place;
  const shownRef = useRef(shown);
  // A Workflows side panel goes over her: she stays where she was put and is cut off at its edge, so its Done and Run
  // buttons stay clickable (1 Nov: she covered them). Pages keep her place (the stays-put rule).
  const [hidden, setHidden] = useState(0);
  const [toolbarInset, setToolbarInset] = useState(EDGE);
  const drag = useRef<{
    x: number;
    y: number;
    left: number;
    top: number;
    size: number;
    resize: boolean;
    moved: boolean;
  } | null>(null);
  const fit = () => {
    const { right, bottom, size } = placeRef.current;
    const whole = (value: number, min: number, max: number) =>
      Math.min(Math.max(Math.round(value), min), Math.max(min, Math.floor(max)));
    const chrome = chromeBottom();
    let left = whole(innerWidth - right - size, 0, innerWidth - size);
    let top = whole(innerHeight - bottom - size, chrome, innerHeight - size);
    // While she is dragged the page steps aside (browser-panel.tsx), so she follows the pointer over it; on release she
    // settles beside it (10 Nov recording: she jumped away from the pointer and slid under the page).
    // She keeps clear of the whole panel: above its page is the panel's own toolbar, where she sat half-hidden (10 Nov).
    const pages = drag.current?.moved ? [] : document.querySelectorAll(".browser-panel");
    for (const element of pages) {
      const pane = element.getBoundingClientRect();
      if (
        !pane.width ||
        !pane.height ||
        left >= pane.right ||
        left + size <= pane.left ||
        top >= pane.bottom ||
        top + size <= pane.top
      )
        continue;
      left = Math.max(0, Math.floor(pane.left - size - 4));
    }
    // The sidebar, zoom and chat width can leave no gutter even in a wide window.
    // Fit against the actual composer without overwriting the saved position.
    // The safe height belongs to the window. Moving the portrait must never resize the chat.
    const bar = document.querySelector(".composer-wrap .composer-controls")?.getBoundingClientRect();
    // Keep the last measured clearance across pages without a composer. Store
    // the distance from the bottom so a resize still follows the window edge.
    if (bar?.height) setToolbarInset(innerHeight - Math.floor(bar.top) + 8);
    if (!drag.current?.moved && !previous.chatOpen) {
      for (const form of document.querySelectorAll(".composer-wrap .composer")) {
        const box = form.getBoundingClientRect();
        if (!box.width || !box.height || box.left >= left + size || box.right <= left) continue;
        const controls = form.querySelector(reserved)?.getBoundingClientRect();
        if (!controls?.height) continue;
        const ceiling = Math.floor(controls.top) - 8;
        // Keep the draft clear too when there is room above it, including a
        // side-by-side popup in a short desktop window.
        const overDraft = Math.floor(box.top) - 8;
        const beside = Math.max(left, innerWidth - left - size) >= sideRoom();
        const needed = PANEL_HEIGHT + (beside ? 0 : GAP + EDGE + size);
        // When neither layout fits above the controls, keep the portrait away
        // from Send and let the popover open below it over the available window.
        if (!beside && ceiling - chrome < needed) {
          if (top + size > ceiling) top = chrome + EDGE;
          continue;
        }
        top = Math.min(top, Math.max(chrome, (overDraft - chrome >= needed ? overDraft : ceiling) - size));
      }
    }
    let under = 0;
    for (const element of document.querySelectorAll(BEHIND)) {
      const pane = element.getBoundingClientRect();
      if (
        !pane.width ||
        !pane.height ||
        left >= pane.right ||
        left + size <= pane.left ||
        top >= pane.bottom ||
        top + size <= pane.top
      )
        continue;
      under = Math.max(under, Math.ceil(left + size - pane.left));
    }
    setHidden(Math.min(under, size));
    if (left === shownRef.current.left && top === shownRef.current.top) return;
    shownRef.current = { left, top };
    setShown(shownRef.current);
  };
  // Drag the whole open phone. Moving the closed portrait picks a new side for the next opening.
  const put = (left: number, top: number, size = placeRef.current.size) => {
    const point = previous.chatOpen ? dock(left, top) : { left, top };
    const next = {
      right: Math.round(innerWidth - point.left - size), bottom: Math.round(innerHeight - point.top - size), size,
      panel: placeRef.current.panel,
      ...(previous.chatOpen ? { corner } : {}),
    };
    placeRef.current = next;
    setPlace(next);
    fit();
  };
  const move = (x: number, y: number) => put(anchor.left + x, anchor.top + y);
  // Resizing keeps her bottom-right corner where it is, so she grows up and to the left, towards the handle.
  const resize = (size: number) => {
    const { left, top } = anchor,
      now = placeRef.current.size,
      next = sized(size);
    put(left + now - next, top + now - next, next);
  };
  const save = async () => {
    try {
      const value = JSON.stringify(placeRef.current),
        storage = window.elpisDesktop?.storage;
      if (storage?.saveItem) await storage.saveItem(FLOAT_KEY, value);
      else appStorage().setItem(FLOAT_KEY, value);
    } catch {
      setError("Matilda's place could not be saved.");
    }
  };
  const grab = (resizing: boolean) => (event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0 || sizing.current) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      x: event.clientX,
      y: event.clientY,
      ...anchor,
      size: placeRef.current.size,
      resize: resizing,
      moved: false,
    };
  };
  const pull = (event: PointerEvent<HTMLElement>) => {
    const start = drag.current;
    if (!start) return;
    // A release the window never passed on (over its title bar, or outside it) ends the drag; she never follows a free pointer.
    if (!(event.buttons & 1)) {
      release();
      return;
    }
    const dx = event.clientX - start.x,
      dy = event.clientY - start.y;
    if (!start.moved && Math.hypot(dx, dy) >= 4) {
      start.moved = true;
      document.documentElement.classList.add("matilda-dragging");
    }
    if (!start.moved) return;
    event.stopPropagation();
    if (!start.resize) {
      put(start.left + dx, start.top + dy, start.size);
      return;
    }
    const next = sized(start.size - (dx + dy) / 2);
    put(start.left + start.size - next, start.top + start.size - next, next);
  };
  const release = () => {
    const start = drag.current;
    drag.current = null;
    if (!start?.moved) return;
    document.documentElement.classList.remove("matilda-dragging");
    fit();
    suppressClick.current = true;
    requestAnimationFrame(() => {
      suppressClick.current = false;
    });
    void save();
  };
  const keys = (resizing: boolean) => (event: KeyboardEvent<HTMLElement>) => {
    const step = event.shiftKey ? 3 : 1,
      grow = (
        {
          "+": 1,
          "=": 1,
          "-": -1,
          _: -1,
          ...(resizing ? { ArrowUp: 1, ArrowLeft: 1, ArrowDown: -1, ArrowRight: -1 } : {}),
        } as Record<string, number>
      )[event.key];
    const delta = resizing
      ? undefined
      : (
          { ArrowLeft: [-10, 0], ArrowRight: [10, 0], ArrowUp: [0, -10], ArrowDown: [0, 10] } as Record<
            string,
            [number, number]
          >
        )[event.key];
    if (!grow && !delta) return;
    event.preventDefault();
    event.stopPropagation();
    if (grow) resize(placeRef.current.size + grow * SIZE.step * step);
    else move(delta![0] * step, delta![1] * step);
    void save();
  };
  useLayoutEffect(() => {
    if (!previous.chatOpen) {
      sizing.current = null;
      setPreview(undefined);
    }
    if (state?.pinned) fit();
  }, [state?.pinned, previous.chatOpen]);
  useEffect(() => {
    const resized = () => { fit(); refreshWindow(n => n + 1); };
    window.addEventListener("resize", resized);
    return () => window.removeEventListener("resize", resized);
  }, [previous.chatOpen]);
  // Where and how big he last put her, in whichever window; never while he holds her here.
  useEffect(
    () =>
      watchSavedPlace(next => {
        const now = placeRef.current;
        if (drag.current || sizing.current) return;
        const samePanel = next.panel?.width === now.panel?.width && next.panel?.height === now.panel?.height;
        if (samePanel && next.right === now.right && next.bottom === now.bottom && next.size === now.size && next.corner === now.corner) return;
        placeRef.current = next;
        setPlace(next);
        fit();
      }),
    [previous.chatOpen],
  );
  useEffect(() => {
    if (!state?.pinned) return;
    let panes: Element[] = [];
    const resized = new ResizeObserver(() => fit());
    const discover = () => {
      const next = [...document.querySelectorAll(`.browser-panel, ${BEHIND}, .composer-wrap, ${reserved}`)];
      if (next.length === panes.length && next.every((pane, i) => pane === panes[i])) return;
      panes = next;
      resized.disconnect();
      panes.forEach(pane => resized.observe(pane));
      fit();
    };
    const changed = new MutationObserver(discover);
    changed.observe(document.body, { childList: true, subtree: true });
    discover();
    return () => {
      changed.disconnect();
      resized.disconnect();
    };
  }, [state?.pinned, previous.chatOpen]);
  useEffect(() => {
    const capture = window.elpisDesktop?.screenCapture;
    if (!capture) return;
    void capture
      .setSession(state?.pinned ? (state.threadId ?? null) : null)
      .catch(cause => setError(errorText(cause, "Page capture could not connect.")));
    return () => {
      void capture.setSession(null).catch(() => {});
    };
  }, [state?.pinned, state?.threadId]);
  useEffect(() => () => document.documentElement.classList.remove("matilda-dragging"), []);
  const track = state?.music;
  const size = place.size,
    chrome = chromeBottom();
  const viewportWidth = typeof window === "undefined" ? 0 : innerWidth;
  const viewportHeight = typeof window === "undefined" ? 0 : innerHeight;
  const ceiling = chrome + EDGE;
  const toolbarTop = viewportHeight - toolbarInset;
  const floor = toolbarTop - ceiling >= size + GAP + PANEL_HEIGHT ? toolbarTop : viewportHeight - EDGE;
  const available = Math.max(0, floor - ceiling);
  const ratio = phone.width / phone.height;
  const naturalWidth = Math.min(phone.width, Math.max(minPanelWidth, Math.floor(available * ratio)));
  const stacked = viewportWidth < size + naturalWidth + GAP + 2 * EDGE;
  const room = stacked ? Math.max(0, available - size - GAP) : available;
  // Only the window and portrait decide whether to stack. A wider chat must not jump above her mid-drag.
  const limit = Math.min(viewportWidth - 24, stacked ? viewportWidth : viewportWidth - size - GAP - 2 * EDGE);
  const panel = previous.chatOpen ? preview ?? place.panel : undefined;
  const width = Math.min(limit, panel?.width ?? Math.min(naturalWidth, Math.max(minPanelWidth, Math.floor(room * ratio))));
  const height = Math.min(room, panel?.height ?? Math.min(phone.height, Math.round(width / ratio)));

  const corner: "left" | "right" = place.corner ?? (place.right + size / 2 < viewportWidth / 2 ? "right" : "left");
  const onRight = corner === "right";
  const side = stacked ? "top" : onRight ? "left" : "right";
  const offsetX = stacked ? (onRight ? size - width : 0) : onRight ? -width - GAP : size + GAP;
  const offsetY = stacked ? -height - GAP : size - height;
  const dock = (left: number, top: number) => ({
    left: Math.max(EDGE - Math.min(0, offsetX), Math.min(left, viewportWidth - EDGE - Math.max(size, offsetX + width))),
    top: Math.max(ceiling - Math.min(0, offsetY), Math.min(top, floor - size)),
  });
  // Use one lower edge so opening the phone cannot move her away from a second click.
  const anchor = previous.chatOpen
    ? dock(shown.left, shown.top)
    : { left: shown.left, top: Math.min(shown.top, Math.max(chrome, floor - size)) };
  const chatPlace = () => {
    if (previous.chatOpen) return { left: offsetX, top: offsetY, width, maxHeight: height };
    // A standalone alert should fit beside the closed portrait without moving her.
    const pos = dock(shown.left, shown.top);
    return { left: pos.left + offsetX - shown.left, top: pos.top + offsetY - shown.top, width, maxHeight: height };
  };
  const commitPanel = (panel?: PanelSize) => {
    placeRef.current = { ...placeRef.current, corner, panel };
    setPlace(placeRef.current);
    void save();
  };
  // Arrow keys and pointer movement both move the visible corner.
  const adjust = (box: PanelSize, dx: number, dy: number) => panelSize(
    dx ? Math.min(limit, box.width + (onRight ? -dx : dx)) : place.panel?.width ?? box.width,
    dy ? Math.min(room, box.height - dy) : place.panel?.height ?? box.height,
  );
  const dragSize = (event: PointerEvent<HTMLButtonElement>) => {
    const start = sizing.current;
    if (start?.id !== event.pointerId) return;
    const dx = event.clientX - start.x, dy = event.clientY - start.y;
    return dx || dy ? adjust(start.box, dx, dy) : undefined;
  };
  const cancel = () => {
    sizing.current = null;
    setPreview(undefined);
  };
  const panelGrip = {
    onPointerDown(event: PointerEvent<HTMLButtonElement>) {
      if (event.button !== 0 || sizing.current || drag.current) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      sizing.current = { id: event.pointerId, x: event.clientX, y: event.clientY, box: { width, height } };
    },
    onPointerMove(event: PointerEvent<HTMLButtonElement>) {
      if (sizing.current?.id === event.pointerId) setPreview(dragSize(event));
    },
    onPointerUp(event: PointerEvent<HTMLButtonElement>) {
      if (sizing.current?.id !== event.pointerId) return;
      const next = dragSize(event);
      if (next) commitPanel(next);
      cancel();
    },
    onPointerCancel: cancel,
    onLostPointerCapture: cancel,
    onDoubleClick() { commitPanel(); },
    onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
      const dx = event.key === "ArrowRight" ? 16 : event.key === "ArrowLeft" ? -16 : 0;
      const dy = event.key === "ArrowDown" ? 16 : event.key === "ArrowUp" ? -16 : 0;
      if (!dx && !dy && event.key !== "Enter") return;
      event.preventDefault();
      event.stopPropagation();
      commitPanel(dx || dy ? adjust({ width, height }, dx, dy) : undefined);
    },
  };
  return { ...previous, panelGrip, corner, panelHeight: height, shown: anchor, hidden, drag, put, grab, pull, release, keys, track, size, chrome, side, chatPlace };
}
