"use client";

import { createContext, isValidElement, useContext, useEffect, useState, type ReactNode } from "react";
import { emojiSymbol, emojiToken } from "@/lib/chat-emoji";

function EmojiImage({ src, name, description, fallback }: {
  src: string;
  name: string;
  description?: string;
  fallback: ReactNode;
}) {
  const [unavailable, setUnavailable] = useState(false);
  if (unavailable) return fallback;
  return (
    <img className="inline-emoji" src={src} alt={description ?? ""} title={name} draggable={false}
      data-sent-source={description ? name : undefined} onError={() => setUnavailable(true)} />
  );
}

function emoji(key: string, description: string, src: string, variant = false) {
  const name = `:${key}:`;
  const icon = <EmojiImage src={src} name={name} fallback={<span aria-hidden>{emojiSymbol(name) ?? "?"}</span>} />;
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

function InlineEmoji({ name, symbol, fallback }: { name: string; symbol?: string | undefined; fallback?: ReactNode }) {
  const item = useContext(EmojiContext).get(name);
  const text = symbol ? <span data-sent-source={name}>{symbol}</span> : fallback ?? name;
  return item ? <EmojiImage key={item.src} src={item.src} name={name} description={item.description} fallback={text} /> : text;
}

export function displayCustomEmoji(text: string) {
  if (!text.includes(":")) return text;
  return text.split(/(:[a-z_]{1,24}:)/gu).map((part, index) =>
    index % 2 ? <InlineEmoji key={index} name={part} /> : part);
}

/** Some replies quote one personal emoji as inline code. Only inspect prose children, never a pre block. */
export function displayReplyEmoji(child: ReactNode) {
  if (typeof child === "string") return displayCustomEmoji(child);
  if (!isValidElement<{ children?: ReactNode }>(child) || child.type !== "code") return child;
  const name = child.props.children;
  return typeof name === "string" && /^:[a-z_]{1,24}:$/u.test(name) && !builtIn.has(name)
    ? <InlineEmoji name={name} fallback={child} />
    : child;
}

/** Only sent prose expands shortcuts. An existing personal :name: always wins. */
export function displaySentEmoji(text: string) {
  return text.split(emojiToken).map((part, index) =>
    index % 2 ? <InlineEmoji key={index} name={part} symbol={emojiSymbol(part)} /> : displayCustomEmoji(part));
}
