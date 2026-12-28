"use client";

import { useContext } from "react";
import { ZenSession } from "@/components/use-zen-session";
import { composerDisplay } from "@/lib/composer-display";
import { usePreferences } from "@/lib/preferences";

export function useComposerDisplay() {
  return composerDisplay(usePreferences(), useContext(ZenSession));
}
