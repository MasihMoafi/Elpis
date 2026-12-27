"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { LoaderCircle, X } from "lucide-react";
import { MicIcon, StopIcon } from "@/components/elpis-icons";
import { Button } from "@/components/ui/button";
import { dictationErrorMessage, type DictationSelection } from "@/lib/dictation";
import { DICTATION_CHANGED } from "@/lib/api";

/** Live voice and compact audio controls can place feedback in a separate host. */
export function AudioStatus({
  host,
  message,
  error = false,
  role = "status",
  onDismiss,
}: {
  host: HTMLElement | null | undefined;
  message: string;
  error?: boolean;
  role?: "status" | "alert";
  onDismiss?: (() => void) | undefined;
}) {
  const status = (
    <span className={`dictation-status${error ? " dictation-error" : ""}`} role={role}>
      {onDismiss ? (
        <span className="inline-flex max-w-full items-center gap-1">
          <span>{message}</span>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label="Dismiss dictation error"
            title="Dismiss dictation error"
            onClick={onDismiss}
          >
            <X />
          </Button>
        </span>
      ) : message}
    </span>
  );
  return host === undefined ? status : host && createPortal(status, host);
}

type Route = { available: boolean; backend?: string; label?: string; reason?: string };
/** `provider` is the chat's provider (see chatProvider): the bridge picks the transcriber that provider uses, or the Settings → Voice fallback. */
type Props = {
  disabled: boolean;
  provider: string;
  selection: () => DictationSelection;
  onTranscript: (selection: DictationSelection, text: string) => void;
  onBusy: (busy: boolean) => void;
  statusHost?: HTMLElement | null;
  statusOnButton?: boolean;
  showLabel?: boolean;
  purpose?: string;
};

export function Dictation({
  disabled,
  provider,
  selection,
  onTranscript,
  onBusy,
  statusHost,
  statusOnButton = false,
  showLabel = false,
  purpose = "Inserts text without sending.",
}: Props) {
  const [route, setRoute] = useState<Route | null>(null);
  const [phase, setPhase] = useState<"idle" | "preparing" | "recording" | "transcribing">("idle");
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState("");
  const generation = useRef(0);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const request = useRef<AbortController | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const callbacks = useRef({ selection, onTranscript });
  callbacks.current = { selection, onTranscript };

  const release = () => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
    stream.current?.getTracks().forEach(track => track.stop());
    stream.current = null;
  };
  const disposeRecording = () => {
    generation.current++;
    request.current?.abort();
    request.current = null;
    const recording = recorder.current;
    recorder.current = null;
    release();
    if (recording?.state === "recording") recording.stop();
  };
  const cancel = () => {
    disposeRecording();
    setPhase("idle");
  };
  // Voice and provider settings can both change the route while this composer stays mounted.
  const providerQuery = `?provider=${encodeURIComponent(provider)}`;
  useEffect(() => {
    let pending: AbortController | undefined;
    function refresh() {
      pending?.abort();
      const controller = new AbortController();
      pending = controller;
      window.removeEventListener("focus", refresh);
      setRoute(null);
      setError("");
      void fetch(`/api/tools/transcription${providerQuery}`, { signal: controller.signal })
        .then(async response => {
          if (!response.ok) throw new Error();
          const next = (await response.json()) as Route | null;
          if (typeof next?.available !== "boolean" ||
            (next.reason != null && typeof next.reason !== "string") ||
            (next.label != null && typeof next.label !== "string") ||
            (next.backend != null && typeof next.backend !== "string")) throw new Error("Unreadable dictation settings");
          return next;
        })
        .catch(() => ({ available: false, reason: "Dictation is unavailable. Check Settings → Voice." }))
        .then(next => {
          if (controller.signal.aborted) return;
          setRoute(next);
          if (!next.available) window.addEventListener("focus", refresh);
        });
    }
    refresh();
    window.addEventListener(DICTATION_CHANGED, refresh);
    return () => {
      pending?.abort();
      window.removeEventListener(DICTATION_CHANGED, refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [providerQuery]);
  useEffect(() => disposeRecording, []);
  useEffect(() => {
    if (!error || statusOnButton) return;
    const timeout = window.setTimeout(() => setError(""), 5000);
    return () => window.clearTimeout(timeout);
  }, [error, statusOnButton]);
  useEffect(() => {
    onBusy(phase !== "idle");
    return () => onBusy(false);
  }, [phase, onBusy]);
  useEffect(() => {
    if (disabled) cancel();
  }, [disabled]);

  async function start() {
    if (disabled || !route?.available || phase !== "idle") return;
    const token = ++generation.current;
    const insertion = callbacks.current.selection();
    setError("");
    setSeconds(0);
    setPhase("preparing");
    onBusy(true);
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined")
        throw new Error("This window does not support microphone recording.");
      const source = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      if (token !== generation.current) {
        source.getTracks().forEach(track => track.stop());
        return;
      }
      stream.current = source;
      const mimeType = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"].find(type =>
        MediaRecorder.isTypeSupported(type),
      );
      if (!mimeType) throw new Error("No supported recording format is available.");
      const recording = new MediaRecorder(source, { mimeType, audioBitsPerSecond: 64000 });
      recorder.current = recording;
      const chunks: Blob[] = [];
      let size = 0;
      recording.ondataavailable = event => {
        if (recorder.current !== recording || !event.data.size) return;
        size += event.data.size;
        if (size > 8 * 1024 * 1024) {
          cancel();
          setError("The recording is too large. Try a shorter recording.");
        } else chunks.push(event.data);
      };
      recording.onerror = () => {
        if (recorder.current !== recording) return;
        cancel();
        setError("The microphone stopped. Your draft is unchanged.");
      };
      recording.onstop = async () => {
        if (token !== generation.current || recorder.current !== recording) return;
        recorder.current = null;
        release();
        setPhase("transcribing");
        const controller = new AbortController();
        request.current = controller;
        // Allow the bridge's 30-second audio conversion and 180-second local transcription.
        const deadline = setTimeout(() => {
          if (request.current !== controller) return;
          cancel();
          setError("Transcription timed out. Try again.");
        }, 240_000);
        controller.signal.addEventListener("abort", () => clearTimeout(deadline), { once: true });
        try {
          const audio = new Blob(chunks, { type: mimeType });
          if (!audio.size) throw new Error("The recording is empty. Try again.");
          const response = await fetch(`/api/tools/transcription${providerQuery}`, {
            method: "POST",
            body: audio,
            headers: { "Content-Type": mimeType, "X-Elpis-Transcription-Backend": route?.backend || "" },
            signal: controller.signal,
          });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || "Transcription failed.");
          if (token !== generation.current) return;
          if (typeof result.text !== "string" || !result.text.trim())
            throw new Error("No speech was recognized. Your draft is unchanged.");
          callbacks.current.onTranscript(insertion, result.text);
        } catch (cause) {
          if (token === generation.current) setError(dictationErrorMessage(cause));
        } finally {
          clearTimeout(deadline);
          if (token === generation.current) {
            request.current = null;
            setPhase("idle");
          }
        }
      };
      recording.start(250);
      if (recorder.current !== recording) return;
      setPhase("recording");
      const started = Date.now();
      timer.current = setInterval(() => {
        const elapsed = Math.floor((Date.now() - started) / 1000);
        setSeconds(elapsed);
        if (elapsed >= 119 && recording.state === "recording") recording.stop();
      }, 250);
    } catch (cause) {
      if (token !== generation.current) return;
      cancel();
      setError(
        cause instanceof DOMException && cause.name === "NotAllowedError"
          ? "Allow microphone access in system settings."
          : "Couldn’t start the microphone. Try again.",
      );
    }
  }

  const active = phase !== "idle";
  const processing = phase === "transcribing" || phase === "preparing";
  // Keep the unavailable control focusable so the reason is accessible without a pointer.
  const unavailable = !active && !route?.available,
    reason = route?.reason || "Checking dictation…";
  const label =
    phase === "recording"
      ? `Recording ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
      : phase === "transcribing"
        ? "Transcribing"
        : "Opening microphone";
  const failure = statusOnButton && error && !unavailable ? error : "";
  const hint = processing ? (statusOnButton ? `${label}. Click to cancel.` : "Cancel dictation")
    : active ? (statusOnButton ? `${label}. Click to transcribe. Escape cancels.` : label)
    : unavailable ? reason
    : disabled && statusOnButton ? "Dictation is temporarily unavailable."
    : failure || (route?.label ? `Dictate with ${route.label}. ${purpose}` : `Dictate message. ${purpose}`);
  return (
    <div className="dictation-control">
      <div className="dictation-buttons">
        <Button
          type="button"
          size="icon"
          variant={phase === "recording" ? "secondary" : failure ? "destructive" : "ghost"}
          disabled={!active && disabled}
          className={statusOnButton ? "disabled:pointer-events-auto" : undefined}
          data-composer-control="dictation"
          aria-disabled={unavailable || undefined}
          aria-label={processing ? label : phase === "recording" ? "Stop recording and transcribe" : "Dictate message"}
          aria-description={processing ? "Cancel dictation" : statusOnButton ? hint : undefined}
          aria-keyshortcuts={statusOnButton && active ? "Escape" : undefined}
          title={hint}
          onKeyDown={event => {
            if (!statusOnButton || event.key !== "Escape" || event.nativeEvent.isComposing || (!active && !failure)) return;
            event.preventDefault();
            event.stopPropagation();
            if (active) cancel();
            else setError("");
          }}
          onClick={() => {
            if (processing) cancel();
            else if (phase === "recording") recorder.current?.stop();
            else if (!unavailable) void start();
            else if (!statusOnButton) setError(reason);
          }}
        >
          {phase === "recording" ? (
            <StopIcon size={16} className="text-[var(--dictation-stop)]" />
          ) : active ? (
            <LoaderCircle size={16} className="motion-safe:animate-spin" />
          ) : (
            <MicIcon size={16} />
          )}
          {showLabel && (statusOnButton || !processing) && (
            <span data-control-label="">{!statusOnButton && phase === "recording" ? "Stop" : "Dictate"}</span>
          )}
        </Button>
        {!statusOnButton && phase === "recording" && (
          <Button type="button" size="icon" variant="ghost" aria-label="Cancel dictation" title="Cancel dictation" onClick={cancel}>
            <X size={15} />
          </Button>
        )}
      </div>
      {statusOnButton ? (
        <span className="sr-only" role="status">{failure || (processing ? label : active ? "Recording" : "")}</span>
      ) : (
        <AudioStatus
          host={statusHost}
          message={error || (phase === "recording" ? label : "")}
          onDismiss={error ? () => setError("") : undefined}
        />
      )}
    </div>
  );
}
