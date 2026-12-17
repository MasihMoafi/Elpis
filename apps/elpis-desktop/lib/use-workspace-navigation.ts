import { useEffect, useRef, type RefObject } from "react";
import { letterKey } from "@/components/action-menu";
import { shortcutFor, shortcutInScope } from "@/lib/shortcuts";
import { selectElementContent } from "@/lib/pane-select";

export function useWorkspaceNavigation(
  shortcutAction: RefObject<(id: string, index?: number) => void>,
  view: RefObject<string>,
) {
  // The mouse's side buttons go back and forward, as in a browser.
  useEffect(() => {
    const onMouse = (event: MouseEvent) => {
      if (event.button !== 3 && event.button !== 4) return;
      event.preventDefault();
      if (event.type === "mouseup") shortcutAction.current(event.button === 3 ? "back" : "forward");
    };
    const types = ["mousedown", "mouseup", "auxclick"] as const;
    for (const type of types) window.addEventListener(type, onMouse);
    return () => {
      for (const type of types) window.removeEventListener(type, onMouse);
    };
  }, [shortcutAction]);
  // The ChatGPT app's shortcuts (lib/shortcuts.ts); the action reads this render's state.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        !!target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      const textInput =
        target?.tagName === "INPUT" &&
        !/^(button|checkbox|color|file|hidden|image|radio|range|reset|submit)$/.test((target as HTMLInputElement).type);
      const textField = !!target && (textInput || target.tagName === "TEXTAREA" || target.isContentEditable);
      const readOnly =
        textField &&
        (target?.tagName === "INPUT" || target?.tagName === "TEXTAREA") &&
        (target as HTMLInputElement | HTMLTextAreaElement).readOnly;
      const textContext = textField ? (readOnly ? "read-only" : "editable") : "none";
      if (
        !typing &&
        !event.defaultPrevented &&
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        !event.altKey &&
        event.code === "KeyA"
      ) {
        event.preventDefault();
        const selection = window.getSelection(),
          anchor = selection?.anchorNode;
        const source = target === document.body ? (anchor instanceof Element ? anchor : anchor?.parentElement) : target;
        const scope = source?.closest(".chat-content, .canvas-error-details, [data-select-all-scope]");
        if (scope) selectElementContent(scope);
        return;
      }
      if (target?.closest('[role="dialog"], [role="alertdialog"]')) return;
      const hit = shortcutFor(event, typing, textContext);
      if (!hit) return;
      if (
        !shortcutInScope(
          hit.id,
          view.current,
          !!target?.closest("aside.sidebar"),
          !!target?.closest('.side-panel, [role="menu"], [role="listbox"]'),
        )
      )
        return;
      event.preventDefault();
      shortcutAction.current(hit.id, hit.index);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shortcutAction, view]);
}

/** Navigation moves focus; Enter activates the focused control. Menus and text editing keep their own keys. */
export function useSidebarKeys() {
  const arrowSelect = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    // Keep the first vertical arrow after a row click available for browsing.
    // Once typing or another pointer gesture begins, the editor owns every key.
    let clicked: HTMLElement | null = null;
    const pointer = (event: PointerEvent) => {
      clicked = event.button === 0 && event.isPrimary && event.target instanceof Element
        ? event.target.closest("aside.sidebar .thread-link") : null;
    };
    const clearClick = () => { clicked = null; };
    const firstKey = (event: KeyboardEvent) => {
      // Alt goes down before the arrow. A pointer-opened chat has already focused its editor.
      if (event.key === "Alt") return;
      const link = clicked;
      clicked = null;
      if (!link?.isConnected || !link.closest(".thread-row.active") || event.isComposing ||
          event.shiftKey || event.ctrlKey || event.metaKey ||
          (event.key !== "ArrowDown" && event.key !== "ArrowUp") ||
          !(event.target instanceof HTMLTextAreaElement) || event.target.hasAttribute("aria-activedescendant") ||
          (!event.altKey && event.target.value) || !event.target.closest(".composer")) return;
      if (event.altKey && !link.closest('[aria-keyshortcuts~="Alt+ArrowUp"]')) return;
      event.preventDefault();
      event.stopPropagation();
      link.focus({ preventScroll: true });
      link.dispatchEvent(new KeyboardEvent("keydown", { key: event.key, altKey: event.altKey, bubbles: true, cancelable: true }));
    };
    const cancel = () => {
      clearTimeout(arrowSelect.current);
      arrowSelect.current = undefined;
    };
    document.addEventListener("focusout", cancel);
    document.addEventListener("pointerdown", pointer, true);
    document.addEventListener("dragstart", clearClick, true);
    document.addEventListener("pointercancel", clearClick, true);
    document.addEventListener("keydown", firstKey, true);
    return () => {
      document.removeEventListener("pointerdown", pointer, true);
      document.removeEventListener("dragstart", clearClick, true);
      document.removeEventListener("pointercancel", clearClick, true);
      document.removeEventListener("keydown", firstKey, true);
      document.removeEventListener("focusout", cancel);
      cancel();
    };
  }, []);
  return function sidebarKeys(event: React.KeyboardEvent<HTMLElement>) {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const target = event.target as HTMLElement;
    // Up and down follow rows. A shortcut beside a page stays reachable across its row.
    const action = target.matches("[data-nav-action]");
    const row = action ? target.previousElementSibling : target;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      const next = event.key === "ArrowRight" ? target.nextElementSibling : action ? row : null;
      if (next instanceof HTMLElement && (action || next.matches("[data-nav-action]"))) {
        event.preventDefault();
        next.focus();
      }
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) || !(row instanceof HTMLElement)) return;
    const stops = [
      ...event.currentTarget.querySelectorAll<HTMLElement>(
        ".nav-list button:not([data-nav-action]), input[aria-label='Search conversations'], .sidebar-group-toggle, .thread-row > .thread-link, [data-sidebar-stop]",
      ),
    ].filter(element => !element.matches(":disabled") && element.getClientRects().length > 0);
    const at = stops.indexOf(row);
    if (at < 0 || !event.currentTarget.contains(target)) return;
    if (target instanceof HTMLInputElement && target.value && (event.key === "Home" || event.key === "End")) return;
    const index =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? stops.length - 1
          : Math.max(0, Math.min(stops.length - 1, at + (event.key === "ArrowDown" ? 1 : -1)));
    event.preventDefault();
    const destination = stops[index];
    destination?.focus();
    // Selection follows focus after a pause so holding the key does not open every row on the way.
    clearTimeout(arrowSelect.current);
    if (destination?.matches(".nav-list button:not(.new-chat), .thread-row > .thread-link"))
      arrowSelect.current = setTimeout(() => {
        arrowSelect.current = undefined;
        if (destination.isConnected && document.activeElement === destination) destination.click();
      }, 150);
  };
}

/** Keys on a focused chat row: D deletes, U changes attention, and Escape clears the marks. */
export function sidebarListKeys(
  event: React.KeyboardEvent<HTMLDivElement>,
  marked: string[],
  clearMarked: () => void,
  attentionFor: (id: string) => { planReady: boolean; onComplete: () => void; onToggleRead: () => void },
  deleteChats: (ids: string[], focusAt?: number) => void,
  rowLinks: () => HTMLButtonElement[],
) {
  const target = event.target as HTMLElement;
  const id = target.closest<HTMLElement>(".thread-row")?.dataset.threadId ?? null;
  if (!id || !event.currentTarget.contains(target) || event.ctrlKey || event.metaKey) return;
  if (event.altKey) return;
  if (event.key === "Escape" && marked.length) clearMarked();
  else if (letterKey(event) === "u") {
    const attention = attentionFor(id);
    if (attention.planReady) attention.onComplete();
    else attention.onToggleRead();
  } else if (letterKey(event) === "d")
    deleteChats(
      marked.length ? marked : [id],
      rowLinks().findIndex(link => link.parentElement === target.closest(".thread-row")),
    );
  else return;
  event.preventDefault();
}
