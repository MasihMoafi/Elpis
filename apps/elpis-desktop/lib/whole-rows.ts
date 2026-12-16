"use client";

import { useLayoutEffect, type RefObject } from "react";

/** Every scrolling list of rows shows its rows whole, never a part-painted first or last one (Masih, 30 Oct: "no
 * half-chat sizes should appear"). Used by the sidebar's chat list and the Settings navigation. */
/** Neither edge of a row list moves while it scrolls (Masih, 9 Nov recording). Every row in the list is a
 * whole number of `--row-h` (`.thread-list` in foundation.css) and the list's height is too, so each scroll stop starts and
 * ends on a row. The height changes only when the window or the rows do. */
export function useSteadyRowList(ref: RefObject<HTMLElement | null>, targets: string) {
  useLayoutEffect(() => {
    const list = ref.current,
      sidebar = list?.parentElement;
    if (!list || !sidebar) return;
    let frame = 0;
    let rowHeight = 0;
    let sample: HTMLElement | undefined;
    let remainder = 0;
    // Land on a whole row in the wheel event, without Chromium's animated snap after the last tick.
    const wheel = (event: WheelEvent) => {
      if (!rowHeight || !event.cancelable || event.defaultPrevented || event.ctrlKey || event.shiftKey ||
          !event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY) || list.scrollHeight <= list.clientHeight) return;
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? list.clientHeight :
        event.deltaMode === WheelEvent.DOM_DELTA_LINE ? rowHeight : 1;
      if (remainder * event.deltaY < 0) remainder = 0;
      remainder += event.deltaY * unit;
      const steps = Math.trunc(remainder / rowHeight);
      event.preventDefault();
      if (!steps) return;
      remainder -= steps * rowHeight;
      list.scrollTo({ top: (Math.round(list.scrollTop / rowHeight) + steps) * rowHeight, behavior: "instant" });
    };
    const size = () => {
      frame = 0;
      const scrolled = list.scrollTop;
      list.style.maxHeight = "";
      list.style.marginBottom = "";
      const elements = [...list.querySelectorAll<HTMLElement>(targets)];
      const measurements = elements.map(row => row.getBoundingClientRect().height);
      // A text-size change can resize the row grid without resizing the sidebar or its footer.
      const first = elements[measurements.findIndex(height => height > 0)] ?? elements[0];
      if (first !== sample) {
        if (sample) layout.unobserve(sample);
        sample = first;
        if (sample) layout.observe(sample);
      }
      const heights = measurements.filter(height => height > 0);
      const previous = rowHeight;
      rowHeight = 0;
      if (!heights.length) return;
      const row = Math.min(...heights);
      rowHeight = row;
      if (previous !== row) remainder = 0;
      // Reserve the tallest row: a growing nav must scroll instead of shrinking the list below a whole row.
      list.style.minHeight = `${Math.max(...heights)}px`;
      const whole = Math.floor((list.getBoundingClientRect().height + 0.5) / row) * row;
      if (whole > 0) {
        list.style.maxHeight = `${whole}px`;
        list.style.marginBottom = "auto";
      }
      list.scrollTop = previous === row ? scrolled : Math.round(scrolled / row) * row;
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(size);
    };
    const layout = new ResizeObserver(schedule);
    layout.observe(sidebar);
    if (list.nextElementSibling) layout.observe(list.nextElementSibling);
    const rows = new MutationObserver(schedule);
    rows.observe(list, { childList: true, subtree: true, characterData: true });
    size();
    list.addEventListener("wheel", wheel, { passive: false });
    return () => {
      list.removeEventListener("wheel", wheel);
      window.cancelAnimationFrame(frame);
      layout.disconnect();
      rows.disconnect();
    };
  }, [ref, targets]);
}
