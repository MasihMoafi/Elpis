/** Tells every chat transcript that the person means to move it (send, jump): a restored reading place stops holding
 * the view (lib/use-transcript-presentation.ts). */
export const SCROLL_INTENT = "elpis-scroll-intent";

// Layout can grow between a programmatic jump and its delayed scroll event.
// The gap then changes even though the reader has not moved at all.
const followed = new WeakMap<HTMLElement, number>();

function rememberEnd(element: HTMLElement) {
  // While we own the end, native anchoring on reflow can look like a reader scrolling away.
  element.toggleAttribute("data-follow-end", true);
  followed.set(element, element.scrollTop);
}

export function followEnd(element: HTMLElement) {
  element.scrollTop = element.scrollHeight;
  rememberEnd(element);
}

export function stillAtEnd(element: HTMLElement, following: boolean) {
  if (element.scrollHeight - element.scrollTop - element.clientHeight <= 2) {
    rememberEnd(element);
    return true;
  }
  if (following && followed.get(element) === element.scrollTop) {
    followEnd(element);
    return true;
  }
  followed.delete(element);
  element.removeAttribute("data-follow-end");
  return false;
}

// A native toggle can arrive several frames before React mounts the result.
// Remember which disclosure owns the pending jump until its own content is ready.
const opening = new WeakMap<HTMLElement, {
  detail: HTMLDetailsElement;
  thread: string | undefined;
  cancelled: boolean;
}>();

export function followToolOpen(scroll: HTMLElement, detail: HTMLDetailsElement) {
  opening.set(scroll, { detail, thread: scroll.dataset.thread, cancelled: false });
}

export function cancelToolOpen(scroll: HTMLElement) {
  const pending = opening.get(scroll);
  if (pending) pending.cancelled = true;
}

export function finishToolOpen(scroll: HTMLElement, body: HTMLElement) {
  const pending = opening.get(scroll);
  if (!pending || pending.detail !== body.closest("details")) return false;
  opening.delete(scroll);
  if (!pending.cancelled && pending.detail.open && pending.thread === scroll.dataset.thread && !scroll.hasAttribute("data-switching"))
    followEnd(scroll);
  // A cancelled jump must not fall through to scrolling the result into view.
  return true;
}

export function announceScrollIntent() {
  for (const scroller of document.querySelectorAll(".chat-scroll")) scroller.dispatchEvent(new Event(SCROLL_INTENT));
}
