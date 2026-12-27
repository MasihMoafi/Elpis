import { appStorage } from "./projects";

/** Desktop storage previews a write and notifies again on rollback. Apply explicit choices
 * (never toggles) over that snapshot, including choices still waiting their turn to save. */
export function pendingEdits<T>(key: string, read: () => T) {
  type Edit = { id: string; apply: (current: T) => T; fail: (cause: unknown) => void };
  const pending: Edit[] = [];
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach(listener => listener());
  const visible = () => pending.reduce((value, edit) => edit.apply(value), read());

  async function save() {
    while (pending[0]) {
      const edit = pending[0];
      try {
        const current = read(), next = edit.apply(current);
        if (next !== current) {
          const value = JSON.stringify(next), storage = window.elpisDesktop?.storage;
          if (storage?.saveItem) await storage.saveItem(key, value);
          else appStorage().setItem(key, value);
        }
      } catch (cause) {
        if (!pending.slice(1).some(later => later.id === edit.id)) edit.fail(cause);
      } finally {
        pending.shift();
        notify();
      }
    }
  }

  function submit(edit: Edit) {
    pending.push(edit);
    notify();
    if (pending.length === 1) void save();
  }

  function subscribe(refresh: () => void) {
    listeners.add(refresh);
    const changed = (event: StorageEvent) => {
      if (event.key === key || event.key === null) refresh();
    };
    window.addEventListener?.("storage", changed);
    const stop = window.elpisDesktop?.storage?.onChange?.(name => {
      if (name === key) refresh();
    });
    refresh();
    return () => {
      listeners.delete(refresh);
      window.removeEventListener?.("storage", changed);
      stop?.();
    };
  }
  return { visible, submit, subscribe };
}
