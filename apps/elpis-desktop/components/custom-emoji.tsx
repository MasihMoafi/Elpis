"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { api } from "@/lib/api";

function emoji(key: string, description: string, src: string) {
  const name = `:${key}:`;
  const icon = <img className="inline-emoji" src={src} alt="" title={name} draggable={false} />;
  return { key, name, description, icon, src };
}

const heart = "/cheeky-heart.svg";
const defaults = [
  emoji("butt", "Cheeky heart", heart),
  ...["light", "peach", "tan", "brown", "deep"].map(color =>
    emoji(`butt_${color}`, `${color[0]!.toUpperCase()}${color.slice(1)} heart`, `${heart}#${color}`)),
];
const catalog = (items: typeof defaults) => new Map(items.map(item => [item.name, item]));
const builtIn = catalog(defaults);
export const EmojiContext = createContext(builtIn);

/** Personal artwork stays in the active desktop profile. */
export function EmojiProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState(builtIn);
  useEffect(() => {
    const controller = new AbortController();
    void api<{ keys?: string[] }>("/emoji", undefined, controller.signal).then(({ keys }) => {
      if (!keys?.length || controller.signal.aborted) return;
      const personal = keys.filter(key => !builtIn.has(`:${key}:`)).map(key =>
        emoji(key, key.replaceAll("_", " "), `/api/emoji/${key}`));
      setItems(catalog([...defaults, ...personal]));
    }).catch(() => { /* Keep built-in emoji available with older bridges. */ });
    return () => controller.abort();
  }, []);
  return <EmojiContext.Provider value={items}>{children}</EmojiContext.Provider>;
}

function InlineEmoji({ name }: { name: string }) {
  const item = useContext(EmojiContext).get(name);
  return item ? <img className="inline-emoji" src={item.src} alt={item.description} title={name} draggable={false} /> : name;
}

export function displayCustomEmoji(text: string) {
  if (!text.includes(":")) return text;
  return text.split(/(:[a-z_]{1,24}:)/gu).map((part, index) =>
    index % 2 ? <InlineEmoji key={index} name={part} /> : part);
}
