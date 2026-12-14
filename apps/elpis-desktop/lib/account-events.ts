/** Rate-limit changes affect usage, while sign-in and provider changes affect model choices. */
export const changesModelCatalog = (method: string): boolean => method !== "account/rateLimits/updated";

/** Usage ticks can arrive on every tool call. Read once now, then once for the
 * latest change in a burst. Account switches always supersede pending usage. */
export function accountUpdates(refresh: () => void, refreshModels: () => void) {
  let nextRead = 0;
  let pending: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    clearTimeout(pending);
    pending = undefined;
  };
  const read = () => {
    cancel();
    nextRead = Date.now() + 15_000;
    refresh();
  };
  return {
    cancel,
    changed(method: string) {
      if (changesModelCatalog(method)) {
        read();
        refreshModels();
      } else {
        const delay = nextRead - Date.now();
        if (delay <= 0) read();
        else pending ??= setTimeout(read, delay);
      }
    },
  };
}
