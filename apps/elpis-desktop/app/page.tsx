"use client";

import { useWorkspaceController } from "@/components/use-workspace-controller";
import { WorkspaceShell } from "@/components/workspace-shell";
import { EmojiProvider } from "@/components/custom-emoji";

export default function Home() {
  return <EmojiProvider><WorkspaceShell workspace={useWorkspaceController()} /></EmojiProvider>;
}
