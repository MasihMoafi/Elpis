// @-mentions in the message box: finding the "@query" under the caret, ranking what it can name (the project's
// files and the person's other chats), inserting the choice, and which choices the message still carries when sent.

/** What a message carries for a mention: the engine's native `mention` input (name and path). */
export type Mention = { name: string; path: string; kind?: "skill" };
/** One line of the picker: a file or a chat, `detail` being the words shown beside its name. */
export type MentionItem = { kind: "file" | "chat" | "skill" | "plugin" | "connector" | "app"; name: string; detail: string; path: string;
  pluginEntry?: { id: string; label: string }; entryPath?: string };

/** Only configured, enabled integrations have a runtime identity suitable for an explicit mention. */
export function integrationMentions(snapshot: {
  skills?: { data?: { id: string; name: string; path: string; enabled: boolean; plugin?: string | null }[] };
  plugins?: { data?: { id: string; name: string; enabled: boolean }[] };
  connectors?: { data?: { name: string; enabled: boolean; transport: string }[] };
}): MentionItem[] {
  const skills: MentionItem[] = (snapshot.skills?.data ?? [])
    .filter(s => s.enabled === true && typeof s.id === "string" && !!s.id && typeof s.path === "string" && /(?:^|[\\/])SKILL\.md$/i.test(s.path))
    .map(s => ({
      kind: "skill", name: s.id, detail: "Skill", path: s.path,
      ...(s.plugin && s.id.endsWith(":index") && s.name && s.name !== s.id
        ? { pluginEntry: { id: s.plugin, label: s.name } } : {}),
    }));
  const plugins: MentionItem[] = (snapshot.plugins?.data ?? [])
    .filter(p => p.enabled === true && typeof p.id === "string" && !!p.id && typeof p.name === "string" && !!p.name)
    .map(p => ({ kind: "plugin", name: p.name, detail: "Plugin", path: `plugin://${p.id}` }));
  const connectors: MentionItem[] = (snapshot.connectors?.data ?? [])
    .filter(c => c.enabled === true && (c.transport === "stdio" || c.transport === "http") && typeof c.name === "string" && !!c.name)
    .map(c => ({ kind: "connector", name: c.name, detail: "Connector", path: `mcp://${c.name}` }));
  return [...skills, ...plugins, ...connectors];
}

// An enabled index skill can be available before the larger connector catalog.
// Preserve the plugin mention for its tools and attach the exact entry skill for its instructions.
export function pluginMentions(skills: MentionItem[], integrations: MentionItem[]) {
  const byPath = new Map(integrations.map(item => [item.path, item]));
  for (const { pluginEntry, path: entryPath } of skills) {
    if (!pluginEntry) continue;
    const path = `plugin://${pluginEntry.id}`;
    const name = byPath.get(path)?.name || pluginEntry.label;
    byPath.set(path, { kind: "plugin", name, path, detail: "Plugin", entryPath });
  }
  return [...byPath.values()];
}

const SHOWN = 8,
  CHATS = 3;
const space = /\s/;

/** @ searches all mentions. $ searches skills at the same word boundaries. */
export function mentionAt(text: string, caret: number, integrations: MentionItem[] = []): { start: number; query: string } | null {
  const token = mentionCandidate(text, caret);
  if (!token || !token.query.includes(" ")) return token;
  const query = token.query.toLowerCase();
  return integrations.some(item => item.name.toLowerCase().startsWith(query)) ? token : null;
}

// The editor has no catalog. Pass a possible multiword name on to the picker,
// which checks real names before opening or consuming any keys.
export function mentionCandidate(text: string, caret: number) {
  let start = caret;
  while (start > 0 && !space.test(text.charAt(start - 1))) start--;
  if (start >= caret || (text[start] !== "@" && text[start] !== "$")) {
    const at = text.lastIndexOf("@", caret - 1);
    if (at < 0 || (at > 0 && !space.test(text[at - 1]!))) return null;
    const query = text.slice(at + 1, caret);
    if (query.length > 128 || !query.includes(" ") || /[\r\n\t]/.test(query)) return null;
    return { start: at, query };
  }
  if (text[start] === "$" && !/^[\p{L}_][\p{L}\p{N}_:-]*$|^$/u.test(text.slice(start + 1, caret))) return null;
  return { start, query: text.slice(start + 1, caret) };
}

/** 0 the path starts with the query, 1 the file name does, 2 the file name contains it, 3 the path does; null no match. */
function score(item: MentionItem, query: string): number | null {
  const name = item.name.toLowerCase(),
    base = item.kind === "file" ? name.slice(name.lastIndexOf("/") + 1) : name;
  if (item.kind === "plugin" && (name === query || name.replaceAll(" ", "-") === query)) return -1;
  if (name.startsWith(query)) return 0;
  if (base.startsWith(query)) return 1;
  if (base.includes(query)) return 2;
  return name.includes(query) ? 3 : null;
}

/** The Files pane's find: the files whose path holds the query, ranked as the picker ranks them, then those holding its
 * letters in that order (`lpar` finds `src/lib/parser.ts`); with nothing typed, all of them as given. */
export function rankFiles(files: string[], typed: string): string[] {
  const query = typed.trim().toLowerCase();
  if (!query) return files;
  const inOrder = (name: string) => {
    let at = 0;
    for (const letter of query) {
      at = name.indexOf(letter, at) + 1;
      if (!at) return false;
    }
    return true;
  };
  return files
    .map((name, order) => ({
      name,
      order,
      rank: score({ kind: "file", name, detail: "", path: name }, query) ?? (inOrder(name.toLowerCase()) ? 4 : null),
    }))
    .filter((entry): entry is { name: string; order: number; rank: number } => entry.rank !== null)
    .sort((a, b) => a.rank - b.rank || a.name.length - b.name.length || a.order - b.order)
    .map(entry => entry.name);
}

/** The picker's lines: with nothing typed the first files then up to three chats; otherwise the best matches. */
export function rankMentions(items: MentionItem[], typed: string): MentionItem[] {
  const query = typed.toLowerCase();
  if (!query) {
    if (items.some(item => item.kind !== "file" && item.kind !== "chat")) {
      const selected: MentionItem[] = [];
      for (const [kind, limit] of [["file", 2], ["skill", 2], ["plugin", 1], ["app", 1], ["connector", 1], ["chat", 1]] as const)
        selected.push(...items.filter(item => item.kind === kind).slice(0, limit));
      return [...selected, ...items.filter(item => !selected.includes(item))].slice(0, SHOWN);
    }
    const files = items.filter(item => item.kind === "file"),
      chats = items.filter(item => item.kind === "chat");
    const chatCount = Math.min(chats.length, Math.max(CHATS, SHOWN - files.length));
    return [...files.slice(0, SHOWN - chatCount), ...chats.slice(0, chatCount)];
  }
  return items
    .map((item, order) => ({ item, order, rank: score(item, query) }))
    .filter((entry): entry is { item: MentionItem; order: number; rank: number } => entry.rank !== null)
    .sort((a, b) => a.rank - b.rank || a.item.name.length - b.item.name.length || a.order - b.order)
    .slice(0, SHOWN)
    .map(entry => entry.item);
}

/** Keep the first path in catalog order for each command. Built-ins reserve their slash name only. */
export function skillChoices(items: MentionItem[], reserved: { name: string }[] = []): MentionItem[] {
  const seen = new Set(reserved.map(item => item.name));
  return items.filter(item => {
    if (item.kind !== "skill" || seen.has(item.name)) return false;
    seen.add(item.name);
    return true;
  });
}

/** A slash skill completes to the same explicit $name as a dollar selection. */
export function insertMention(
  text: string,
  start: number,
  caret: number,
  name: string,
): { text: string; caret: number } {
  const token = `${text[start] === "@" ? "@" : "$"}${name} `;
  return { text: text.slice(0, start) + token + text.slice(caret), caret: start + token.length };
}

/** Keep a picked path only while the matching token remains in the draft. */
export function usedMentions(text: string, picked: Mention[]): Mention[] {
  const seen = new Set<string>();
  return picked.filter(mention => {
    const present = (prefix: string) => {
      const token = `${prefix}${mention.name}`;
      let start = text.indexOf(token);
      while (start !== -1) {
        const before = start === 0 || /\s/.test(text[start - 1]!);
        const after = start + token.length === text.length || /[\s,!?;\)\]}]/.test(text[start + token.length]!);
        if (before && after) return true;
        start = text.indexOf(token, start + 1);
      }
      return false;
    };
    if (seen.has(mention.path) || !(present("@") || (mention.kind === "skill" && present("$")))) return false;
    seen.add(mention.path);
    return true;
  });
}
