import { useEffect, useState } from "react";
import { ReplyableImage } from "@/components/image-reply";
import type { Entry } from "@/lib/api";

export function pictureUrl(thread: string | undefined, entry: Entry) {
  const { turnId, item } = entry;
  if (!thread || item.type !== "imageGeneration" ||
      ![thread, turnId, item.id].every(id => typeof id === "string" && /^[\w-]+$/.test(id))) return null;
  return `/api/love-spot/talk/pictures/${thread}/${turnId}/${item.id}`;
}

// A completion event can arrive just before the recording is readable.
export function GeneratedPicture({ src, onLoad }: { src: string | null; onLoad: () => void }) {
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!failed || attempt >= 3) return;
    const timer = setTimeout(() => {
      setAttempt(n => n + 1);
      setFailed(false);
    }, 250 * 2 ** attempt);
    return () => clearTimeout(timer);
  }, [failed, attempt]);
  if (!src) return null;
  if (failed) return attempt >= 3 ? <span>Image unavailable</span> : null;
  return (
    <ReplyableImage src={src} name="Generated image" compact>
      <img src={src} alt="Generated image" className="max-h-48 max-w-full object-contain"
        onLoad={onLoad} onError={() => setFailed(true)} />
    </ReplyableImage>
  );
}
