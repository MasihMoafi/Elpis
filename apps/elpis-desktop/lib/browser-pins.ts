"use client";

import { useEffect, useRef, useState } from "react";
import { pendingEdits } from "./pending-edits";
import { appStorage } from "@/lib/projects";
import { errorText } from "./error-text.mts";

export type BrowserPin = { url: string; title: string };
const KEY = "elpis-browser-pins-v1";
function readPins(): BrowserPin[] {
  const value: unknown = JSON.parse(appStorage().getItem(KEY) || "[]");
  if (
    !Array.isArray(value) ||
    value.some(
      pin =>
        !pin ||
        typeof pin.url !== "string" ||
        !/^https?:\/\//.test(pin.url) ||
        typeof pin.title !== "string" ||
        pin.title.length > 200,
    )
  )
    throw Error("Saved browser pages could not be read. They have been preserved.");
  return value;
}

const edits = pendingEdits(KEY, readPins);

/** Sidebar pins are addresses, not live pages: reopening one uses the currently shown chat's browser. */
export function useBrowserPins(onError: (message: string) => void) {
  const [pins, setPins] = useState<BrowserPin[]>([]),
    report = useRef(onError);
  report.current = onError;
  useEffect(() => {
    const refresh = () => {
      try {
        setPins(edits.visible());
      } catch (error) {
        report.current(errorText(error));
      }
    };
    return edits.subscribe(refresh);
  }, []);
  function toggle(pin: BrowserPin) {
    try {
      if (!/^https?:\/\//.test(pin.url)) throw Error("Only web pages can be pinned.");
      const { url } = pin;
      const pinned = !edits.visible().some(item => item.url === url);
      edits.submit({
        id: url,
        apply: current => {
          if (current.some(item => item.url === url) === pinned) return current;
          return pinned ? [...current, { url, title: pin.title.slice(0, 200) }] : current.filter(item => item.url !== url);
        },
        fail: error => report.current(errorText(error)),
      });
    } catch (error) {
      report.current(errorText(error));
    }
  }
  return { pins, toggle };
}
