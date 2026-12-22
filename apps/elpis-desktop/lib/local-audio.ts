import { useSyncExternalStore } from "react";

export type LocalAudioStatus = "loading" | "playing" | "paused" | "stopped" | "ended" | "error";

export type LocalAudioTrack = {
  path: string;
  name: string;
  src: string;
  status: LocalAudioStatus;
  currentTime: number;
  duration: number;
  error: string;
  requestId: number;
};

let current: LocalAudioTrack | null = null;
let sequence = 0;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function subscribeLocalAudio(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getLocalAudio() {
  return current;
}

export function useLocalAudio() {
  return useSyncExternalStore(subscribeLocalAudio, getLocalAudio, () => null);
}

export function updateLocalAudio(requestId: number, patch: Partial<Omit<LocalAudioTrack, "requestId">>) {
  if (!current || current.requestId !== requestId) return;
  current = { ...current, ...patch };
  emit();
}

export function closeLocalAudio() {
  sequence++;
  if (!current) return;
  current = null;
  emit();
}

export async function playLocalAudio(
  absPath: string,
  { onError }: { onError?: ((message: string) => void) | undefined } = {},
): Promise<boolean> {
  const requestId = ++sequence;
  const src = `/api/audio/file?path=${encodeURIComponent(absPath)}`;
  const name = absPath.split(/[/\\]/).pop() || absPath;
  try {
    const response = await fetch(src, { method: "HEAD", cache: "no-store" });
    if (requestId !== sequence) return false;
    if (!response.ok) {
      let detail = response.status === 404 ? "This audio file is unavailable." : "Elpis could not play this audio file.";
      try {
        const check = await fetch(src, { cache: "no-store", headers: { Range: "bytes=0-0" } });
        const payload = (await check.json().catch(() => null)) as { error?: string | { message?: string } } | null;
        const msg = typeof payload?.error === "string" ? payload.error : payload?.error?.message;
        if (msg) detail = msg;
      } catch {}
      onError?.(detail);
      return false;
    }
  } catch {
    if (requestId !== sequence) return false;
    onError?.("Could not reach Elpis to play this audio file.");
    return false;
  }
  current = {
    path: absPath,
    name,
    src,
    status: "loading",
    currentTime: 0,
    duration: 0,
    error: "",
    requestId,
  };
  emit();
  return true;
}
