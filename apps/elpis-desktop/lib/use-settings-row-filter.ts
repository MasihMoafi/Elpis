import { useEffect, type RefObject } from "react";

const rowSelector = ".settings-row:not(.settings-actions)";
const itemSelector = `${rowSelector}, details`;
const summary = (details: HTMLDetailsElement) =>
  details.getAttribute("aria-label") ?? details.querySelector(":scope > summary")?.textContent ?? "";

// Keep each control's name with its own row or disclosure. Reading the entire subtree
// would combine unrelated settings, selected values and unsaved form contents.
function itemText(item: HTMLElement) {
  const labels = [item instanceof HTMLDetailsElement ? summary(item) : ""];
  const controls = ".settings-row-text, [aria-label], [aria-labelledby], button, label, p";
  for (const node of item.querySelectorAll<HTMLElement>(controls)) {
    if (node.closest(itemSelector) !== item || node.closest(".settings-actions")) continue;
    const labelledBy = node.getAttribute("aria-labelledby")
      ?.split(/\s+/)
      .map(id => document.getElementById(id)?.textContent)
      .join(" ");
    const name = node.getAttribute("aria-label") || labelledBy;
    if (name) labels.push(name);
    else if (node.matches(".settings-row-text, button, label, p") && !node.querySelector(itemSelector)) {
      labels.push(node.textContent ?? "");
    }
  }
  return labels.join(" ").toLowerCase();
}

/** Filter mounted rows in place so changing pages or clearing search preserves drafts.
 * A page-only match keeps the whole page visible. */
export function useSettingsRowFilter(page: RefObject<HTMLElement | null>, terms: string[]) {
  const key = terms.join(" ");
  useEffect(() => {
    const root = page.current;
    if (!root || !key) return;
    const revealed = new Set<HTMLDetailsElement>();
    const manual = new WeakSet<HTMLDetailsElement>();
    // Native summary clicks include keyboard activation. A manual toggle takes ownership
    // even if the user reopens a group that search originally expanded.
    const onClick = (event: MouseEvent) => {
      const details = event.target instanceof Element ? event.target.closest("summary")?.closest("details") : null;
      if (details) {
        manual.add(details);
        revealed.delete(details);
      }
    };
    const reveal = (element: HTMLElement) => {
      for (let details = element.closest("details"); details; details = details.parentElement?.closest("details") ?? null) {
        if (!details.open && !manual.has(details)) {
          details.open = true;
          revealed.add(details);
        }
      }
    };
    const reset = () => {
      for (const row of root.querySelectorAll<HTMLElement>("[data-search-miss]")) delete row.dataset.searchMiss;
    };
    const apply = () => {
      reset();
      const panel = root.querySelector<HTMLElement>('[role="tabpanel"]:not([hidden])');
      if (!panel) return;
      const tab = document.getElementById(panel.getAttribute("aria-labelledby") ?? "");
      const scope = `${panel.dataset.searchGroup ?? ""} ${tab?.textContent ?? ""}`.toLowerCase().split(/\s+/);
      const words = key.split(" ").filter(word => !scope.includes(word));
      if (!words.length) return;
      const items = [...panel.querySelectorAll<HTMLElement>(itemSelector)];
      const contexts = new Map<HTMLElement, string>();
      const visible = new Set<HTMLElement>();
      for (const item of items) {
        const parent = item.parentElement?.closest<HTMLElement>(itemSelector);
        const heading = item.closest(".settings-group")?.getAttribute("aria-label") ?? "";
        const inherited = parent ? contexts.get(parent) ?? "" : "";
        const context = `${inherited} ${heading.toLowerCase()} ${itemText(item)}`;
        contexts.set(item, context);
        if (!words.every(word => context.includes(word))) continue;
        // An entire group can match. Leave its optional submenus folded unless
        // their own contents are needed to satisfy the query.
        if (!words.every(word => inherited.includes(word))) reveal(item);
        let ancestor: HTMLElement | null = item;
        while (ancestor && !visible.has(ancestor)) {
          visible.add(ancestor);
          ancestor = ancestor.parentElement?.closest<HTMLElement>(itemSelector) ?? null;
        }
      }
      if (!visible.size) return;
      for (const item of items) if (!visible.has(item)) item.dataset.searchMiss = "";
      for (const group of panel.querySelectorAll<HTMLElement>(".settings-group")) {
        const children = [...group.querySelectorAll<HTMLElement>(itemSelector)];
        if (children.length && children.every(item => !visible.has(item))) group.dataset.searchMiss = "";
      }
    };
    apply();
    root.addEventListener("click", onClick);
    // Pages load their rows after they open. Ignore our own open and visibility attributes.
    const observer = new MutationObserver(apply);
    observer.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
      attributeFilter: ["hidden", "data-search-group", "aria-label", "aria-labelledby"],
    });
    return () => {
      observer.disconnect();
      root.removeEventListener("click", onClick);
      for (const disclosure of revealed) disclosure.open = false;
      reset();
    };
  }, [page, key]);
}
