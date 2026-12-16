"use client";

import { useId, useRef, useState } from "react";
import { MoveHorizontal, RotateCcw } from "lucide-react";
import { Segmented, SettingRow, SettingsNotice } from "@/components/settings/rows";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";
import { Tooltip } from "@/components/ui/tooltip";
import { DEFAULT_PREFERENCES, type Preferences } from "@/lib/preferences";
import {
  SETTINGS_WIDTH_DEFAULT,
  TRANSCRIPT_WIDTHS,
  WIDTH_MAX,
  WIDTH_MIN,
  WIDTH_STEP,
  type TranscriptWidth,
} from "@/lib/reading";

const presets: { value: TranscriptWidth; label: string }[] = [
  { value: "compact", label: "Compact" },
  { value: "s", label: "Narrow" },
  { value: "m", label: "Medium" },
  { value: "l", label: "Wide" },
];

type Props = {
  scope: "chat" | "settings";
  preferences: Preferences;
  save: (patch: Partial<Preferences>) => boolean;
};

export function ReadingWidth({ scope, preferences, save }: Props) {
  const chat = scope === "chat";
  const label = chat ? "Chat width" : "Settings width";
  const subject = chat ? "Messages and the composer" : "Settings pages";
  const key = chat ? "transcriptWidthPx" : "settingsWidthPx";
  const override = preferences[key];
  const preset = preferences.transcriptWidth;
  const fallback = chat ? parseInt(TRANSCRIPT_WIDTHS[preset], 10) : SETTINGS_WIDTH_DEFAULT;
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  // Preview the number during a drag. Resizing Settings mid-drag would move the track.
  const [drag, setDrag] = useState<number | null>(null);
  const numberInput = useRef<HTMLInputElement>(null);
  const previous = useRef(0);
  const errorId = useId();
  const full = override === -1 && drag === null;
  const pixels = drag ?? (override > 0 ? override : fallback);
  const reset = `Reset ${scope} width`;
  const atDefault = override === 0 && (!chat || preset === DEFAULT_PREFERENCES.transcriptWidth);
  const selected = presets.find(item => TRANSCRIPT_WIDTHS[item.value] === `${pixels}px`)?.value;

  function apply(value: number, transcriptWidth?: TranscriptWidth) {
    setDrag(null);
    const patch = chat && transcriptWidth ? { transcriptWidth, transcriptWidthPx: 0 } : { [key]: value };
    if (save(patch)) {
      setDraft(null);
      setInvalid(false);
    }
  }

  function commitNumber() {
    if (draft === null) return;
    const value = Number(draft);
    if (!Number.isInteger(value) || value < WIDTH_MIN || value > WIDTH_MAX || (value - WIDTH_MIN) % WIDTH_STEP !== 0) {
      setInvalid(true);
      return;
    }
    apply(value);
  }

  return (
    <SettingRow
      title={label}
      description={full ? `${subject} use all available space.` : `${subject} use up to ${pixels}px.`}
    >
      <div
        className="settings-width-controls"
        onMouseDown={event => {
          // A blur here would resize the panel between pressing and releasing the button.
          if (event.button === 0 && draft !== null && document.activeElement === numberInput.current &&
            event.target instanceof Element && event.target.closest("button")) event.preventDefault();
        }}
      >
        <div className="settings-width-track">
          <Slider
            aria-label={label}
            aria-valuetext={full ? "Full width" : `${pixels} pixels`}
            min={WIDTH_MIN}
            max={WIDTH_MAX}
            step={WIDTH_STEP}
            value={full ? WIDTH_MAX : pixels}
            onValueChange={value => {
              setDraft(null);
              setInvalid(false);
              setDrag(value);
            }}
            onValueCommitted={value => apply(value)}
          />
          <label className="settings-width-number">
            <Input
              ref={numberInput}
              type="number"
              aria-label={`${label} in pixels`}
              min={WIDTH_MIN}
              max={WIDTH_MAX}
              step={WIDTH_STEP}
              value={draft ?? (full ? "" : pixels)}
              placeholder={full ? "—" : undefined}
              aria-invalid={invalid}
              aria-describedby={invalid ? errorId : undefined}
              onChange={event => {
                setDraft(event.target.value);
                setInvalid(false);
              }}
              onBlur={commitNumber}
              onKeyDown={event => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  commitNumber();
                } else if (event.key === "Escape") {
                  event.stopPropagation();
                  setDraft(null);
                  setInvalid(false);
                }
              }}
            />
            <span>px</span>
          </label>
          <div className="settings-width-actions">
            <Tooltip content={full ? "Restore previous width" : "Use full width"}>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`Use full ${scope} width`}
                aria-pressed={full}
                onClick={() => {
                  if (!full) previous.current = override;
                  apply(full ? previous.current : -1);
                }}
              >
                <MoveHorizontal aria-hidden="true" />
              </Button>
            </Tooltip>
            <Tooltip content={reset}>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={reset}
                disabled={atDefault && draft === null}
                onClick={() => apply(0, chat ? DEFAULT_PREFERENCES.transcriptWidth : undefined)}
              >
                <RotateCcw aria-hidden="true" />
              </Button>
            </Tooltip>
          </div>
        </div>
        {chat && (
          <Segmented
            className="settings-width-options"
            label="Transcript width"
            value={full ? "" : selected ?? ""}
            options={presets}
            onChange={value => { if (value) apply(0, value); }}
          />
        )}
        {invalid && (
          <SettingsNotice tone="alert">
            <span id={errorId}>Enter {WIDTH_MIN} to {WIDTH_MAX} pixels in steps of {WIDTH_STEP}.</span>
          </SettingsNotice>
        )}
      </div>
    </SettingRow>
  );
}
