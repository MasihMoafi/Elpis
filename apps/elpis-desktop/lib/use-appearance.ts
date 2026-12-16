import { useEffect, useState } from "react";
import type { ThemeChoice } from "@/components/appearance-settings";
import { PREFERENCES_KEY } from "@/lib/preferences";
import { appStorage } from "@/lib/projects";

/** The sidebar's width in pixels, set by dragging its edge (components/resize-edge.tsx). */
export const SIDEBAR = { initial: 256, min: 200, max: 480 };

function readTheme(): ThemeChoice {
  try {
    const saved = appStorage().getItem("elpis-theme");
    if (saved === "dark" || saved === "light") return saved;
  } catch {
    // A standalone document may have no storage access.
  }
  return "system";
}

function applyTheme(dark: boolean, source: ThemeChoice) {
  document.documentElement.classList.toggle("dark", dark);
  window.elpisDesktop?.setTheme?.(dark, { source, background: getComputedStyle(document.body).backgroundColor });
}

/** Standalone windows follow the saved choice without mounting the workspace. */
export function followWindowTheme(onChange?: (dark: boolean) => void) {
  const media = matchMedia("(prefers-color-scheme: dark)");
  const refresh = () => {
    const source = readTheme();
    const dark = source === "dark" || (source === "system" && media.matches);
    applyTheme(dark, source);
    onChange?.(dark);
  };
  refresh();
  media.addEventListener("change", refresh);
  window.addEventListener("storage", refresh);
  const stop = window.elpisDesktop?.storage?.onChange?.(key => {
    if (key === "elpis-theme" || key === PREFERENCES_KEY) refresh();
  });
  return () => {
    media.removeEventListener("change", refresh);
    window.removeEventListener("storage", refresh);
    stop?.();
  };
}

/** Theme and sidebar width, kept on this device. Theme: System follows the operating system. The desktop gets the theme as dark or not,
 * the choice (System keeps the operating system in charge of pages in the browser) and the page's own --background, resolved: main
 * paints the browser's blank pages with it. */
export function useAppearance(onError: (message: string) => void) {
  const [theme, setThemeChoice] = useState<ThemeChoice>("system");
  const [systemDark, setSystemDark] = useState(false);
  const dark = theme === "dark" || (theme === "system" && systemDark);
  const [sidebarWidth, setSidebarWidth] = useState(SIDEBAR.initial);
  useEffect(() => {
    const saved = Number(appStorage().getItem("elpis-sidebar-width"));
    if (saved >= SIDEBAR.min && saved <= SIDEBAR.max) setSidebarWidth(saved);
  }, []);
  useEffect(() => {
    setThemeChoice(readTheme());
    const media = matchMedia("(prefers-color-scheme: dark)");
    setSystemDark(media.matches);
    const follow = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    media.addEventListener("change", follow);
    return () => media.removeEventListener("change", follow);
  }, []);
  useEffect(() => {
    applyTheme(dark, theme);
  }, [dark, theme]);
  const resizeSidebar = (width: number) => {
    setSidebarWidth(width);
    try {
      appStorage().setItem("elpis-sidebar-width", String(width));
    } catch {
      /* the width still applies to this window */
    }
  };
  const setTheme = (next: ThemeChoice) => {
    setThemeChoice(next);
    try {
      appStorage().setItem("elpis-theme", next);
    } catch {
      onError("Could not save appearance on this device.");
    }
  };
  return { theme, dark, setTheme, sidebarWidth, resizeSidebar };
}
