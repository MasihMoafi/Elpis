"use client";

import { createContext, useEffect, useEffectEvent, useState } from "react";
import type { Thread } from "@/lib/api";
import type { WorkspaceActions } from "./use-workspace-actions";

export const ZenSession = createContext(false);

type Focus = { previousTab: string; focusedTab: string };

// The window owns the layout. Quiet alerts in Matilda remain a separate saved preference.
export function useZenSession(workspace: WorkspaceActions) {
  const { tabs, tabsRef, selected, view, openInNewTab, showTab } = workspace;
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
    enter();
  }

  function enter(target?: Thread) {
    const previousTab = tabsRef.current.activeId;
    if (target && (target.id !== selected?.id || view !== "chat")) openInNewTab(target);
    setFocus({ previousTab, focusedTab: tabsRef.current.activeId });
  }
  return { active, toggle, enter };
}
