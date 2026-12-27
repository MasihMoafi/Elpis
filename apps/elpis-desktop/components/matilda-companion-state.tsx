"use client";

import { useMood, useHerVoice } from "./matilda-voice";
import { useCallback, useEffect, useRef, useState } from "react";
import { useMatildaMiniChat } from "@/components/matilda-mini-chat";
import { useThemeCharacter } from "@/lib/theme-characters";
import { api, signedIn } from "@/lib/api";
import { MATILDA_CHANGED } from "@/lib/matilda";
import { errorText } from "@/lib/error-text.mts";
import type { Companion } from "./matilda-companion-shared";

export function useCompanionState() {
  const [confirmed, setConfirmed] = useState<Companion | null>(null);
  const [pendingPin, setPendingPin] = useState<boolean>();
  const state = pendingPin === undefined ? confirmed : {
    favorite: null, music: null, reason: "", ...confirmed, pinned: pendingPin,
  };
  const [chatOpen, setChatOpen] = useState(false);
  const mini = useMatildaMiniChat(chatOpen, "bb", state?.threadId);
  const voice = useHerVoice();
  // Pinning and opening the panel change placement, never the active portrait.
  const character = useThemeCharacter();
  const mood = useMood(
    mini.posting || mini.conversation.busy,
    mini.conversation.entries.filter(entry => entry.item.type === "agentMessage").length,
    voice.call,
  );
  const suppressClick = useRef(false),
    faceRef = useRef<HTMLButtonElement>(null),
    floatRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!state?.pinned) setChatOpen(false);
  }, [state?.pinned]);
  // Her chat is part of her, like a pet's (29 Oct: dragging her "broke" the chatbox, which trailed and jumped as a separate
  // popover). Escape closes it and gives her the focus back; a press anywhere else closes it.
  useEffect(() => {
    if (!chatOpen) return;
    const menus = "[data-matilda-character-menu], [data-matilda-portrait-menu], [data-matilda-notice-menu]";
    const inMenu = (event: Event) => {
      // The pinned voice list lives in a portal outside the floating chat.
      const list = floatRef.current?.querySelector('[data-slot="select-trigger"][aria-controls]')?.getAttribute("aria-controls");
      return event.composedPath().some(node => node instanceof Element && (node.matches(menus) || node.id === list));
    };
    const key = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        if (inMenu(event) || document.querySelector(`:is(${menus})[data-open]`)) return;
        setChatOpen(false);
        faceRef.current?.focus();
      }
    };
    const press = (event: globalThis.PointerEvent) => {
      if (inMenu(event)) return;
      if (!floatRef.current?.contains(event.target as Node)) setChatOpen(false);
    };
    document.addEventListener("keydown", key);
    document.addEventListener("pointerdown", press, true);
    return () => {
      document.removeEventListener("keydown", key);
      document.removeEventListener("pointerdown", press, true);
    };
  }, [chatOpen]);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  // Pinning leaves her board on/off alone; the pinned chat works either way (1 Nov).
  const generation = useRef(0),
    working = useRef<Promise<void> | null>(null);
  const refresh = useCallback(async () => {
    if (working.current) return;
    const request = ++generation.current;
    try {
      const value = await api<Companion>("/love-spot/companion?page=global");
      if (request === generation.current) {
        setConfirmed(value);
        setError("");
      }
    } catch (cause) {
      if (request === generation.current) setError(errorText(cause, "Matilda could not load."));
    }
  }, []);
  useEffect(() => {
    let live = true,
      ready = false;
    // Loads after sign-in; a refused token is the page's one banner, not a second alert here.
    void signedIn(() => live).then(ok => {
      if (ok && live) {
        ready = true;
        void refresh();
      }
    });
    const visible = () => {
      if (ready && document.visibilityState === "visible") void refresh();
    };
    window.addEventListener("focus", visible);
    window.addEventListener(MATILDA_CHANGED, visible);
    return () => {
      live = false;
      generation.current++;
      window.removeEventListener("focus", visible);
      window.removeEventListener(MATILDA_CHANGED, visible);
    };
  }, [refresh]);
  function act(action: "pin" | "unpin" | "toggle-mute", openNotice = false) {
    if (action === "toggle-mute" && working.current) return;
    const request = ++generation.current;
    if (action !== "toggle-mute") {
      setPendingPin(action === "pin");
      if (openNotice) setChatOpen(true);
    }
    setBusy(true);
    setError("");
    // Persist in click order. An earlier success is the rollback point, never a new placement.
    const save = async () => {
      try {
        const value = await api<Companion>("/love-spot/companion", { action, page: "global" });
        setConfirmed(value);
      } catch (cause) {
        if (request === generation.current) setError(errorText(cause, "The action could not finish."));
      } finally {
        if (request === generation.current) {
          working.current = null;
          setPendingPin(undefined);
          setBusy(false);
        }
      }
    };
    working.current = working.current ? working.current.then(save) : save();
    return working.current;
  }
  return {
    state,
    captureThread: confirmed?.pinned && state?.pinned ? confirmed.threadId : null,
    chatOpen,
    setChatOpen,
    mini,
    voice,
    character,
    mood,
    suppressClick,
    faceRef,
    floatRef,
    busy,
    error,
    setError,
    act,
  };
}

export type CompanionState = ReturnType<typeof useCompanionState>;
