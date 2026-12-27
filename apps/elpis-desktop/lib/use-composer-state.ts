import { useRef, useState, useSyncExternalStore } from "react";
import { mentionCandidate, type Mention } from "@/lib/mentions";

type Draft = { text: string; caret: number };

function createEditor() {
  let draft: Draft = { text: "", caret: 0 };
  let menu = { ...draft, hasText: false, occupied: false };
  const listeners = new Set<() => void>();
  const textRef = { current: "" };
  function update(text: string, caret: number) {
    if (draft.text === text && draft.caret === caret) return;
    textRef.current = text;
    draft = { text, caret };
    // Only the editor needs ordinary keystrokes. The workspace needs the send
    // state, and the complete input while a command or mention is being edited.
    const hasText = !!text.trim(), occupied = !!text;
    const query = text.startsWith("/") || (userToken.test(text) && !!mentionCandidate(text, caret));
    const menuText = query ? text : "";
    const menuCaret = query ? caret : 0;
    if (menu.occupied !== occupied || menu.hasText !== hasText || menu.text !== menuText || menu.caret !== menuCaret)
      menu = { text: menuText, caret: menuCaret, hasText, occupied };
    for (const listener of listeners) listener();
  }
  return {
    textRef,
    read: () => draft,
    controls: () => menu,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setText: (text: string) => update(text, text.length),
    setCaret: (caret: number) => update(draft.text, Math.min(caret, draft.text.length)),
  };
}

const userToken = /[@$]/;

export function useComposerState() {
  const [editor] = useState(createEditor);
  const { text, caret, hasText, occupied } = useSyncExternalStore(editor.subscribe, editor.controls, editor.controls);
  const { textRef, setText, setCaret } = editor;
  const [shellMode, setShellMode] = useState(false);
  const [hiddenFor, setHiddenFor] = useState<string | null>(null);
  const shellCreated = useRef<string | null>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  // A slash command may need a picker whose toolbar button is hidden.
  const [requestedPicker, setRequestedPicker] = useState<"permissions" | "model" | "effort" | null>(null);
  // A message carries the picked mentions whose @name is still in its text.
  const pickedMentions = useRef(new Map<string, Mention>());
  const filePickerRef = useRef<HTMLInputElement>(null);
  const [dictating, setDictating] = useState(false);
  const [voiceBusy, setVoiceBusy] = useState(false);
  return {
    editor,
    hasText,
    occupied,
    menuText: text,
    setText,
    hiddenFor,
    setHiddenFor,
    shellMode,
    setShellMode,
    shellCreated,
    textRef,
    composerRef,
    requestedPicker,
    setRequestedPicker,
    caret,
    setCaret,
    pickedMentions,
    filePickerRef,
    dictating,
    setDictating,
    voiceBusy,
    setVoiceBusy,
  };
}
