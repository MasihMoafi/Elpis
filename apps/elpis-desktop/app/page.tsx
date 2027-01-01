"use client";

import { useWorkspaceController } from "@/components/use-workspace-controller";
import { WorkspaceShell } from "@/components/workspace-shell";
import { EmojiProvider } from "@/components/custom-emoji";
import { FollowUpContext } from "@/lib/pinned-follow-ups";

export default function Home() {
  const workspace = useWorkspaceController();
  return (
    <FollowUpContext.Provider value={{ session: workspace.session, active: workspace.runtime.activeTurns, compact: workspace.requestCompaction }}>
      <EmojiProvider><WorkspaceShell workspace={workspace} /></EmojiProvider>
    </FollowUpContext.Provider>
  );
}
