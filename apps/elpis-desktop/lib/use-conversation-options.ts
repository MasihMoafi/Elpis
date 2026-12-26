import { useEffect, useState } from "react";
import type { ChatTabs } from "@/lib/chat-tabs";
import type { PermissionMode } from "@/components/composer-controls";
import { useProviderCatalogs } from "@/lib/model-catalog";
import type { NextTurn } from "@/lib/workspace-types";

type DraftModel = { choiceId: string; model: string; effort: string };
const defaults: DraftModel = { choiceId: "", model: "", effort: "" };

/** A draft owns its choices until its first message starts a chat. */
export function useConversationOptions({ activeId, tabs }: ChatTabs) {
  const catalogState = useProviderCatalogs();
  const [drafts, setDrafts] = useState<Record<string, DraftModel>>({});
  const draft = drafts[activeId] ?? defaults;
  useEffect(() => {
    setDrafts(previous => {
      const open = new Set(tabs.filter(tab => !tab.threadId).map(tab => tab.id));
      const kept = Object.entries(previous).filter(([id]) => open.has(id));
      return kept.length === Object.keys(previous).length ? previous : Object.fromEntries(kept);
    });
  }, [tabs]);
  const setChoice = ({ choiceId, model }: Pick<DraftModel, "choiceId" | "model">, defaultEffort: string) =>
    setDrafts(previous => ({
      ...previous,
      [activeId]: { choiceId, model, effort: previous[activeId]?.effort ?? defaultEffort },
    }));
  const setEffort = (effort: string) =>
    setDrafts(previous => ({ ...previous, [activeId]: { ...(previous[activeId] ?? defaults), effort } }));
  const [nextTurn, setNextTurn] = useState<Record<string, NextTurn>>({});
  const [threadModes, setThreadModes] = useState<Record<string, PermissionMode>>({});
  const [pendingPermissions, setPendingPermissions] = useState<Record<string, PermissionMode>>({});
  const [threadPlans, setThreadPlans] = useState<Record<string, boolean>>({});
  const [newPlan, setNewPlan] = useState(false);
  const [planAnswered, setPlanAnswered] = useState<Record<string, string>>({});
  const [newMode, setNewMode] = useState<PermissionMode | null>(null);
  return {
    catalogState,
    ...draft,
    setChoice,
    setEffort,
    nextTurn,
    setNextTurn,
    threadModes,
    setThreadModes,
    pendingPermissions,
    setPendingPermissions,
    threadPlans,
    setThreadPlans,
    newPlan,
    setNewPlan,
    planAnswered,
    setPlanAnswered,
    newMode,
    setNewMode,
  };
}
