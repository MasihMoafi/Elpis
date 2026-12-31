"use client";

import { useCompanionState } from "./matilda-companion-state";
import { useCompanionPlacement } from "./matilda-companion-placement";
import { MOODS, HerVoiceControls } from "./matilda-voice";
export { moodFromWords } from "./matilda-voice";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { ContextMenu as ContextMenuPrimitive } from "@base-ui/react/context-menu";
import { menuIcons } from "@/components/mother/controls";
import { PinIcon, MusicIcon, MusicOffIcon } from "@/components/elpis-icons";

import { ContextMenu, ContextMenuContent } from "@/components/ui/context-menu";
import { DropdownMenuGroup, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useZen } from "@/components/matilda-zen";
import { MatildaMiniChat } from "@/components/matilda-mini-chat";
import { MatildaHeartBurst } from "@/components/matilda-heart-burst";
import { MatildaCharacterPicker } from "@/components/matilda-character-picker";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";

import { MATILDA_SHOTS, MATILDA_SHOTS_LIGHT } from "@/bridge/matilda-face.cts";
export function MatildaCompanion({ noticeCount }: { noticeCount: number }) {
  const {
    error,
    state,
    floatRef,
    voice,
    shown,
    chrome,
    size,
    hidden,
    chatOpen,
    faceRef,
    grab,
    pull,
    release,
    suppressClick,
    setChatOpen,
    drag,
    put,
    keys,
    mood,
    character,
    act,
    side,
    chatPlace,
    panelHeight,
    panelGrip,
    corner,
    mini,
    track,
    busy,
  } = useCompanionPlacement(useCompanionState());
  // Her errors stay in her own place, never over the composer and its Send button (1 Nov): beside her when pinned,
  // under her title-bar button otherwise (where a failed load leaves her).
  const alert = error ? (
    <p role="alert" className="matilda-alert">
      {error}
    </p>
  ) : null;
  const zen = useZen();
  const chatLabel = "Chat with Matilda";
  const callTarget = state?.threadId;
  const importantCount = noticeCount + (zen?.decisions.length ?? 0);
  const important = importantCount > 0 && !chatOpen;
  const badge = important && (
    <span className="matilda-pin-count" role="status" aria-label={importantCount === 1 ? "1 important notice" : `${importantCount} important notices`}>
      {importantCount > 9 ? "9+" : importantCount}
    </span>
  );
  const panel = state?.pinned && chatOpen ? chatPlace() : undefined;
  // Near the top, fitting the phone below the title bar can move the portrait.
  // Keep the second press of a double-click from landing on the app underneath.
  const [opening, setOpening] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    if (!opening) return;
    const timeout = window.setTimeout(() => setOpening(null), 500);
    return () => window.clearTimeout(timeout);
  }, [opening]);
  // The stacked phone occupies the usual toolbar position above the portrait.
  const horizontal = panel && side === "top";
  const controls = horizontal
    ? (shown.left > (innerWidth - size) / 2 ? "left" : "right")
    : (shown.top - chrome < (panel ? 120 : 40) ? "below" : "above");
  const cancelMove = () => {
    const start = drag.current;
    if (start) put(start.left, start.top, start.size);
    release();
  };
  const floating = state?.pinned && (
    <section
      ref={floatRef}
      aria-label="Pinned Matilda"
      className="matilda-float"
      data-call={voice.shown || undefined}
      data-controls={controls}
      style={{
        left: shown.left,
        top: shown.top,
        width: size,
        height: size,
        ...(hidden
          ? {
              clipPath: `polygon(-9999px -9999px, ${size - hidden}px -9999px, ${size - hidden}px 9999px, -9999px 9999px)`,
            }
          : {}),
      }}
    >
      {chatOpen && opening && (opening.x < shown.left || opening.x > shown.left + size ||
        opening.y < shown.top || opening.y > shown.top + size) && (
        <span aria-hidden="true" className="fixed z-10 size-3" style={{ left: opening.x - 6, top: opening.y - 6 }}
          onPointerLeave={() => setOpening(null)} />
      )}
      {/* The portrait trigger keeps Electron's image menu out. */}
      <ContextMenu>
        <ContextMenuPrimitive.Trigger className="contents">
          {/* A glass label rather than the system's dark tooltip (5 Nov, Masih: "this should be liquid blur glass"). */}
          <Tooltip content={important ? "Read important notices from Matilda" : chatLabel} detail="Drag to move" suppressed={chatOpen} glass>
            <Button
              variant="surface"
              ref={faceRef}
              type="button"
              className="matilda-face"
              data-speaking={voice.speaking || undefined}
              aria-label={chatLabel}
              aria-description={important ? "Opens important notices in Matilda" : undefined}
              aria-haspopup="dialog"
              aria-expanded={chatOpen}
              style={{ touchAction: "none" }}
              onPointerDown={grab(false)}
              onPointerMove={pull}
              onPointerUp={release}
              onLostPointerCapture={release}
              onClick={event => {
                if (suppressClick.current) return;
                setOpening(!chatOpen && event.detail === 1 ? { x: event.clientX, y: event.clientY } : null);
                const double = event.detail > 1;
                setChatOpen(open => double || !open);
              }}
              onPointerCancel={cancelMove}
              onKeyDown={keys(false)}
              onPointerEnter={() => mood.setHovered(true)}
              onPointerLeave={() => mood.setHovered(false)}
            >
              {/* A palette with its own character shows her, one picture for every mood (lib/theme-characters.ts). */}
              {character && (
                <img
                  src={character.image}
                  alt="Matilda"
                  data-character={character.name}
                  width={size}
                  height={size}
                  draggable={false}
                  className="matilda-theme-face select-none"
                />
              )}
              {!character && (
                <>
                  <img
                    src={MATILDA_SHOTS_LIGHT.listening}
                    alt="Matilda"
                    width={size}
                    height={size}
                    draggable={false}
                    className="matilda-avatar-light select-none"
                  />
                  <img
                    src={MATILDA_SHOTS.listening}
                    alt=""
                    aria-hidden="true"
                    width={size}
                    height={size}
                    draggable={false}
                    className="matilda-avatar-dark select-none"
                  />
                  {MOODS.flatMap(name => [
                    <img
                      key={`${name}-light`}
                      src={MATILDA_SHOTS_LIGHT[name]}
                      alt=""
                      aria-hidden="true"
                      width={size}
                      height={size}
                      draggable={false}
                      className="matilda-avatar-light matilda-mood select-none"
                      data-mood={name}
                      data-shown={mood.shown === name}
                    />,
                    <img
                      key={`${name}-dark`}
                      src={MATILDA_SHOTS[name]}
                      alt=""
                      aria-hidden="true"
                      width={size}
                      height={size}
                      draggable={false}
                      className="matilda-avatar-dark matilda-mood select-none"
                      data-mood={name}
                      data-shown={mood.shown === name}
                    />,
                  ])}
                </>
              )}
              {voice.speaking && <span className="matilda-speaking-ring" aria-hidden="true" />}
              {badge}
            </Button>
          </Tooltip>
        </ContextMenuPrimitive.Trigger>
        <ContextMenuContent data-matilda-portrait-menu>
          <DropdownMenuGroup>
            <DropdownMenuItem onClick={() => void act("unpin")}><menuIcons.hide aria-hidden="true" />Hide</DropdownMenuItem>
          </DropdownMenuGroup>
        </ContextMenuContent>
      </ContextMenu>
      {chatOpen ? (
        <div
          className="hud-popover matilda-mini-popup accent-scope"
          data-side={side}
          data-corner={corner}
          style={{ ...panel, height: panelHeight }}
          onPointerDown={event => {
            const target = event.target;
            if (event.button !== 0 || !event.isPrimary || !(target instanceof HTMLElement) || !event.currentTarget.contains(target)) return;
            if (!target.matches(".matilda-mini-popup, .matilda-mini-chat, .matilda-mini-bar, .matilda-mini-messages, .matilda-mini-message")) return;
            if (target.classList.contains("matilda-mini-messages")) {
              const x = event.clientX - target.getBoundingClientRect().left - target.clientLeft;
              if (x < 0 || x >= target.clientWidth) return;
            }
            event.preventDefault();
            grab(false)(event);
          }}
          onPointerMove={pull}
          onPointerUp={release}
          onLostPointerCapture={release}
          onPointerCancel={cancelMove}
        >
          {alert}
          <MatildaMiniChat pinned chat={mini} onNavigate={() => setChatOpen(false)} />
          <Tooltip content="Resize chat" detail="Drag this corner or move it with arrow keys. Double-click or press Enter to reset.">
            <Button type="button" variant="ghost" size="icon-xs" className="matilda-chat-grip" aria-label="Resize chat" {...panelGrip} />
          </Tooltip>
        </div>
      ) : (
        alert && (
          <div className="hud-popover matilda-alert-popup" data-side={side} style={chatPlace()}>
            {alert}
          </div>
        )
      )}
      <Button
        variant="surface"
        type="button"
        className="matilda-resize"
        aria-label="Resize Matilda"
        title="Drag to resize · + and − keys"
        style={{ touchAction: "none" }}
        onPointerDown={grab(true)}
        onPointerMove={pull}
        onPointerUp={release}
        onLostPointerCapture={release}
        onKeyDown={keys(true)}
      />
      <div className="matilda-float-controls">
        <MatildaCharacterPicker compact />
        {/* Only while music plays (or she muted it), as an icon (29 Oct, Masih: "no music is playing!", "I don't want texts; I want visuals"). */}
        {/* Not during her call: no music plays then (5 Nov, Masih: "while call happens no music is playing"). */}
        {!voice.call && track?.canMute && (track.status === "Playing" || track.muted) && (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={track.muted ? "Unmute music" : "Mute music"}
            aria-pressed={track.muted}
            disabled={busy}
            onClick={() => void act("toggle-mute")}
          >
            {track.muted ? <MusicOffIcon size={16} /> : <MusicIcon size={16} />}
          </Button>
        )}
        <HerVoiceControls voice={voice} threadId={callTarget} />
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Unpin Matilda"
          title="Unpin Matilda"
          aria-pressed="true"
          onClick={() => void act("unpin")}
        >
          <PinIcon size={16} />
        </Button>
      </div>
    </section>
  );
  return (
    <div className="relative flex min-w-0 shrink-0 items-center gap-1 pr-2">
      <MatildaHeartBurst />
      {!floating && <HerVoiceControls voice={voice} threadId={callTarget} />}
      {floating ? (
        createPortal(floating, document.body)
      ) : (
        <Button
          variant="ghost"
          size="icon-sm"
          className="matilda-pin"
          data-speaking={voice.speaking || undefined}
          aria-label="Pin Matilda"
          title={important ? "Read important notices" : "Pin Matilda"}
          onClick={() => void act("pin", important)}
        >
          <>
            {character ? (
              <img
                className="matilda-pin-face matilda-theme-face"
                src={character.image}
                alt=""
                data-character={character.name}
              />
            ) : (
              <>
                <img className="matilda-pin-face matilda-avatar-light" src={MATILDA_SHOTS_LIGHT.softSmile} alt="" />
                <img className="matilda-pin-face matilda-avatar-dark" src={MATILDA_SHOTS.softSmile} alt="" />
              </>
            )}
            {voice.speaking && <span className="matilda-speaking-ring" aria-hidden="true" />}
            {badge}
          </>
        </Button>
      )}
      {!floating && <MatildaCharacterPicker compact />}
      {!floating && alert && <div className="hud-popover matilda-alert-popup matilda-alert-anchor">{alert}</div>}
    </div>
  );
}
