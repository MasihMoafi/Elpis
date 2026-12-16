import { useEffect, type RefObject } from "react";

const rowSelector = ".settings-row:not(.settings-actions)";
const summary = (details: HTMLDetailsElement) =>
  details.getAttribute("aria-label") ?? details.querySelector(":scope > summary")?.textContent ?? "";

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
      const matches = (text: string) => words.every(word => text.toLowerCase().includes(word));
      const rows = [...panel.querySelectorAll<HTMLElement>(rowSelector)];
      const misses = rows.filter(row => {
        const heading = row.closest(".settings-group")?.getAttribute("aria-label") ?? "";
        const parent = row.closest("details");
        const label = row.querySelector(".settings-row-text")?.textContent ?? row.textContent ?? "";
        const context = `${heading} ${parent ? summary(parent) : ""} ${label}`;
        if (matches(context)) {
          reveal(row);
          return false;
        }
        // Some advanced controls (for example a custom model) are nested inside a row.
        for (const child of row.querySelectorAll("details")) {
          if (matches(`${context} ${summary(child)}`)) {
            reveal(child);
            return false;
          }
        }
        return true;
      });
      // Standalone disclosures such as API connections contain actions instead of rows.
      for (const details of panel.querySelectorAll("details")) {
        if (!details.closest(rowSelector) && !details.querySelector(rowSelector) && matches(details.textContent ?? "")) {
          reveal(details);
        }
      }
      if (misses.length === rows.length) return;
      for (const row of misses) row.dataset.searchMiss = "";
      for (const group of panel.querySelectorAll<HTMLElement>(".settings-group")) {
        const items = [...group.querySelectorAll<HTMLElement>(rowSelector)];
        if (items.length && items.every(row => row.hasAttribute("data-search-miss"))) group.dataset.searchMiss = "";
      }
    };
    apply();
    root.addEventListener("click", onClick);
    // Pages load their rows after they open. Ignore our own open and visibility attributes.
    const observer = new MutationObserver(apply);
    observer.observe(root, { childList: true, subtree: true, characterData: true, attributeFilter: ["hidden", "data-search-group"] });
    return () => {
      observer.disconnect();
      root.removeEventListener("click", onClick);
      for (const disclosure of revealed) disclosure.open = false;
      reset();
    };
  }, [page, key]);
}
