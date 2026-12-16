"use client";

import { Children, useId, type ReactNode } from "react";
import { plainMessage } from "@/lib/use-workspace-notices";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Disclosure, DisclosureSummary } from "@/components/ui/disclosure-summary";
import { OptionSelect } from "@/components/ui/option-select";

/** The last save's result. A failure offers to reload the saved settings; unsaved edits are only discarded then. */
export function SaveFeedback({
  outcome,
  onReload,
}: {
  outcome: { ok: boolean; text: string } | null;
  onReload?: () => void;
}) {
  if (!outcome) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <SettingsNotice tone={outcome.ok ? "status" : "alert"}>{outcome.text}</SettingsNotice>
      {!outcome.ok && onReload && (
        <Button variant="outline" className="mt-2" onClick={onReload}>
          Reload settings
        </Button>
      )}
    </div>
  );
}

/** ChatGPT-style settings building blocks: a page header, titled groups, and rows with a
 * title, a one-line description and a control on the right. */
export function SettingsHeader({
  title,
  description,
  action,
}: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <header className="settings-page-header">
      <div className="settings-page-heading">
        <h2>{title}</h2>
        {description && <p>{description}</p>}
      </div>
      {action}
    </header>
  );
}

/** A page's Refresh action, placed by SettingsHeader beside the title. */
export function RefreshButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return (
    <Button variant="ghost" disabled={disabled} onClick={onClick}>
      <RefreshCw />
      Refresh
    </Button>
  );
}

/** A list with nothing to show: what is missing, then what to do about it. */
export function SettingsEmpty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="settings-rows settings-empty" role="status">
      <strong>{title}</strong>
      {children}
    </div>
  );
}

export function SettingsGroup({
  title,
  description,
  action,
  children,
}: {
  title?: string;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  const descriptionId = useId();
  return (
    <section className="settings-group" aria-label={title} aria-describedby={description ? descriptionId : undefined}>
      {(title || action) && (
        <div className="settings-group-heading">
          {title && <h3>{title}</h3>}
          {action}
        </div>
      )}
      {description && <p id={descriptionId} className="settings-group-description">{description}</p>}
      <div className="settings-rows">{children}</div>
    </section>
  );
}

/** Keep fields mounted when folded so drafts and saved preferences survive opening and closing. */
export function SettingsDisclosure({
  title,
  summary,
  children,
}: {
  title: string;
  summary: ReactNode;
  children: ReactNode;
}) {
  return (
    <SettingsGroup>
      <Disclosure className="settings-disclosure" aria-label={title}>
        <DisclosureSummary>
          <span className="flex-1">{title}</span>
          <span className="text-muted-foreground">{summary}</span>
        </DisclosureSummary>
        {children}
      </Disclosure>
    </SettingsGroup>
  );
}

export type SettingScope = "new chats" | "this chat" | "this device" | "terminal";
/** The single row shell, also used by feedback and archive rows. */
function RowFrame({
  children,
  control,
  leading,
  stacked,
  actions,
}: {
  children: ReactNode;
  control?: ReactNode;
  leading?: ReactNode;
  stacked?: boolean | undefined;
  actions?: boolean;
}) {
  return (
    <div
      data-slot="settings-row"
      className={`settings-row${stacked ? " stacked" : ""}${actions ? " settings-actions" : ""}`}
    >
      {leading}
      <div className="settings-row-text">{children}</div>
      {control && <div className="settings-row-control">{control}</div>}
    </div>
  );
}

type RowProps = {
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  leading?: ReactNode;
  stacked?: boolean;
  id?: string;
  /** State the default once on the page. Only exceptions need a label beside the control. */
  scope?: SettingScope;
};
/** One setting. Its control carries its own label. `stacked` puts a wide control (text area, list) under the text. */
export function SettingRow({ title, description, children, leading, stacked, id, scope }: RowProps) {
  return (
    <RowFrame stacked={stacked} leading={leading} control={children}>
      <div className="settings-row-heading">
        <div className="settings-row-title" id={id}>
          {title}
        </div>
        {scope && <span className="settings-scope"> {scope}</span>}
      </div>
      {description && <div className="settings-row-description"> {description}</div>}
    </RowFrame>
  );
}

/** The last row of a group with a Save button and its feedback. */
export function SettingsActions({ children, feedback }: { children?: ReactNode; feedback?: ReactNode }) {
  return (
    <RowFrame actions control={children}>
      {feedback}
    </RowFrame>
  );
}

/** Feedback under a group or row: saved, failed, or why a control is unavailable. */
export function SettingsNotice({ tone = "status", children }: { tone?: "status" | "alert"; children: ReactNode }) {
  // A message is shown plainly, without "Error:" or a diagnostic code (lib/use-workspace-notices.ts).
  return (
    <p className={`settings-notice${tone === "alert" ? " alert" : ""}`} role={tone}>
      {Children.map(children, child => (typeof child === "string" ? plainMessage(child) : child))}
    </p>
  );
}

type Option<T extends string> = { value: T; label: string; disabled?: boolean; icon?: ReactNode; title?: string };
/** A small set of mutually exclusive choices shown side by side. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
  className,
  iconOnly = false,
}: {
  label: string;
  value: T;
  options: Option<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  className?: string;
  iconOnly?: boolean;
}) {
  return (
    <div role="radiogroup" aria-label={label} className={className ? `segmented ${className}` : "segmented"}>
      {options.map(option => (
        <Button
          data-slot="segment"
          key={option.value}
          title={option.title ?? (iconOnly ? option.label : undefined)}
          aria-label={iconOnly ? option.label : undefined}
          type="button"
          variant="ghost"
          size={iconOnly ? "icon-sm" : "sm"}
          role="radio"
          aria-checked={value === option.value}
          disabled={disabled || option.disabled}
          onClick={() => onChange(option.value)}
        >
          {option.icon}
          {!iconOnly && option.label}
        </Button>
      ))}
    </div>
  );
}

/** A labelled drop-down for longer lists of choices. */
export function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: T;
  options: Option<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <OptionSelect
      aria-label={label}
      className="settings-choice"
      value={value}
      disabled={disabled}
      onChange={event => onChange(event.target.value as T)}
    >
      {options.map(option => (
        <option key={option.value} value={option.value} disabled={option.disabled}>
          {option.label}
        </option>
      ))}
    </OptionSelect>
  );
}

/** A long path cut in its middle, so both where it starts and the file or folder it ends in stay readable (S9). The tail is
 * the last two segments, at most 32 characters; the head gives way first. */
export function MiddlePath({ text }: { text: string }) {
  const parts = text.split("/");
  let tail = parts.length > 2 ? `/${parts.slice(-2).join("/")}` : "";
  if (tail.length > 32 || tail.length >= text.length) tail = text.length > 32 ? text.slice(-24) : "";
  const head = text.slice(0, text.length - tail.length);
  return (
    <bdi className="middle-path">
      {/* The two halves are flex items, which screen readers and a link's name would part with a space: the whole path is
          read from one hidden copy instead (10 Nov: the config file's button lost its name). */}
      <span className="sr-only">{text}</span>
      <span className="middle-path-head" aria-hidden="true">
        {head}
      </span>
      {tail && (
        <span className="middle-path-tail" aria-hidden="true">
          {tail}
        </span>
      )}
    </bdi>
  );
}
