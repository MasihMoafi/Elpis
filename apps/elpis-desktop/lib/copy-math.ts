import type { ClipboardEvent } from "react";

// A drag can start inside a superscript. Include the complete expression, preferring
// the spelling the sender used over the normalized TeX that KaTeX renders.
function selectionToken(node: Node) {
  const element = node instanceof Element ? node : node.parentElement;
  return element?.closest("[data-sent-source]") ?? element?.closest(".katex-display") ?? element?.closest(".katex");
}

export function copyMath(event: ClipboardEvent<HTMLDivElement>) {
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return;
  const range = selection.getRangeAt(0).cloneRange();
  const { startContainer, startOffset, endContainer, endOffset } = range;
  const start = selectionToken(startContainer);
  const end = selectionToken(endContainer);
  // Chromium can put a boundary in the adjacent emoji's text node.
  if (start) {
    if (startContainer instanceof Text && startContainer === start.lastChild && startOffset === startContainer.length)
      range.setStartAfter(start);
    else range.setStartBefore(start);
  }
  if (end) {
    if (endContainer instanceof Text && endContainer === end.firstChild && !endOffset) range.setEndBefore(end);
    else range.setEndAfter(end);
  }

  const copy = document.createElement("div");
  copy.append(range.cloneContents());
  const tokens = copy.querySelectorAll<HTMLElement>("[data-sent-source], img.inline-emoji[title]");
  const tex = '.katex-mathml annotation[encoding="application/x-tex"]';
  if (!tokens.length && !copy.querySelector(tex)) return;
  event.clipboardData.setData("text/html", copy.innerHTML);
  for (const token of tokens) token.replaceWith(token.dataset.sentSource ?? token.title);

  // Only formulas without an original spelling remain. Each has both visual
  // HTML and accessible MathML, so replace the pair with a single expression.
  for (const annotation of copy.querySelectorAll(tex)) {
    const display = annotation.closest(".katex-display");
    const delimiter = display ? "$$" : "$";
    (display ?? annotation.closest(".katex"))?.replaceWith(delimiter + annotation.textContent + delimiter);
  }
  event.clipboardData.setData("text/plain", copy.textContent);
  event.preventDefault();
}
