"use strict";

function createMainQuitImpl({
  app,
  loveSpotApp,
  workflowsApp,
  executableLauncher,
  prepareRestart,
  mayClose,
  state,
}: {
  app: import("electron").App;
  loveSpotApp: boolean;
  workflowsApp: boolean;
  executableLauncher: (file: string) => string;
  prepareRestart?: () => Promise<void>;
  mayClose: (host?: import("electron").BrowserWindow) => boolean;
  state: import("./main-backend.cts").MainState;
}) {
  let quitAttempt: Promise<boolean> | null | undefined;
  let pendingRestartTarget: string | null | undefined;

  async function quitApp(restartTarget?: string) {
    if (restartTarget) pendingRestartTarget = restartTarget;
    if (quitAttempt) return quitAttempt;
    quitAttempt = (async () => {
      const sessionWindows = state.getSessionWindows();
      const server = state.getServer();
      const checkRestart = async () => {
        const reason = pendingRestartTarget && await server?.restartBlocker?.();
        if (reason) throw Error(reason);
      };
      const quickEntry = state.getQuickEntry();
      const hosts = [...(sessionWindows?.windows ?? [])].filter(host => !host.isDestroyed());
      if (!hosts.every(host => mayClose(host))) return false;
      try {
        await checkRestart();
        // Freeze input until every final draft is acknowledged. Failed saves restore editing below.
        await Promise.all(
          hosts.map(host => host.webContents.executeJavaScript?.("document.documentElement.inert = true; true")),
        );
        const dirtyFiles = await Promise.all(
          hosts.map(host =>
            host.webContents.executeJavaScript?.(
              '("__elpisHasUnsavedFiles" in window) ? window.__elpisHasUnsavedFiles : false',
            ),
          ),
        );
        if (dirtyFiles.some(dirty => dirty !== false))
          throw Error("Save or revert file edits in every window before quitting or restarting.");
        const settingsSaved = await Promise.all(
          hosts.map(host => host.webContents.executeJavaScript?.("window.__elpisFlushSettings?.() ?? true")),
        );
        if (settingsSaved.some(saved => saved !== true))
          throw Error(
            "Personalization drafts could not be saved. Keep this window open and copy your edits before quitting.",
          );
        const workflowsSaved = await Promise.all(
          hosts.map(host =>
            host.webContents.executeJavaScript?.(
              '("__elpisFlushWorkflow" in window) ? window.__elpisFlushWorkflow() : true',
            ),
          ),
        );
        if (workflowsSaved.some(saved => saved !== true))
          throw Error("Workflow could not be saved. Keep this window open and retry.");
        await quickEntry?.flush?.();
        if ((await sessionWindows?.flushText()) === false)
          throw Error("Text could not be saved. Keep this window open and press Ctrl+S before retrying.");
        await Promise.all(
          hosts.map(host => host.webContents.executeJavaScript?.("window.elpisDesktop?.storage?.flush?.() ?? true")),
        );
        await sessionWindows?.flushBrowsers();
        await state.getStore()?.flush();
        await checkRestart();
        if (pendingRestartTarget && prepareRestart) {
          await prepareRestart();
          await checkRestart();
        }
        if (pendingRestartTarget) executableLauncher(pendingRestartTarget);
        state.setClosing(true);
        state.getSleepBlocker()?.dispose();
        state.setSleepBlocker(undefined);
        // The server purges queued deletions, which revoke individual session tools.
        // Finish that work before retiring the desktop connection record.
        // The server can already be closed when its last cleanup reports a failure.
        // Never re-enable editing against that closed connection. All saves succeeded above.
        for (const service of [server, state.getBrowserAgentSocket()]) {
          try {
            await service?.close();
          } catch (error) {
            console.warn("Elpis shutdown cleanup failed", error);
          }
        }
        quickEntry?.dispose?.();
        state.getScreenshotPopup()?.dispose?.();
        state.getTray()?.destroy();
        // All editable text is saved. A page's beforeunload must not veto explicit Quit afterward.
        for (const host of hosts)
          if (!host.isDestroyed()) host.webContents.on("will-prevent-unload", event => event.preventDefault());
        if (pendingRestartTarget)
          app.relaunch({
            execPath: pendingRestartTarget,
            args: loveSpotApp ? ["--love-spot-app"] : workflowsApp ? ["--workflows-app"] : [],
          });
        app.quit();
        return true;
      } catch (error) {
        state.setClosing(false);
        sessionWindows?.cancelQuit?.();
        await Promise.allSettled([
          Promise.resolve().then(() => quickEntry?.cancelQuit?.()),
          ...hosts
            .filter(host => !host.isDestroyed())
            .map(host => host.webContents.executeJavaScript?.("document.documentElement.inert = false; true")),
        ]);
        throw error;
      }
    })();
    try {
      return await quitAttempt;
    } finally {
      quitAttempt = null;
      if (!state.isClosing()) pendingRestartTarget = null;
    }
  }

  return { quitApp, isQuitting: () => Boolean(quitAttempt) };
}

export declare const createMainQuit: typeof createMainQuitImpl;
module.exports = { createMainQuit: createMainQuitImpl };
