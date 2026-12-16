"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { MarkdownText } from "@/components/markdown-text";
import { ArrowDown, ArrowUp, Bookmark } from "lucide-react";
import { api, type Entry } from "@/lib/api";
import { appStorage } from "@/lib/projects";
import { messageDomId } from "@/lib/message-reply";
import { entryKey } from "@/lib/submitted-messages";

type Prompt = { turnId: string; itemId?: string; text: string; reply?: string };
type Target = Pick<Prompt, "turnId" | "itemId"> & { threadId: string };
type PromptList = { threadId: string; data: Prompt[] };
type IndexState = { threadId: string; status: "loading" | "ready" | "error" };
type Hovered = { turnId: string; top: number };
const firstLine = (text: string) => text.trim().split(/\r?\n/, 1)[0] || "(No content)";
const isPrompt = (row: unknown): row is Prompt => {
  if (typeof row !== "object" || row === null) return false;
  const value = row as Record<string, unknown>;
  return (
    typeof value.turnId === "string" &&
    (value.itemId === undefined || typeof value.itemId === "string") &&
    typeof value.text === "string" &&
    (value.reply === undefined || typeof value.reply === "string")
  );
};

/** The bridge indexes every prompt; rendered turns supply positions for reading and scrolling. */
export function PromptRail({
  scroller,
  threadId,
  entries,
  shownOnly = false,
  onBottom,
  onLoadEarlier,
  onNavigate,
}: {
  scroller: RefObject<HTMLElement | null>;
  /** The Elpis chat keeps only its recent requests on screen; its rail lists those and grows with "Load more messages"
   * (F2, 14 Nov: 37 marks for 10 requests shown). The bridge's index then only supplies the previews' replies. */
  shownOnly?: boolean;
  onBottom: (() => void) | undefined;
  /** Called before a jump, so the transcript stops following the newest message. */
  onNavigate: () => void;
  threadId: string | null;
  entries: Entry[];
  onLoadEarlier: (untilTurnId?: string, untilItemId?: string) => Promise<boolean>;
}) {
  const [indexed, setIndexed] = useState<PromptList | null>(null);
  const [indexState, setIndexState] = useState<IndexState | null>(null);
  const [loaded, setLoaded] = useState<PromptList | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const [hovered, setHovered] = useState<Hovered | null>(null);
  const [saved, setSaved] = useState<{ threadId: string; ids: Set<string> } | null>(null);
  const [target, setTarget] = useState<Target | null>(null);
  const [loadRevision, setLoadRevision] = useState(0);
  const [clear, setClear] = useState(true);
  const previewId = useId();
  const rail = useRef<HTMLElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const marks = useRef<HTMLDivElement>(null);
  const elements = useRef(new Map<string, HTMLElement>());
  const loadedOrder = useRef<string[]>([]);
  const loadingEarlier = useRef(false);
  const latestJump = useRef<string | null>(null);
  const frame = useRef(0);
  const previewTimer = useRef<number | undefined>(undefined);
  const cancelPreview = () => {
    window.clearTimeout(previewTimer.current);
    previewTimer.current = undefined;
  };
  useEffect(() => cancelPreview, [threadId]);

  const elementOf = ({ turnId, itemId }: Pick<Prompt, "turnId" | "itemId">) =>
    itemId ? document.getElementById(messageDomId(JSON.stringify([turnId, itemId]))) : elements.current.get(turnId);
  const goTo = (target: Target) => {
    const root = scroller.current,
      element = elementOf(target);
    if (!root || !element || !root.contains(element)) return false;
    onNavigate();
    const inset = parseFloat(getComputedStyle(root).paddingTop) || 0;
    root.scrollTo({
      top: root.scrollTop + element.getBoundingClientRect().top - root.getBoundingClientRect().top - inset,
      behavior: "instant",
    });
    setCurrent(target.turnId);
    return true;
  };
  const lastUser = entries.findLast(entry => entry.item.type === "userMessage");
  const latestId = lastUser && messageDomId(entryKey(lastUser));
  const [jump, setJump] = useState<"bottom" | "prompt" | null>(null);
  const place = () => {
    const root = scroller.current,
      list = loadedOrder.current;
    if (!root) return;
    const gap = root.scrollHeight - root.scrollTop - root.clientHeight;
    const message = latestId && document.getElementById(latestId);
    const top = root.getBoundingClientRect().top;
    if (gap > root.clientHeight / 3) setJump("bottom");
    else if (message && root.contains(message) && message.getBoundingClientRect().bottom <= top) setJump("prompt");
    else setJump(null);
    if (!list.length) return;
    if (gap < 4) {
      setCurrent(list.at(-1) ?? null);
      return;
    }
    // Positions are ordered; avoid measuring every offscreen turn on each scroll.
    let low = 0,
      high = list.length - 1;
    const boundary = top + root.clientHeight / 3;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      const id = list[middle],
        element = id === undefined ? undefined : elements.current.get(id);
      if (element && element.getBoundingClientRect().top <= boundary) low = middle;
      else high = middle - 1;
    }
    setCurrent(list[low] ?? null);
  };
  const read = () => {
    const root = scroller.current;
    if (!root || !threadId) return;
    const seen = new Set<string>();
    const found = entries
      .filter(entry => {
        if (entry.item.type !== "userMessage" || seen.has(entry.turnId)) return false;
        seen.add(entry.turnId);
        return true;
      })
      .flatMap(entry => {
        const message = document.getElementById(messageDomId(entryKey(entry)));
        const element = message?.closest<HTMLElement>("section.turn");
        return element && root.contains(element)
          ? [
              {
                element,
                turnId: entry.turnId,
                itemId: entry.item.id,
                text: (message?.querySelector(".message.user:not(.editing)")?.textContent ?? "").trim(),
              },
            ]
          : [];
      });
    found.sort((a, b) => (a.element.compareDocumentPosition(b.element) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    elements.current = new Map(found.map(prompt => [prompt.turnId, prompt.element]));
    loadedOrder.current = found.map(prompt => prompt.turnId);
    const data = found.map(({ turnId, itemId, text }) => ({ turnId, itemId, text }));
    setLoaded(previous =>
      previous?.threadId === threadId &&
      previous.data.length === data.length &&
      previous.data.every(
        (prompt, index) =>
          prompt.turnId === data[index]?.turnId &&
          prompt.itemId === data[index]?.itemId &&
          prompt.text === data[index]?.text,
      )
        ? previous
        : { threadId, data },
    );
    place();
  };
  const show = (turnId: string, button: HTMLButtonElement) => {
    cancelPreview();
    if (!rail.current) return;
    const rect = button.getBoundingClientRect();
    setHovered({ turnId, top: (rect.top + rect.bottom) / 2 - rail.current.getBoundingClientRect().top });
  };
  // Crossing the gutter on the way to the sidebar should not flash a card.
  // Once open, follow adjacent ticks immediately while the pointer scrubs.
  const hover = (turnId: string, button: HTMLButtonElement) => {
    if (hovered) return show(turnId, button);
    cancelPreview();
    previewTimer.current = window.setTimeout(() => {
      if (button.matches(":hover")) show(turnId, button);
    }, 150);
  };

  // The index has one mark per turn. Follow-ups still move "My last message"
  // through latestId, but neither a draft nor its echo needs a history scan.
  const indexedTurn = entries.findLast(entry => !entry.clientPending)?.turnId;
  useEffect(() => {
    elements.current.clear();
    loadedOrder.current = [];
    setTarget(null);
    setCurrent(null);
    setHovered(null);
    if (!threadId) return;
    try {
      const key = "elpis:prompt-rail-bookmarks:" + threadId,
        storage = appStorage();
      const persisted = storage.getItem(key),
        stored = JSON.parse(persisted ?? localStorage.getItem(key) ?? "[]");
      const ids = new Set(Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : []);
      setSaved({ threadId, ids });
      if (persisted === null && ids.size) storage.setItem(key, JSON.stringify([...ids]));
    } catch {
      setSaved({ threadId, ids: new Set() });
    }
  }, [threadId]);
  useEffect(() => {
    if (!threadId || !indexedTurn) return;
    let cancelled = false;
    setIndexState({ threadId, status: "loading" });
    void api<{ data: unknown }>("/threads/" + encodeURIComponent(threadId) + "/prompts")
      .then(result => {
        if (cancelled) return;
        if (!Array.isArray(result.data) || !result.data.every(isPrompt)) throw new Error("Unreadable prompt index");
        setIndexed({ threadId, data: result.data });
        setIndexState({ threadId, status: "ready" });
      })
      .catch(() => {
        if (!cancelled) setIndexState({ threadId, status: "error" });
      });
    return () => {
      cancelled = true;
    };
  }, [threadId, indexedTurn]);
  useEffect(read, [threadId, entries]);
  useEffect(() => {
    if (!target || target.threadId !== threadId) return;
    if (latestJump.current && latestId && latestJump.current !== latestId && lastUser) {
      latestJump.current = latestId;
      setTarget({ threadId, turnId: lastUser.turnId, itemId: lastUser.item.id });
      return;
    }
    const element = elementOf(target);
    if (element && scroller.current?.contains(element)) {
      for (let parent = element.parentElement; parent && parent !== scroller.current; parent = parent.parentElement) {
        if (parent instanceof HTMLDetailsElement) parent.open = true;
      }
      const turn = element.closest<HTMLElement>("section.turn") ?? element;
      const visibility = turn.style.contentVisibility;
      turn.style.contentVisibility = "visible";
      let frame = 0,
        passes = 0,
        stable = 0;
      const viewport = scroller.current;
      const release = () => {
        cancelAnimationFrame(frame);
        setTarget(current => current === target ? null : current);
      };
      // A click on the bottom arrow starts a smooth scroll. Its first frame can still have
      // the old scrollTop, so release the prompt immediately when the user acts again.
      const intents = ["pointerdown", "wheel", "keydown"];
      for (const name of intents) viewport.addEventListener(name, release, { passive: true });
      // Measured from the first frame: the page restores its reading position after this effect when older turns arrive.
      let positionedTop: number | null = null;
      const superseded = () => {
        const root = scroller.current;
        if (!root || positionedTop === null || Math.abs(root.scrollTop - positionedTop) <= 2) return false;
        setTarget(current => (current === target ? null : current));
        return true;
      };
      // Virtualized turns use estimated heights. Rendering them changes
      // the destination after the first scroll; finish positioning before releasing the target.
      const settle = () => {
        if (superseded() || !goTo(target)) return;
        positionedTop = scroller.current!.scrollTop;
        frame = requestAnimationFrame(() => {
          // A later scroll belongs to the user; an old jump must not pull it back.
          if (superseded()) return;
          const root = scroller.current,
            element = elementOf(target);
          if (!root || !element) return;
          const top = Math.max(
            0,
            Math.min(
              root.scrollHeight - root.clientHeight,
              root.scrollTop + element.getBoundingClientRect().top - root.getBoundingClientRect().top - (parseFloat(getComputedStyle(root).paddingTop) || 0),
            ),
          );
          stable = Math.abs(root.scrollTop - top) < 2 ? stable + 1 : 0;
          if (++passes < 12 && stable < 2) frame = requestAnimationFrame(settle);
          else if (!loadingEarlier.current) setTarget(current => (current === target ? null : current));
        });
      };
      frame = requestAnimationFrame(settle);
      return () => {
        for (const name of intents) viewport.removeEventListener(name, release);
        cancelAnimationFrame(frame);
        turn.style.contentVisibility = visibility;
      };
    }
    if (loadingEarlier.current) return;
    loadingEarlier.current = true;
    onNavigate();
    void onLoadEarlier(target.turnId, target.itemId)
      .then(found => {
        if (!found) setTarget(current => (current === target ? null : current));
      })
      .finally(() => {
        loadingEarlier.current = false;
        setLoadRevision(revision => revision + 1);
      });
    // Parent scroll renders recreate onLoadEarlier. Restarting here would forget
    // positionedTop and let the old jump take ownership of a newer user scroll.
  }, [threadId, target, entries, loadRevision]);
  useEffect(() => {
    const root = scroller.current;
    if (!root) return;
    const onScroll = () => {
      cancelAnimationFrame(frame.current);
      frame.current = requestAnimationFrame(place);
    };
    const observer = new ResizeObserver(place);
    observer.observe(root);
    if (root.firstElementChild) observer.observe(root.firstElementChild);
    root.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      observer.disconnect();
      root.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame.current);
    };
  }, [scroller, threadId, latestId]);
  useEffect(() => {
    marks.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
  }, [current, indexed]);
  useLayoutEffect(() => {
    if (!hovered || !card.current || !rail.current || !scroller.current) return;
    const fit = () => {
      if (!card.current || !rail.current || !scroller.current) return;
      const bounds = scroller.current.getBoundingClientRect(),
        railTop = rail.current.getBoundingClientRect().top;
      const half = card.current.getBoundingClientRect().height / 2;
      // The card never covers the live "Working" row (R24): it stays above it while that row is in view.
      const scope = scroller.current.closest(".chat-view") ?? scroller.current;
      const live = [
        ...scope.querySelectorAll(".turn-working, .activity-group:has(.elpis-working-mark) > summary"),
      ]
        .at(-1)
        ?.getBoundingClientRect();
      const floor = live && live.top < bounds.bottom && live.bottom > bounds.top ? live.top : bounds.bottom;
      const top = Math.max(bounds.top + half + 8, Math.min(floor - half - 8, railTop + hovered.top)) - railTop;
      if (Math.abs(top - hovered.top) > 0.5)
        setHovered(current => (current === hovered ? { ...current, top } : current));
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(card.current);
    observer.observe(scroller.current);
    return () => observer.disconnect();
  }, [hovered, indexed, indexState, scroller]);

  // The rail sits at a fixed place in the pane, as in ChatGPT; when the pane is too narrow for the column to leave it room,
  // it hides instead of covering the text or moving.
  // The same merged count the render uses below: three indexed prompts and one new one show the rail, so measure it then too.
  const railShown =
    new Set(
      [
        ...(indexed?.threadId === threadId && !shownOnly ? indexed.data : []),
        ...(loaded?.threadId === threadId ? loaded.data : []),
      ].map(prompt => prompt.turnId),
    ).size >= 4;
  useLayoutEffect(() => {
    const root = scroller.current,
      element = rail.current;
    if (!root || !element) return;
    const check = () => {
      const column = root.querySelector(".chat-content");
      if (!column || !element.parentElement) return;
      const pane = element.parentElement.getBoundingClientRect().left;
      setClear(column.getBoundingClientRect().left - pane >= 16 + 28 + 4);
    };
    check();
    const observer = new ResizeObserver(check);
    observer.observe(root);
    const column = root.querySelector(".chat-content");
    if (column) observer.observe(column);
    return () => observer.disconnect();
  }, [scroller, railShown, threadId]);

  const loadedPrompts = loaded?.threadId === threadId ? loaded.data : [];
  const indexedPrompts = indexed?.threadId === threadId ? indexed.data : [];
  const indexedIds = new Set(indexedPrompts.map(prompt => prompt.turnId));
  const prompts =
    indexed?.threadId === threadId && !shownOnly
      ? [...indexedPrompts, ...loadedPrompts.filter(prompt => !indexedIds.has(prompt.turnId))]
      : loadedPrompts;
  const bookmarks = saved?.threadId === threadId ? saved.ids : new Set<string>();
  const preview = hovered && prompts.find(prompt => prompt.turnId === hovered.turnId);
  const reply = preview && indexedPrompts.find(prompt => prompt.turnId === preview.turnId)?.reply;
  const previewUnavailable = indexState?.threadId === threadId && indexState.status !== "loading";
  const activeIndex = hovered ? prompts.findIndex(prompt => prompt.turnId === hovered.turnId) : -1;
  // As in the ChatGPT app, the rail appears from four prompts (specs/chatgpt-chat-style.md; Masih, 29 Oct: "When there is
  // only one message we don't want this bar.").
  const latestButton = !onBottom ? null : jump === "bottom" ? (
    <Button variant="outline" size="icon-lg" className="scroll-to-bottom"
      aria-label="Scroll to bottom" title="Scroll to bottom" onClick={onBottom}>
      <ArrowDown size={16} />
    </Button>
  ) : jump === "prompt" && lastUser && threadId ? (
    <Button type="button" variant="ghost" size="icon-sm" className="jump-to-my-message"
      aria-label="My last message" title="My last message"
      onClick={() => {
        latestJump.current = latestId || null;
        onNavigate();
        setTarget({ threadId, turnId: lastUser.turnId, itemId: lastUser.item.id });
      }}>
      <ArrowUp size={16} aria-hidden />
    </Button>
  ) : null;
  if (prompts.length < 4) return latestButton;

  const select = ({ turnId, itemId }: Prompt) => {
    latestJump.current = null;
    if (threadId) setTarget({ threadId, turnId, ...(itemId === undefined ? {} : { itemId }) });
  };
  const toggleBookmark = (turnId: string) => {
    if (!threadId) return;
    const ids = new Set(bookmarks);
    if (ids.has(turnId)) ids.delete(turnId);
    else ids.add(turnId);
    setSaved({ threadId, ids });
    try {
      appStorage().setItem("elpis:prompt-rail-bookmarks:" + threadId, JSON.stringify([...ids]));
    } catch {
      /* The current chat still reflects the choice. */
    }
  };
  return (
    <>
    {latestButton}
    <nav
      ref={rail}
      className="prompt-rail"
      data-clear={clear}
      aria-label="User messages"
      title="Jump to an earlier prompt"
      data-indexed={indexedPrompts.length > 0}
      onMouseLeave={() => {
        cancelPreview();
        if (!rail.current?.contains(document.activeElement)) setHovered(null);
      }}
      onBlurCapture={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setHovered(null);
      }}
      onKeyDown={event => {
        if (event.key === "Escape") {
          cancelPreview();
          event.preventDefault();
          event.stopPropagation();
          (event.target as HTMLElement).blur();
          setHovered(null);
        }
      }}
    >
      <div ref={marks} className="prompt-rail-marks">
        {prompts.map((prompt, index) => {
          const distance = activeIndex < 0 ? -1 : Math.abs(index - activeIndex);
          const bookmarked = bookmarks.has(prompt.turnId);
          return (
            <Button
              variant="ghost"
              size="content"
              data-slot="prompt-mark"
              data-distance={distance >= 0 && distance <= 3 ? distance : undefined}
              data-bookmarked={bookmarked || undefined}
              key={prompt.turnId}
              className="prompt-tick"
              aria-label={"Jump to user message " + (index + 1) + (bookmarked ? ", bookmarked turn" : "")}
              aria-current={prompt.turnId === current ? "true" : undefined}
              aria-describedby={hovered?.turnId === prompt.turnId ? previewId : undefined}
              onMouseEnter={event => hover(prompt.turnId, event.currentTarget)}
              onFocus={event => show(prompt.turnId, event.currentTarget)}
              onClick={() => select(prompt)}
            >
              <i aria-hidden="true" />
            </Button>
          );
        })}
      </div>
      {preview && (
        <div
          ref={card}
          id={previewId}
          className="prompt-preview card card-border rounded-box border border-border bg-base-100 text-base-content shadow-lg"
          style={{ top: hovered.top }}
        >
          <div className="prompt-preview-heading">
            <Button type="button" variant="ghost" size="content" data-preview-text
              className="prompt-preview-title block truncate text-left font-medium hover:underline" onClick={() => select(preview)}>
              {firstLine(preview.text)}
            </Button>
            <Button
              variant="ghost"
              size="icon-xs"
              className="prompt-bookmark"
              aria-label={bookmarks.has(preview.turnId) ? "Remove bookmark" : "Bookmark turn"}
              aria-pressed={bookmarks.has(preview.turnId)}
              onClick={event => {
                event.stopPropagation();
                toggleBookmark(preview.turnId);
              }}
            >
              <Bookmark size={16} fill={bookmarks.has(preview.turnId) ? "currentColor" : "none"} aria-hidden="true" />
            </Button>
          </div>
          {typeof reply === "string" ? (
            <div data-preview-text className="prompt-preview-reply text-muted-foreground">
              <MarkdownText text={reply.trim() || "(No content)"} allowImages={false} />
            </div>
          ) : previewUnavailable ? (
            <p data-preview-text className="prompt-preview-reply text-muted-foreground">
              Preview unavailable
            </p>
          ) : (
            <div className="prompt-preview-skeleton animate-pulse" role="status">
              <span className="sr-only">Loading preview</span>
              <i className="skeleton" aria-hidden="true" />
              <i className="skeleton" aria-hidden="true" />
              <i className="skeleton" aria-hidden="true" />
            </div>
          )}
        </div>
      )}
    </nav>
    </>
  );
}
