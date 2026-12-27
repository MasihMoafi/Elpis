/** Observe per-chat keys in the desktop workspace and in ordinary browser tabs.
 * The custom event covers edits in the current window, where storage events do not fire. */
export function deviceItemSubscription(prefix: string, changed: string) {
  return function subscribe(refresh: () => void) {
    const update = (key: string | null) => {
      if (!key || key.startsWith(prefix)) refresh();
    };
    const storage = (event: StorageEvent) => update(event.key);
    const off = window.elpisDesktop?.storage?.onChange?.(update);
    window.addEventListener("storage", storage);
    window.addEventListener(changed, refresh);
    return () => {
      off?.();
      window.removeEventListener("storage", storage);
      window.removeEventListener(changed, refresh);
    };
  };
}
