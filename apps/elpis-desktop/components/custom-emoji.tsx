"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { emojiSymbol, emojiToken } from "@/lib/chat-emoji";

function emoji(key: string, description: string, src: string, variant = false) {
  const name = `:${key}:`;
  const icon = <img className="inline-emoji" src={src} alt="" title={name} draggable={false} />;
  return { key, name, description, icon, src, variant };
}

const heart = "/cheeky-heart.svg";
const defaults = [
  emoji("butt", "Cheeky heart", heart),
  ...["light", "peach", "tan", "brown", "deep"].map(color =>
    emoji(`butt_${color}`, `${color[0]!.toUpperCase()}${color.slice(1)} heart`, `${heart}#${color}`, true)),
];
const catalog = (items: typeof defaults) => new Map(items.map(item => [item.name, item]));
const builtIn = catalog(defaults);
export const EmojiContext = createContext(builtIn);

/** Personal artwork stays in the active desktop profile. */
export function EmojiProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState(builtIn);
  useEffect(() => {
    const update = (event: Event) => {
      const keys = (event as CustomEvent<string[]>).detail;
      const personal = keys.filter(key => !builtIn.has(`:${key}:`)).map(key =>
        emoji(key, key.replaceAll("_", " "), `/api/emoji/${key}`));
      setItems(catalog([...defaults, ...personal]));
    };
    window.addEventListener("elpis:emoji", update);
    return () => window.removeEventListener("elpis:emoji", update);
  }, []);
  return <EmojiContext.Provider value={items}>{children}</EmojiContext.Provider>;
}

function InlineEmoji({ name, symbol }: { name: string; symbol?: string | undefined }) {
  const item = useContext(EmojiContext).get(name);
  if (item) return <img className="inline-emoji" src={item.src} alt={item.description} data-sent-source={name} title={name} draggable={false} />;
  return symbol ? <span data-sent-source={name}>{symbol}</span> : name;
}

export function displayCustomEmoji(text: string) {
  if (!text.includes(":")) return text;
  return text.split(/(:[a-z_]{1,24}:)/gu).map((part, index) =>
    index % 2 ? <InlineEmoji key={index} name={part} /> : part);
}

/** Only sent prose expands shortcuts. An existing personal :name: always wins. */
export function displaySentEmoji(text: string) {
  return text.split(emojiToken).map((part, index) =>
    index % 2 ? <InlineEmoji key={index} name={part} symbol={emojiSymbol(part)} /> : displayCustomEmoji(part));
}
