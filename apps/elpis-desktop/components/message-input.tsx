"use client";

import { useContext, useEffect, useId, useState, type ComponentProps } from "react";
import { Textarea } from "@/components/ui/textarea";
import { OptionList } from "@/components/slash-menu";
import { EmojiContext } from "@/components/custom-emoji";
import { emojiQuery, favorites, matchingFavorites } from "@/lib/chat-emoji";

type Match = { field: HTMLTextAreaElement; end: number } & NonNullable<ReturnType<typeof emojiQuery>>;

export function MessageInput({
  emoji = true, onChange, onKeyDown, onBlur, ...props
}: ComponentProps<typeof Textarea> & { emoji?: boolean }) {
  const id = useId();
  const customEmoji = useContext(EmojiContext);
  const [match, setMatch] = useState<Match | null>(null);
  const [active, setActive] = useState(0);
  // Programmatic draft replacement moves the caret without firing an input event.
  useEffect(() => {
    if (!match) return;
    const { field, end, token } = match;
    const check = () => {
      if (field.selectionStart !== end || field.selectionEnd !== end || field.value.slice(end - token.length, end) !== token) {
        setMatch(null);
      }
    };
    field.addEventListener("selectionchange", check);
    return () => field.removeEventListener("selectionchange", check);
  }, [match]);
  const options = !emoji || !match ? [] : match.emoticon
    ? favorites.filter(item => item.key === match.query)
    : [
      ...matchingFavorites(match.query),
      ...[...customEmoji.values()].filter(item =>
        // The individual heart colors are available by name or by typing :bu.
        match.query ? item.key.startsWith(match.query) || item.description.toLowerCase().startsWith(match.query)
          : !item.variant
      ).map(item => ({ ...item, key: item.name })),
    ];
  // An exact personal name selects its artwork first. Prefixes retain the usual favorite order.
  if (match && !match.emoticon) {
    const exact = options.findIndex(item => item.name === `:${match.query}:`);
    if (exact > 0) options.unshift(...options.splice(exact, 1));
  }
  const open = options.length > 0;
  const selected = Math.min(active, options.length - 1);
  const pick = (index: number) => {
    const option = options[index];
    if (!match || !option) return;
    const { field, end, token } = match;
    const start = end - token.length;
    setMatch(null);
    if (field.value.slice(start, end) !== token) return;
    field.focus({ preventScroll: true });
    field.setSelectionRange(start, end);
    // Keep insertion in Chromium's native undo history and the regular draft change path.
    if (!document.execCommand("insertText", false, option.name)) {
      field.setRangeText(option.name, start, end, "end");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }
  };
  return (
    <>
      {open && (
        <OptionList id={id} label="Emoji" options={options} gridColumns={Math.min(options.length, 5)} active={selected} onHover={setActive} onPick={pick} />
      )}
      <Textarea
        {...props}
        {...(open ? { "aria-controls": id, "aria-activedescendant": `${id}-${options[selected]?.key}`, "aria-autocomplete": "list" } as const : {})}
        onChange={event => {
          onChange?.(event);
          const field = event.currentTarget;
          const end = field.selectionStart;
          const query = emoji && field.selectionEnd === end && emojiQuery(field.value.slice(Math.max(0, end - 26), end));
          if (!query) return setMatch(null);
          setActive(0);
          setMatch({ field, end, ...query });
        }}
        onBlur={event => { setMatch(null); onBlur?.(event); }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (!open || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return onKeyDown?.(event);
          // A complete face is ready to send as typed. Tab or a click explicitly inserts the glyph.
          if (match?.emoticon && event.key === "Enter") {
            setMatch(null);
            return onKeyDown?.(event);
          }
          if (event.key === "Escape") setMatch(null);
          else if (event.key === "Tab" || event.key === "Enter") pick(selected);
          else if (event.key === "Home" || event.key === "End") setActive(event.key === "Home" ? 0 : options.length - 1);
          else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            setActive((selected + options.length + (event.key === "ArrowRight" ? 1 : -1)) % options.length);
          } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            // Read the actual grid after narrow layouts and scrollbars have reduced the column count.
            const list = document.getElementById(id);
            const columns = list ? getComputedStyle(list).gridTemplateColumns.split(" ").length : 1;
            const stride = columns >= options.length ? 1 : columns;
            const column = selected % stride;
            const last = column + Math.floor((options.length - 1 - column) / stride) * stride;
            setActive(event.key === "ArrowDown"
              ? selected === last ? column : selected + stride
              : selected === column ? last : selected - stride);
          } else return onKeyDown?.(event);
          event.preventDefault();
          event.stopPropagation();
        }}
      />
    </>
  );
}
