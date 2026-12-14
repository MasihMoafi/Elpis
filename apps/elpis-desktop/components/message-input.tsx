"use client";

import { useId, useState, type ComponentProps } from "react";
import { Textarea } from "@/components/ui/textarea";
import { OptionList } from "@/components/slash-menu";

const cheeky = { key: "butt", name: ":butt:", description: "Cheeky heart" };
function CheekyHeart({ preview = false }: { preview?: boolean }) {
  return <img className="inline-emoji" src="/cheeky-heart.svg" alt={preview ? "" : cheeky.description} title={cheeky.name} draggable={false} />;
}

const favorites = [
  { key: "heart", name: "❤️", description: "Heart" },
  { key: "thinking", name: "🤔", description: "Thinking" },
  { key: "laughing", name: "😂", description: "Laughing" },
  { ...cheeky, icon: <CheekyHeart preview /> },
];

/** Leave original messages intact for copying, editing and resending. */
export function displayEmoji(text: string) {
  if (!text.includes("<3") && !text.includes(cheeky.name)) return text;
  return text.split(/(`+[^`]*`+)/u).map((part, index) => {
    if (index % 2) return part;
    const hearts = part.replace(/(^|\s)<3(?=$|[\s!.,?؟])/gu, "$1❤️");
    if (!hearts.includes(cheeky.name)) return hearts;
    return hearts.split(cheeky.name).flatMap((piece, i) => i ? [<CheekyHeart key={i} />, piece] : [piece]);
  });
}

type Match = { field: HTMLTextAreaElement; start: number; end: number; query: string };

export function MessageInput({
  emoji = true, onChange, onKeyDown, onBlur, onSelect, ...props
}: ComponentProps<typeof Textarea> & { emoji?: boolean }) {
  const id = useId();
  const [match, setMatch] = useState<Match | null>(null);
  const [active, setActive] = useState(0);
  const options = emoji && match ? favorites.filter(item =>
    item.key.startsWith(match.query) || item.description.toLowerCase().startsWith(match.query)
  ) : [];
  const open = options.length > 0;
  const pick = (index: number) => {
    const option = options[index];
    if (!match || !option) return;
    const { field, start, end, query } = match;
    setMatch(null);
    if (field.value.slice(start, end).toLowerCase() !== ":" + query) return;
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
        <OptionList id={id} label="Emoji" options={options} active={active} onHover={setActive} onPick={pick} />
      )}
      <Textarea
        {...props}
        {...(open ? { "aria-controls": id, "aria-activedescendant": `${id}-${options[active]?.key}`, "aria-autocomplete": "list" } as const : {})}
        onChange={event => {
          onChange?.(event);
          const field = event.currentTarget;
          const end = field.selectionStart;
          const token = emoji && field.selectionEnd === end && /(?:^|\s):([a-z]{0,8})$/i.exec(field.value.slice(Math.max(0, end - 12), end));
          if (!token) return setMatch(null);
          const query = token[1]!.toLowerCase();
          setActive(0);
          setMatch({ field, start: end - query.length - 1, end, query });
        }}
        onSelect={event => {
          const field = event.currentTarget;
          if (match && (field.selectionStart !== match.end || field.selectionEnd !== match.end)) setMatch(null);
          onSelect?.(event);
        }}
        onBlur={event => { setMatch(null); onBlur?.(event); }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (!open || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return onKeyDown?.(event);
          if (event.key === "Escape") setMatch(null);
          else if (event.key === "Tab" || event.key === "Enter") pick(active);
          else if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) {
            const step = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : -1;
            setActive((active + options.length + step) % options.length);
          } else return onKeyDown?.(event);
          event.preventDefault();
          event.stopPropagation();
        }}
      />
    </>
  );
}
