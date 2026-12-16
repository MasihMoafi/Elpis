"use client";
import { cloneElement, useEffect, useId, useState, type ReactElement, type ReactNode } from "react";
import { Tooltip as Primitive } from "@base-ui/react/tooltip";

const delay = 300;

function TooltipPopup({ id, content, detail, side = "top", glass, anchor }: {
  id: string;
  content: ReactNode;
  detail?: ReactNode;
  side?: "top" | "bottom";
  glass?: boolean;
  anchor?: HTMLElement;
}) {
  return (
    <Primitive.Portal>
      <Primitive.Positioner {...(anchor && { anchor })} side={side} sideOffset={6} className="isolate z-50 pointer-events-none">
        <Primitive.Popup
          id={id}
          role="tooltip"
          className={glass ? "hud-tooltip hud-tooltip-glass" : "hud-tooltip"}
          data-slot="tooltip-content"
        >
          <span>{content}</span>
          {detail ? <small>{detail}</small> : null}
        </Primitive.Popup>
      </Primitive.Positioner>
    </Primitive.Portal>
  );
}

/** A hover and focus tooltip as Claude's app shows on its icon buttons: the text, and a quieter detail line under it.
 * `suppressed` keeps it closed while the control's own popover is open. */
function Tooltip({
  content,
  detail,
  children,
  side = "top",
  suppressed = false,
  keyboardFocused,
  glass = false,
}: {
  content: ReactNode;
  detail?: ReactNode;
  children: ReactElement<{ "aria-describedby"?: string | undefined }>;
  side?: "top" | "bottom";
  suppressed?: boolean;
  /** A composite widget may keep keyboard focus on the trigger’s outer container. */
  keyboardFocused?: boolean | undefined;
  glass?: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const describedBy =
    [children.props["aria-describedby"], (open || keyboardFocused) && !suppressed ? id : undefined].filter(Boolean).join(" ") || undefined;
  return (
    <Primitive.Root open={suppressed ? false : keyboardFocused === undefined ? undefined : keyboardFocused || open} onOpenChange={setOpen}>
      <Primitive.Trigger
        data-tooltip-trigger=""
        delay={delay}
        closeDelay={0}
        render={cloneElement(children, { "aria-describedby": describedBy })}
      />
      <TooltipPopup id={id} content={content} detail={detail} side={side} glass={glass} />
    </Primitive.Root>
  );
}
export { Tooltip };

/** One shared trigger for native hints, including text, links and portalled controls.
 * Only the hovered title is masked. An empty title also blocks inherited browser
 * hints from a parent row. Watch that one target for changes while it is active. */
export function TitleTooltips() {
  const id = useId();
  const [hint, setHint] = useState<{ anchor: HTMLElement; text: string } | null>(null);
  useEffect(() => {
    let current: HTMLElement | null = null;
    let fromKeyboard = false;
    let release = () => {};
    let dismiss = () => {};
    const enter = (event: PointerEvent | FocusEvent) => {
      const keyboard = event.type === "focusin";
      const target = event.target;
      if (!(target instanceof Element) || (keyboard && !target.matches(":focus-visible"))) return;
      const anchor = target.closest<HTMLElement>("[title]");
      if (anchor === current && (keyboard || !fromKeyboard)) return;
      release();
      if (!(anchor instanceof HTMLElement) || !anchor.title || anchor instanceof HTMLIFrameElement) return;
      current = anchor;
      fromKeyboard = keyboard;
      let text = anchor.title;
      let timer: number | undefined;
      let visible = false;
      const explicit = target.closest("[data-tooltip-trigger]");
      const show = () => {
        if (!anchor.isConnected || !text || explicit || anchor.closest('[aria-haspopup][aria-expanded="true"], [data-popup-open]')) return;
        visible = true;
        const description = anchor.getAttribute("aria-describedby");
        anchor.setAttribute("aria-describedby", description ? `${description} ${id}` : id);
        setHint({ anchor, text });
      };
      dismiss = () => {
        window.clearTimeout(timer);
        if (!visible) return;
        visible = false;
        setHint(null);
        const remaining = anchor.getAttribute("aria-describedby")?.split(/\s+/).filter(value => value !== id).join(" ");
        if (remaining) anchor.setAttribute("aria-describedby", remaining);
        else anchor.removeAttribute("aria-describedby");
      };
      if (!keyboard) anchor.title = "";
      const observer = new MutationObserver(records => {
        if (records.some(record => record.attributeName === "title")) {
          text = anchor.title;
          if (!keyboard && text) {
            anchor.title = "";
            observer.takeRecords();
          }
        }
        if (!text || anchor.matches('[aria-haspopup][aria-expanded="true"], [data-popup-open]')) dismiss();
        else if (visible) setHint({ anchor, text });
      });
      observer.observe(anchor, { attributeFilter: ["title", "aria-expanded", "data-popup-open"] });
      release = () => {
        observer.disconnect();
        dismiss();
        if (!keyboard && anchor.getAttribute("title") === "" && text) anchor.title = text;
        current = null;
        release = dismiss = () => {};
      };
      if (keyboard) show();
      else timer = window.setTimeout(show, delay);
    };
    const leave = (event: PointerEvent | FocusEvent) => {
      if (fromKeyboard !== (event.type === "focusout")) return;
      if (current && !(event.relatedTarget instanceof Node && current.contains(event.relatedTarget))) release();
    };
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    document.addEventListener("pointerover", enter, options);
    document.addEventListener("pointerout", leave, options);
    document.addEventListener("focusin", enter, options);
    document.addEventListener("focusout", leave, options);
    document.addEventListener("pointerdown", () => dismiss(), options);
    document.addEventListener("keydown", event => { if (event.key === "Escape") dismiss(); }, options);
    window.addEventListener("blur", () => release(), { signal: controller.signal });
    return () => { controller.abort(); release(); };
  }, [id]);
  return hint ? (
    <Primitive.Root open>
      <TooltipPopup id={id} content={hint.text} anchor={hint.anchor} />
    </Primitive.Root>
  ) : null;
}
