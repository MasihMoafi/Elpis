import type { DesktopStorage } from "./desktop";

const fingerprint = async (value: string) => {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
};

type Copy = { text: string; base: string };

/** A private desktop draft, independent of chat drafts and of the source file. Only a
 * fingerprint of the original text is needed to detect changes across a restart. */
export async function fileRecovery(path: string, saved: string) {
  const store = typeof window !== "undefined" && window.elpisDesktop?.storage;
  if (!store) return;
  const [id, base] = await Promise.all([fingerprint(path), fingerprint(saved)]);
  return new FileRecovery(store, "elpis-file-draft-v1:" + id, base);
}

class FileRecovery {
  private previous: string | null;
  private base: string;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private lastWrite = 0;
  private pending: (() => void) | undefined;
  readonly copy?: Copy;

  private store: DesktopStorage;
  private key: string;
  private disk: string;

  constructor(store: DesktopStorage, key: string, disk: string) {
    this.store = store;
    this.key = key;
    this.disk = this.base = disk;
    this.previous = store.getItem(key);
    if (this.previous !== null) {
      const data: unknown = JSON.parse(this.previous);
      if (!data || typeof data !== "object" || !("text" in data) || typeof data.text !== "string" ||
          !("base" in data) || typeof data.base !== "string" || !/^[a-f0-9]{64}$/.test(data.base))
        throw Error("Unreadable file recovery copy");
      this.copy = { text: data.text, base: data.base };
      this.base = data.base;
    }
  }

  get conflict() {
    return this.base !== this.disk;
  }

  async saved(text: string) {
    this.base = this.disk = await fingerprint(text);
  }

  private flush = () => {
    clearTimeout(this.timer);
    window.removeEventListener("pagehide", this.flush);
    const write = this.pending;
    this.pending = undefined;
    write?.();
  };

  update(text: string | null, warn: (message: string) => void) {
    if (text === null) this.base = this.disk;
    this.pending = () => {
      try {
        const value = text === null ? null : JSON.stringify({ base: this.base, text });
        if (value === this.previous) return;
        // Never replace or delete an edit another window saved after this file opened.
        if (this.store.getItem(this.key) !== this.previous) {
          if (text !== null) warn("Another window changed the recovery copy. Save or copy your edits before closing.");
          return;
        }
        if (value === null) this.store.removeItem(this.key);
        else this.store.setItem(this.key, value);
        this.previous = value;
        this.lastWrite = Date.now();
      } catch {
        warn("Elpis could not update the recovery copy. Keep this window open or copy your edits.");
      }
    };
    // Persist the first edit immediately and coalesce rapid typing without delaying discard.
    const wait = this.lastWrite + 200 - Date.now();
    if (text === null || wait <= 0) this.flush();
    else {
      clearTimeout(this.timer);
      this.timer = setTimeout(this.flush, wait);
      window.addEventListener("pagehide", this.flush);
    }
  }
}

export type Recovery = Awaited<ReturnType<typeof fileRecovery>>;
