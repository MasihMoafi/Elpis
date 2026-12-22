"use client";

import { useEffect, useRef } from "react";
import { CloseIcon, PauseIcon, PlayIcon, SoundIcon, StopIcon } from "@/components/elpis-icons";
import { Button } from "@/components/ui/button";
import { closeLocalAudio, updateLocalAudio, useLocalAudio, type LocalAudioStatus } from "@/lib/local-audio";
import "@/components/local-audio-bar.css";

function formatTime(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const whole = Math.floor(seconds);
  const mins = Math.floor(whole / 60);
  const secs = whole % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function statusText(status: LocalAudioStatus, error: string) {
  switch (status) {
    case "loading":
      return "Loading";
    case "playing":
      return "Playing";
    case "paused":
      return "Paused";
    case "stopped":
      return "Stopped";
    case "ended":
      return "Finished";
    case "error":
      return error || "Playback failed";
  }
}

export function LocalAudioBar() {
  const track = useLocalAudio();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const stoppedRef = useRef(false);

  useEffect(() => {
    const audio = audioRef.current;
    if (!track || !audio) return;
    stoppedRef.current = false;
    const requestId = track.requestId;
    audio.src = track.src;
    audio.currentTime = 0;
    audio.load();
    void audio.play().catch(cause => {
      if (stoppedRef.current) return;
      const err = cause as { name?: string };
      if (err?.name === "AbortError") return;
      updateLocalAudio(requestId, {
        status: err?.name === "NotAllowedError" ? "paused" : "error",
        error: err?.name === "NotAllowedError" ? "" : "Elpis could not play this audio file.",
      });
    });
    return () => {
      audio.pause();
    };
  }, [track?.requestId, track?.src]);

  if (!track) return null;

  const isPlaying = track.status === "playing";
  const canStop = isPlaying || track.status === "paused" || track.status === "loading" || track.currentTime > 0;

  const play = () => {
    const audio = audioRef.current;
    if (!audio) return;
    stoppedRef.current = false;
    if (track.status === "stopped" || track.status === "ended") audio.currentTime = 0;
    updateLocalAudio(track.requestId, { status: "loading", error: "" });
    void audio.play().catch(() => {
      updateLocalAudio(track.requestId, {
        status: "error",
        error: "Elpis could not play this audio file.",
      });
    });
  };

  const pause = () => {
    const audio = audioRef.current;
    if (!audio) return;
    stoppedRef.current = false;
    audio.pause();
    updateLocalAudio(track.requestId, { status: "paused" });
  };

  const stop = () => {
    const audio = audioRef.current;
    if (!audio) return;
    stoppedRef.current = true;
    audio.pause();
    try {
      audio.currentTime = 0;
    } catch {}
    updateLocalAudio(track.requestId, { status: "stopped", currentTime: 0, error: "" });
  };

  return (
    <div
      className="local-audio-bar"
      role="region"
      aria-label="Audio player"
      data-local-audio-player=""
      data-status={track.status}
    >
      <audio
        ref={audioRef}
        preload="auto"
        onPlaying={() => {
          stoppedRef.current = false;
          updateLocalAudio(track.requestId, { status: "playing", error: "" });
        }}
        onPause={() => {
          if (stoppedRef.current) return;
          const audio = audioRef.current;
          if (audio && audio.ended) return;
          if (track.status !== "error" && track.status !== "stopped" && track.status !== "ended") {
            updateLocalAudio(track.requestId, { status: "paused" });
          }
        }}
        onEnded={() => {
          stoppedRef.current = false;
          updateLocalAudio(track.requestId, { status: "ended" });
        }}
        onLoadedMetadata={event => {
          const duration = event.currentTarget.duration;
          if (Number.isFinite(duration)) updateLocalAudio(track.requestId, { duration });
        }}
        onDurationChange={event => {
          const duration = event.currentTarget.duration;
          if (Number.isFinite(duration)) updateLocalAudio(track.requestId, { duration });
        }}
        onTimeUpdate={event => {
          if (stoppedRef.current) return;
          updateLocalAudio(track.requestId, { currentTime: event.currentTarget.currentTime });
        }}
        onError={() => {
          updateLocalAudio(track.requestId, {
            status: "error",
            error: "Elpis could not play this audio file.",
          });
        }}
      />
      <SoundIcon size={15} className="local-audio-icon" aria-hidden="true" />
      <span className="local-audio-name" title={track.path}>
        {track.name}
      </span>
      <span className="local-audio-status" role="status" data-error={track.status === "error" || undefined}>
        {statusText(track.status, track.error)}
      </span>
      {track.duration > 0 && (
        <span className="local-audio-time">
          {formatTime(track.currentTime)} / {formatTime(track.duration)}
        </span>
      )}
      <div className="local-audio-controls">
        {isPlaying ? (
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Pause" title="Pause" onClick={pause}>
            <PauseIcon size={14} aria-hidden="true" />
          </Button>
        ) : (
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Play" title="Play" onClick={play}>
            <PlayIcon size={14} aria-hidden="true" />
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Stop"
          title="Stop"
          disabled={!canStop}
          onClick={stop}
        >
          <StopIcon size={13} aria-hidden="true" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Close audio player"
          title="Close audio player"
          onClick={() => {
            stop();
            closeLocalAudio();
          }}
        >
          <CloseIcon size={14} aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}
