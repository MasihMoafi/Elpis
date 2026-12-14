"use client";

import { useEffect, useRef, useState } from "react";
import "./startup-splash.css";
import { appStorage } from "@/lib/projects";

const FADE_MS = 240;
const INTRO_MS = 700;

/** The third motion study's E gyroscope, with its surrounding rings removed. */
export function StartupSplash({ onLeaving }: { onLeaving?: () => void }) {
  const [leaving, setLeaving] = useState(false),
    [gone, setGone] = useState(false),
    [theme, setTheme] = useState("");
  const onLeavingRef = useRef(onLeaving);
  useEffect(() => {
    onLeavingRef.current = onLeaving;
  }, [onLeaving]);
  useEffect(() => {
    if (gone) return;
    // The saved theme wins over the system's (lib/use-appearance.ts); System keeps the media query in charge.
    try {
      const saved = appStorage().getItem("elpis-theme");
      if (saved === "light" || saved === "dark") setTheme(saved);
    } catch {
      /* System */
    }
    // The introduction is visual only. Bridge health, lists and restored history load in the app.
    let left = false;
    const leave = () => {
      if (left) return;
      left = true;
      onLeavingRef.current?.();
      setLeaving(true);
    };
    // Keep the normal introduction for idle launches. Never mask the first keystroke,
    // and don't let a click on the logo activate an unseen control underneath it.
    const dismiss = () => {
      if (left) return;
      leave();
      setGone(true);
    };
    window.addEventListener("keydown", dismiss, true);
    window.addEventListener("pointerdown", dismiss, true);
    const intro = setTimeout(leave, INTRO_MS);
    const timer = setTimeout(() => setGone(true), INTRO_MS + FADE_MS);
    return () => {
      window.removeEventListener("keydown", dismiss, true);
      window.removeEventListener("pointerdown", dismiss, true);
      clearTimeout(intro);
      clearTimeout(timer);
    };
  }, [gone]);
  if (gone) return null;
  return (
    <div
      className={`startup-splash${theme ? ` splash-${theme}` : ""}${leaving ? " leaving" : ""}`}
      style={{ transitionDuration: `${FADE_MS}ms` }}
      role="status"
      aria-label="Elpis is starting"
    >
      <div className="splash-stage" aria-hidden="true">
        <div className="splash-gyro">
          <img
            className="splash-logo"
            src="/branding/elpis-symbol-amber.svg"
            alt=""
            width={160}
            height={160}
            draggable={false}
          />
        </div>
        <p className="splash-name">Elpis</p>
      </div>
    </div>
  );
}
