export const favorites = [
  { key: "heart", name: "❤️", description: "Heart" },
  { key: "thinking", name: "🤔", description: "Thinking" },
  { key: "laughing", name: "😂", description: "Laughing" },
  { key: "cry", name: "😢", description: "Crying" },
  { key: "sob", name: "😭", description: "Sobbing" },
  { key: "grin", name: "😃", description: "Grinning" },
  { key: "smile", name: "🙂", description: "Smiling" },
  { key: "wink", name: "😉", description: "Winking" },
  { key: "rofl", name: "🤣", description: "Rolling with laughter" },
  { key: "sad", name: "🙁", description: "Sad" },
  { key: "thumbsup", name: "👍", description: "Thumbs up" },
  { key: "fire", name: "🔥", description: "Fire" },
  { key: "party", name: "🎉", description: "Party" },
  { key: "check", name: "✅", description: "Check mark" },
];

// Keep both spellings searchable without showing the same face twice on a bare colon.
const aliases = [{ key: "joy", name: "😂", description: "Tears of joy" }];
const names = new Map([...favorites, ...aliases].map(({ key, name }) => [key, name]));

export function matchingFavorites(query: string) {
  const matches = [...favorites, ...aliases].filter(item =>
    item.key.startsWith(query) || item.description.toLowerCase().startsWith(query));
  return matches.filter((item, index) => matches.findIndex(other => other.name === item.name) === index);
}
const faces = new Map([
  ["<3", "heart"], [":D", "grin"], [":-D", "grin"], [":)", "smile"], [":-)", "smile"],
  [";)", "wink"], [";-)", "wink"], [":(", "sad"], [":-(", "sad"], ["=)", "smile"],
]);

// Only complete tokens in prose qualify. Keep comparisons, identifiers and longer words literal.
export const emojiToken = /(?<![^\s([{«“"'])(:[a-z_]{1,24}:?|<3|[:;]-?[D()]|=\)+)(?=$|[\s!.,?؟،…;؛)\]}»”"'])/gu;

function faceKey(token: string) {
  return token.startsWith("=))") ? "rofl" : faces.get(token);
}

export function emojiSymbol(token: string) {
  const key = faceKey(token) ?? token.replace(/^:|:$/g, "");
  return names.get(key);
}

export function emojiQuery(beforeCaret: string) {
  const token = /(?<![^\s([{«“"'])(:[a-zA-Z_]{0,24}|<3|[:;]-?[D()]|=\)+)$/.exec(beforeCaret)?.[1];
  if (!token) return null;
  const face = faceKey(token);
  return { token, query: face ?? token.slice(1).toLowerCase(), emoticon: !!face };
}
