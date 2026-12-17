import { useLayoutEffect, type RefObject } from "react";

/** Let the browser wrap and size the draft. Changing height and reading scrollHeight
 * on every keystroke forced a layout of the entire conversation before paint. */
export function useComposerHeight(ref: RefObject<HTMLTextAreaElement | null>, owner: string, text: string) {
  const native = typeof CSS !== "undefined" && CSS.supports("field-sizing", "content");
  const fallbackText = native ? null : text;
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const limit = parseFloat(getComputedStyle(box).maxHeight);
    if (native) {
      const resize = new ResizeObserver(entries => {
        for (const entry of entries) {
          const height = entry.borderBoxSize[0]?.blockSize ?? entry.contentRect.height;
          box.style.overflowY = height >= limit - 0.5 ? "auto" : "hidden";
        }
      });
      resize.observe(box);
      return () => resize.disconnect();
    }

    // Web renderers that lack field-sizing still need a refit on text and width changes.
    const fit = () => {
      box.style.height = "auto";
      const height = box.scrollHeight;
      box.style.height = Math.min(limit, height) + "px";
      box.style.overflowY = height > limit + 1 ? "auto" : "hidden";
    };
    fit();
    let width = box.clientWidth;
    const resize = new ResizeObserver(() => {
      if (width === box.clientWidth) return;
      width = box.clientWidth;
      fit();
    });
    resize.observe(box);
    return () => resize.disconnect();
  }, [ref, owner, native, fallbackText]);
}
