import { readPreferences, type Preferences } from "@/lib/preferences";
import { historyShortcut, isMacPlatform, shortcutLetter } from "@/lib/history-shortcut";

/** The ChatGPT app's shortcuts that Elpis implements. One list for the handler's documentation,
 * the Ctrl+/ dialog and Settings › Keyboard shortcuts; add a row only with its handler. */
export type Shortcut = { id: string; group: "Chat" | "Navigation" | "App"; label: string; keys: string[] };

export const SHORTCUTS: Shortcut[] = [
  { id: "expand-chat", group: "Chat", label: "Expand chat", keys: [] },
  { id: "new-chat", group: "Chat", label: "New chat", keys: ["Ctrl+N"] },
  { id: "queue-message", group: "Chat", label: "Queue a message while Elpis is working", keys: ["Alt+Enter", "Alt+N"] },
  { id: "side-chat", group: "Chat", label: "Toggle side chat", keys: ["Ctrl+;"] },
  // Native File menu and the split surface own these handlers.
  { id: "new-window", group: "Chat", label: "New Session in New Window", keys: ["Ctrl+Shift+N"] },
  { id: "next-pane", group: "Navigation", label: "Focus next split view", keys: ["Ctrl+Alt+]"] },
  { id: "previous-pane", group: "Navigation", label: "Focus previous split view", keys: ["Ctrl+Alt+["] },
  { id: "open-split", group: "Navigation", label: "Open session in split view", keys: ["Alt+click"] },
  {
    id: "rename",
    group: "Chat",
    label: "Rename chat (F2 on a focused chat in the sidebar)",
    keys: ["Ctrl+Alt+R", "F2"],
  },
  { id: "archive", group: "Chat", label: "Archive chat", keys: ["Ctrl+Shift+A"] },
  { id: "pin", group: "Chat", label: "Toggle pin", keys: ["Ctrl+Alt+P"] },
  { id: "chat-to-top", group: "Chat", label: "Move the selected chat to the top of its list", keys: ["Ctrl+["] },
  { id: "chat-to-bottom", group: "Chat", label: "Move the selected chat to the bottom of its list", keys: ["Ctrl+]"] },
  // Handled by the sidebar's chat list (components/use-workspace-controller.tsx), where the row has focus.
  { id: "delete", group: "Chat", label: "Delete the selected chats in the sidebar", keys: ["D"] },
  {
    id: "select-chats",
    group: "Chat",
    label: "Select several chats in the sidebar (Esc clears)",
    keys: ["Ctrl+click", "Shift+click"],
  },
  {
    id: "undo-delete",
    group: "Chat",
    label: "Undo the last chat action or sidebar hide (outside text fields)",
    keys: ["Ctrl+Z"],
  },
  { id: "redo-chat", group: "Chat", label: "Redo the last undone action (outside text fields)", keys: ["Ctrl+Shift+Z", "Ctrl+Y"] },
  { id: "command-menu", group: "Navigation", label: "Command menu", keys: ["Ctrl+K"] },
  { id: "go-loveSpot", group: "Navigation", label: "Open Love Spot", keys: ["Ctrl+L"] },
  { id: "go-mother", group: "Navigation", label: "Open Elpis", keys: ["Ctrl+E"] },
  { id: "go-canvas", group: "Navigation", label: "Open Workflows", keys: ["Ctrl+G"] },
  { id: "go-customize", group: "Navigation", label: "Open Customize", keys: ["Ctrl+U"] },
  { id: "go-observability", group: "Navigation", label: "Open Observability", keys: ["Ctrl+O"] },
  { id: "search", group: "Navigation", label: "Search chats", keys: ["Ctrl+Shift+K"] },
  { id: "previous-chat", group: "Navigation", label: "Previous chat", keys: ["Ctrl+Shift+[", "Ctrl+PageUp"] },
  { id: "next-chat", group: "Navigation", label: "Next chat", keys: ["Ctrl+Shift+]", "Ctrl+PageDown"] },
  { id: "go-to-chat", group: "Navigation", label: "Go to chat 1–9", keys: ["Alt+1…9"] },
  { id: "list-chat", group: "Navigation", label: "Previous or next chat in the sidebar", keys: ["↑", "↓"] },
  // Handled by the message box (components/use-workspace-controller.tsx), as in Claude Code.
  {
    id: "cycle-mode",
    group: "Chat",
    label: "Cycle Ask for approval, Approve for me and Plan mode (in the message box)",
    keys: ["Shift+Tab"],
  },
  // Handled by the message box and the chat (components/use-workspace-controller.tsx, lib/prompt-history.ts), as in Claude.
  { id: "stop", group: "Chat", label: "Stop the response", keys: ["Esc"] },
  { id: "edit-last", group: "Chat", label: "Edit your last message (in an empty message box)", keys: ["Esc Esc"] },
  {
    id: "prompt-history",
    group: "Chat",
    label: "Step through the messages you sent (in the message box)",
    keys: ["↑", "↓"],
  },
  { id: "search-history", group: "Chat", label: "Search the messages you sent (in the message box)", keys: ["Ctrl+R"] },
  { id: "new-tab", group: "Chat", label: "New chat tab", keys: ["Ctrl+T"] },
  { id: "close-tab", group: "Chat", label: "Close chat tab", keys: ["Ctrl+W"] },
  { id: "next-tab", group: "Navigation", label: "Next chat tab", keys: ["Ctrl+Tab"] },
  { id: "previous-tab", group: "Navigation", label: "Previous chat tab", keys: ["Ctrl+Shift+Tab"] },
  { id: "back", group: "Navigation", label: "Back to the previous chat or page", keys: ["Alt+←"] },
  { id: "forward", group: "Navigation", label: "Forward again", keys: ["Alt+→"] },
  { id: "terminal", group: "App", label: "Toggle terminal", keys: ["Ctrl+`"] },
  { id: "full-view", group: "App", label: "Toggle full view", keys: ["Ctrl+Shift+F"] },
  // Claude opens its Files pane with Ctrl+Shift+F, which here is the full view; Files takes the next free letter (VS Code's Explorer key).
  { id: "files", group: "App", label: "Toggle Files", keys: ["Ctrl+Shift+E"] },
  { id: "sidebar", group: "App", label: "Toggle sidebar", keys: ["Ctrl+Shift+S", "Ctrl+B"] },
  { id: "copy-folder", group: "App", label: "Copy working directory", keys: ["Ctrl+Shift+C"] },
  { id: "settings", group: "App", label: "Settings", keys: ["Ctrl+,"] },
  { id: "theme", group: "App", label: "Choose a theme and character", keys: ["Ctrl+Shift+L"] },
  { id: "shortcuts", group: "App", label: "Show keyboard shortcuts", keys: ["Ctrl+/"] },
];

// These actions run through shortcutFor. The other entries document native window controls,
// mouse gestures or keys whose meaning depends on focus in the composer/sidebar.
const APP_BINDINGS = new Set([
  "new-chat",
  "expand-chat",
  "side-chat",
  "rename",
  "archive",
  "pin",
  "chat-to-top",
  "chat-to-bottom",
  "undo-delete",
  "redo-chat",
  "command-menu",
  "search",
  "previous-chat",
  "next-chat",
  "new-tab",
  "close-tab",
  "next-tab",
  "previous-tab",
  "back",
  "forward",
  "terminal",
  "full-view",
  "files",
  "sidebar",
  "copy-folder",
  "settings",
  "shortcuts",
  "theme",
  "go-loveSpot",
  "go-mother",
  "go-canvas",
  "go-customize",
  "go-observability",
]);
export const canCustomizeShortcut = (id: string) => APP_BINDINGS.has(id);

export function shortcutBindings(preferences: Pick<Preferences, "shortcutBindings">): Record<string, string> {
  try {
    const value: unknown = JSON.parse(preferences.shortcutBindings);
    if (value && typeof value === "object" && !Array.isArray(value))
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).filter(
          (entry): entry is [string, string] =>
            APP_BINDINGS.has(entry[0]) && typeof entry[1] === "string" && entry[1].length < 100,
        ),
      );
  } catch {
    /* Invalid saved bindings keep their defaults. */
  }
  return {};
}

export function configuredShortcuts(preferences: Pick<Preferences, "shortcutBindings">): Shortcut[] {
  const bindings = shortcutBindings(preferences);
  return SHORTCUTS.map(item => {
    const binding = bindings[item.id];
    return Object.hasOwn(bindings, item.id) ? { ...item, keys: binding ? [binding] : [] } : item;
  });
}

type KeyPress = Pick<KeyboardEvent, "code" | "key" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey"> &
  Partial<Pick<KeyboardEvent, "defaultPrevented" | "isComposing">>;
/** Stable physical punctuation names keep Ctrl+Shift+[ independent of the keyboard's shifted character. */
export function keyCombination(event: KeyPress): string | null {
  if (/^(Control|Alt|Shift|Meta)(Left|Right)$/.test(event.code)) return null;
  const punctuation: Record<string, string> = {
    BracketLeft: "[",
    BracketRight: "]",
    Backquote: "`",
    Semicolon: ";",
    Quote: "'",
    Slash: "/",
    Backslash: "\\",
    Comma: ",",
    Period: ".",
    Minus: "-",
    Equal: "=",
  };
  const key =
    punctuation[event.code] ??
    (event.code.startsWith("Key")
      ? event.code.slice(3)
      : event.code.startsWith("Digit")
        ? event.code.slice(5)
        : event.code.startsWith("Arrow")
          ? event.code.slice(5)
          : event.code === "Space"
            ? "Space"
            : event.key.length === 1
              ? event.key.toUpperCase()
              : event.code);
  return [event.ctrlKey && "Ctrl", event.altKey && "Alt", event.shiftKey && "Shift", event.metaKey && "Super", key]
    .filter(Boolean)
    .join("+");
}

/** Editing shortcuts belong to the focused text field, even with custom app bindings. */
export function isNativeTextShortcut(
  event: KeyPress,
  {
    platform = typeof navigator === "undefined" ? "" : navigator.platform,
    editable = true,
  }: { platform?: string; editable?: boolean } = {},
): boolean {
  const mac = isMacPlatform(platform);
  const nativeModifier = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (!nativeModifier || event.altKey) return false;
  if (historyShortcut(event, platform)) return editable;
  return (
    !event.shiftKey &&
    (shortcutLetter(event, "a") ||
      shortcutLetter(event, "c") ||
      (editable && (shortcutLetter(event, "v") || shortcutLetter(event, "x"))))
  );
}

/** Search accepts a key combination without consuming ordinary text editing keys. */
export function shortcutSearchKey(event: KeyPress): string | null {
  if (
    event.isComposing ||
    !(event.ctrlKey || event.metaKey || event.altKey) ||
    event.key === "Tab" ||
    isNativeTextShortcut(event)
  )
    return null;
  return keyCombination(event);
}

/** The chat actions' undo history (lib/chat-undo.ts) is not the undo history of another page, panel or popup. */
export function shortcutInScope(id: string, view: string, inSidebar: boolean, inOtherSurface = false): boolean {
  // The browser's address bar and the terminal keep Ctrl+L, Ctrl+U and the rest while the focus is there.
  if (id.startsWith("go-")) return !inOtherSurface;
  return (id !== "undo-delete" && id !== "redo-chat") || (!inOtherSurface && (inSidebar || view === "chat"));
}

const normalized = (keys: string) =>
  keys
    .replace(/Super|Command|Cmd/g, "Ctrl")
    .replace("←", "Left")
    .replace("→", "Right")
    .toLowerCase()
    .split("+")
    .sort()
    .join("+");
/** The key shown beside a command's name: the one chosen in Settings → Keyboard shortcuts, else the default; none when turned off. */
export function shortcutHint(
  id: string,
  preferences: Pick<Preferences, "shortcutBindings"> = readPreferences(),
): string | undefined {
  return configuredShortcuts(preferences).find(item => item.id === id)?.keys[0];
}
/** A control's native tooltip follows the same saved binding as menus, including no key when disabled. */
export function shortcutTitle(label: string, id: string, preferences: Pick<Preferences, "shortcutBindings">): string {
  const hint = shortcutHint(id, preferences);
  return hint ? `${label} (${hint})` : label;
}
export function shortcutConflict(
  id: string,
  binding: string,
  preferences: Pick<Preferences, "shortcutBindings">,
): string | undefined {
  return configuredShortcuts(preferences).find(
    item => item.id !== id && item.keys.some(key => normalized(key) === normalized(binding)),
  )?.label;
}

/** Which app shortcut a key event triggers. Undo and copy-folder retain their text-field behavior. */
export function shortcutFor(
  event: KeyPress,
  typing: boolean,
  textContext: "editable" | "read-only" | "none" = typing ? "editable" : "none",
): { id: string; index?: number } | null {
  if (event.defaultPrevented || event.isComposing) return null;
  if (textContext !== "none" && isNativeTextShortcut(event, { editable: textContext === "editable" })) return null;
  if (!event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && !/^F\d+$/.test(event.code)) return null;
  const bindings = shortcutBindings(readPreferences()),
    pressed = keyCombination(event);
  for (const [id, binding] of Object.entries(bindings)) {
    if (binding && pressed && normalized(binding) === normalized(pressed)) {
      return typing && (id === "undo-delete" || id === "redo-chat" || id === "copy-folder") ? null : { id };
    }
  }
  const hit = defaultShortcutFor(event, typing);
  return hit && Object.hasOwn(bindings, hit.id) ? null : hit;
}

function defaultShortcutFor(event: KeyPress, typing: boolean): { id: string; index?: number } | null {
  const ctrl = event.ctrlKey || event.metaKey,
    key = event.key.toLowerCase();
  // The shared undo/redo rule; in a text field both stay the field's own.
  const history = typing ? null : historyShortcut(event, typeof navigator === "undefined" ? "" : navigator.platform);
  if (history) return { id: history === "undo" ? "undo-delete" : "redo-chat" };
  if (ctrl && !event.altKey && !event.shiftKey) {
    if (key === "n") return { id: "new-chat" };
    if (key === ";") return { id: "side-chat" };
    if (key === "k") return { id: "command-menu" };
    if (shortcutLetter(event, "l")) return { id: "go-loveSpot" };
    if (shortcutLetter(event, "e")) return { id: "go-mother" };
    if (shortcutLetter(event, "g")) return { id: "go-canvas" };
    if (shortcutLetter(event, "u")) return { id: "go-customize" };
    if (shortcutLetter(event, "o")) return { id: "go-observability" };
    if (key === "b") return { id: "sidebar" };
    if (key === "t") return { id: "new-tab" };
    if (key === "w") return { id: "close-tab" };
    if (key === "tab") return { id: "next-tab" };
    if (event.code === "Backquote") return { id: "terminal" };
    if (key === ",") return { id: "settings" };
    if (key === "/") return { id: "shortcuts" };
    if (event.code === "BracketLeft") return { id: "chat-to-top" };
    if (event.code === "BracketRight") return { id: "chat-to-bottom" };
    if (key === "pageup") return { id: "previous-chat" };
    if (key === "pagedown") return { id: "next-chat" };
  }
  if (ctrl && event.shiftKey && !event.altKey) {
    if (key === "k") return { id: "search" };
    if (shortcutLetter(event, "l")) return { id: "theme" };
    if (key === "s") return { id: "sidebar" };
    if (key === "tab") return { id: "previous-tab" };
    if (key === "a") return { id: "archive" };
    if (key === "c" && !typing) return { id: "copy-folder" };
    if (key === "f") return { id: "full-view" };
    if (key === "e") return { id: "files" };
    if (event.code === "BracketLeft") return { id: "previous-chat" };
    if (event.code === "BracketRight") return { id: "next-chat" };
  }
  if (ctrl && event.altKey && !event.shiftKey) {
    if (key === "r") return { id: "rename" };
    if (key === "p") return { id: "pin" };
  }
  if (event.altKey && !ctrl && !event.shiftKey && (event.key === "ArrowLeft" || event.key === "ArrowRight"))
    return { id: event.key === "ArrowLeft" ? "back" : "forward" };
  if (event.altKey && !ctrl && !event.shiftKey && /^Digit[1-9]$/.test(event.code))
    return { id: "go-to-chat", index: Number(event.code.slice(5)) - 1 };
  return null;
}
