"use strict";
// The screenshot thumbnail's page (screenshot-popup.html) may only open the screenshot, close itself, and hear what to show.
const { contextBridge, ipcRenderer }: typeof import("electron") = require("electron");
type ScreenshotPayload = {
  type?: import("./preferences.cts").WindowType;
  image?: string;
  name?: string;
  dark?: boolean;
  count?: number;
  colors?: Record<string, string>;
};
contextBridge.exposeInMainWorld("elpisScreenshot", {
  choose: () => ipcRenderer.send("elpis:screenshot-popup:choose"),
  dismiss: () => ipcRenderer.send("elpis:screenshot-popup:dismiss"),
  onShow: (callback: (shot: { image: string; name: string; dark: boolean; count: number; colors: Record<string, string> | undefined }) => void) => {
    ipcRenderer.on(
      "elpis:screenshot-popup:show",
      (_event, shot: ScreenshotPayload | undefined) => {
        if (shot?.type) {
          document.documentElement.style.setProperty("--ui-font", shot.type.uiFont);
          document.documentElement.style.setProperty("--text-sm", shot.type.uiSize);
        }
        callback({
          image: String(shot?.image ?? ""),
          name: String(shot?.name ?? ""),
          dark: shot?.dark === true,
          count: Number.isInteger(shot?.count) && (shot?.count ?? 0) > 0 ? (shot?.count ?? 1) : 1,
          colors: shot?.colors,
        });
      },
    );
  },
});
