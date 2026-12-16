"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { PendingImages } from "@/lib/api";
import { ATTACHMENT_LIMITS, isImageType } from "@/lib/attachments";

export function pendingImageFiles(pending?: PendingImages) {
  if (!Array.isArray(pending?.files)) return [];
  return pending.files
    .filter((file): file is File => file instanceof File && isImageType(file.type))
    .slice(0, ATTACHMENT_LIMITS.count);
}

/** Draw the local paste while the attachment reader prepares the sendable version.
 * The bitmap belongs to this preview only. No local URL enters the message or history. */
export function PendingImage({ file, label }: { file: File; label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [unavailable, setUnavailable] = useState<File | null>(null);
  useEffect(() => {
    const target = canvas.current;
    if (!target) return;
    let active = true;
    async function draw(surface: HTMLCanvasElement) {
      const bitmap = await createImageBitmap(file);
      try {
        if (!active) return;
        const scale = Math.min(1, 640 / Math.max(bitmap.width, bitmap.height));
        surface.width = Math.max(1, Math.round(bitmap.width * scale));
        surface.height = Math.max(1, Math.round(bitmap.height * scale));
        const context = surface.getContext("2d");
        if (!context) throw Error("Preview unavailable");
        context.drawImage(bitmap, 0, 0, surface.width, surface.height);
      } finally {
        bitmap.close();
      }
    }
    void draw(target).catch(() => { if (active) setUnavailable(file); });
    return () => {
      active = false;
      target.width = target.height = 0;
    };
  }, [file]);
  return (
    <div className="flex flex-col items-start gap-1">
      <span className="break-all text-xs text-muted-foreground">{label}</span>
      {unavailable === file || file.size > ATTACHMENT_LIMITS.fileBytes ? (
        <span className="text-xs text-muted-foreground">Preview unavailable.</span>
      ) : (
        <canvas ref={canvas} role="img" aria-label={label} className="max-h-80 max-w-full object-contain" />
      )}
    </div>
  );
}

export function ImageSendStatus({ pending }: { pending: PendingImages }) {
  if (pending.state !== "failed")
    return (
      <span role="status" className="text-xs text-muted-foreground">
        {pending.state === "preparing" ? "Preparing images…" : "Sending images…"}
      </span>
    );
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span role="alert" className="break-words text-xs text-destructive">
        {pending.unconfirmed
          ? "Delivery unconfirmed. Check the conversation before retrying."
          : "Message not sent."}
        {!pending.unconfirmed && typeof pending.error === "string" && pending.error ? ` ${pending.error}` : ""}
      </span>
      {typeof pending.retry === "function" && (
        <Button type="button" size="sm" variant="outline" onClick={pending.retry}>Retry</Button>
      )}
    </div>
  );
}
