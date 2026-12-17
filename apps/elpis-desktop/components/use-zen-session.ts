"use client";

import { createContext, useEffect, useEffectEvent, useState } from "react";
import { isAgent, isAgentRun, type Thread } from "@/lib/api";
import type { WorkspaceActions } from "./use-workspace-actions";

export const ZenSession = createContext(false);

type Focus = { previousTab: string; focusedTab: string };

// The window owns the layout. Quiet alerts in Matilda remain a separate saved preference.
export function useZenSession(workspace: WorkspaceActions, listed: Thread[], workflows: ReadonlyMap<string, unknown>) {
  const { pins, tabs, tabsRef, selected, view, openInNewTab, showTab } = workspace;
  const [focus, setFocus] = useState<Focus | null>(null);
  const active = view === "chat" && focus?.focusedTab === tabs.activeId;
  useEffect(() => {
    if (focus && !active) setFocus(null);
  }, [active, focus]);

  const exitFromWindow = useEffectEvent(() => {
    if (active) toggle();
  });
  useEffect(() => window.elpisDesktop?.onZenExit?.(() => exitFromWindow()), []);

  function toggle() {
    if (focus) {
      setFocus(null);
      const previous = tabs.tabs.find(tab => tab.id === focus.previousTab);
      if (previous && previous.id !== tabs.activeId) showTab(previous);
      return;
    }
    const named = (name: string) => {
      const chats = listed.filter(thread => thread.name?.trim().toLowerCase() === name &&
        !workflows.has(thread.id) && !isAgent(thread) && !isAgentRun(thread));
      return chats.find(thread => thread.id === selected?.id)
        ?? chats.find(thread => pins.includes(thread.id)) ?? chats[0];
    };
    const target = named("math") ?? named("zen");
    if (target && target.id !== selected?.id) openInNewTab(target);
    setFocus({ previousTab: tabs.activeId, focusedTab: tabsRef.current.activeId });
  }
  return { active, toggle };
}
