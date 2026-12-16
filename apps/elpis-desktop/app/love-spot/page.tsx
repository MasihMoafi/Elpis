"use client";

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { ViewBoundary } from "@/components/view-boundary";
import { followWindowTheme } from "@/lib/use-appearance";
import { usePreferences } from "@/lib/preferences";
import { speaksAsMatilda } from "@/lib/use-love-chat-characters";
import { AppUpdate } from "@/components/app-update";
import { WindowControls } from "@/components/window-controls";
import { MatildaCompanion } from "@/components/matilda-companion";
import { ReadAloud } from "@/components/read-aloud";
import { useChatAttention } from "@/lib/use-sidebar-state";
import { useLoveActivity } from "@/lib/use-love-activity";

const LoveSpot = dynamic(() => import("@/components/love-spot"), {
  ssr: false,
  loading: () => <p role="status">Opening Love Spot…</p>,
});

/** The dock uses the same editor and bridge as Elpis, without the chat workspace. */
export default function LoveSpotWindow() {
  const preferences = usePreferences();
  const [dark, setDark] = useState(false);
  const [desktop, setDesktop] = useState(false);
  const { attention, autoRead } = useChatAttention({}, console.error);
  const { noticeCount } = useLoveActivity(true, desktop, attention.pending, autoRead);
  useEffect(() => {
    setDesktop(!!window.elpisDesktop);
    return followWindowTheme(setDark);
  }, []);
  return (
    <ReadAloud threadId="love-spot" matilda={speaksAsMatilda(preferences)} enabled>
      <main className={`flex h-dvh min-w-0 flex-col bg-background text-foreground${dark ? " dark" : ""}`}>
        <title>Love Spot · Elpis</title>
        <div className="title-bar shrink-0">
          <div className="title-bar-actions">
            <MatildaCompanion noticeCount={noticeCount} />
            {desktop && <AppUpdate inTitleBar />}
            {desktop && <WindowControls />}
          </div>
        </div>
        <ViewBoundary label="Love Spot">
          <LoveSpot dark={dark} />
        </ViewBoundary>
      </main>
    </ReadAloud>
  );
}
