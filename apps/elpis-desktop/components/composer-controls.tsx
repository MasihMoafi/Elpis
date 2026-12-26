"use client";

import { useEffect, useId, useRef, useState, type ElementType, type RefObject } from "react";
import { AtSign, Check, ChevronDown, SquareSlash, X, Zap } from "lucide-react";
import {
  AskIcon,
  AttachIcon,
  AutoApproveIcon,
  BypassIcon,
  FullAccessIcon,
  PlanIcon,
  PlusIcon,
  TerminalIcon,
} from "@/components/elpis-icons";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { PermissionRequirements } from "@/lib/api";
import { permissionAllowed } from "../bridge/permission-presets.mts";

export type PermissionMode = "ask" | "auto" | "full" | "bypass";

/** ChatGPT's three approval modes plus Elpis's Bypass permissions; the bridge maps each to Elpis
 * approval and sandbox settings. */
type PermissionChoice = {
  id: PermissionMode;
  label: string;
  /** What the button says when room is short. */ short: string;
  description: string;
  Icon: ElementType;
};
export const PERMISSION_MODES: [PermissionChoice, ...PermissionChoice[]] = [
  {
    id: "ask",
    label: "Ask for approval",
    short: "Ask",
    description: "Always ask to edit files outside the workspace and to use the internet",
    Icon: AskIcon,
  },
  {
    id: "auto",
    label: "Approve for me",
    short: "Auto",
    description: "Only ask for actions a reviewer judges potentially unsafe",
    Icon: AutoApproveIcon,
  },
  {
    id: "full",
    label: "Full access",
    short: "Full",
    description: "Unrestricted access to the internet and any file on this computer",
    Icon: FullAccessIcon,
  },
  {
    id: "bypass",
    label: "Bypass permissions",
    short: "Bypass",
    description: "Run anything without asking, even commands Elpis would otherwise refuse",
    Icon: BypassIcon,
  },
];
/** A mode's name, as the permissions menu words it. */
export const permissionLabel = (mode: PermissionMode) =>
  (PERMISSION_MODES.find(item => item.id === mode) ?? PERMISSION_MODES[0]).label;
/** Bypass permissions is root access: red wherever it is offered or active. `!` outranks the pill's own colour. */
const dangerous = (id: PermissionMode) => (id === "bypass" ? "text-destructive!" : "");

export function PermissionsMenu({
  mode,
  pending,
  disabled,
  managed,
  temporary,
  onChange,
}: {
  mode: PermissionMode;
  pending?: PermissionMode | undefined;
  temporary?: { returnFocus: RefObject<HTMLElement | null>; close: () => void };
  disabled?: boolean;
  managed?: PermissionRequirements;
  onChange: (mode: PermissionMode) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const triggerId = useId();
  const current = PERMISSION_MODES.find(item => item.id === mode) ?? PERMISSION_MODES[0];
  const requested = PERMISSION_MODES.find(item => item.id === pending);
  const label = requested ? `${requested.label} pending` : current.label;
  const description = requested ? `${label}. Last confirmed mode was ${current.label}.` : current.label;
  return (
    <>
      <DropdownMenu
        defaultOpen={!!temporary && !disabled}
        defaultTriggerId={triggerId}
        onOpenChangeComplete={open => {
          if (!open && !confirming) temporary?.close();
        }}
      >
        <DropdownMenuTrigger
          id={triggerId}
          data-slot="composer-chip"
          data-composer-control="permissions"
          className={`composer-pill permissions-${mode} ${dangerous(mode)}`}
          disabled={disabled}
          aria-label="Change permissions"
          aria-busy={!!requested}
          aria-description={description}
          title={requested ? description : `${current.label}. Change permissions (Shift+Tab in the message box cycles Ask, Approve for me and Plan)`}
        >
          <current.Icon size={16} aria-hidden="true" />
          <span data-control-label="" className="pill-long">{label}</span>
          <span data-control-label="" className="pill-short">{requested ? `${requested.short}…` : current.short}</span>
          <ChevronDown data-control-chevron="" size={16} aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="hud-menu w-80"
          finalFocus={confirming ? false : temporary?.returnFocus}
        >
          {PERMISSION_MODES.map(item => (
            <DropdownMenuItem
              key={item.id}
              disabled={!permissionAllowed(item.id, managed)}
              title={!permissionAllowed(item.id, managed) ? "Restricted by managed settings" : undefined}
              onClick={() => (item.id === "bypass" && mode !== "bypass" ? setConfirming(true) : onChange(item.id))}
              className={`hud-menu-item ${dangerous(item.id)}`}
            >
              <item.Icon aria-hidden="true" className={dangerous(item.id)} />
              <span className="grid gap-0.5">
                <span>{item.label}</span>
                <small>{item.description}</small>
              </span>
              {item.id === mode && <Check className="ml-auto" aria-label="Current" />}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {/* Asked every time Bypass is chosen; Cancel has the focus. */}
      <AlertDialog
        open={confirming}
        onOpenChange={setConfirming}
        onOpenChangeComplete={open => {
          if (!open) temporary?.close();
        }}
      >
        <AlertDialogContent finalFocus={temporary?.returnFocus}>
          <AlertDialogHeader>
            <AlertDialogTitle className="text-destructive">Bypass permissions?</AlertDialogTitle>
            <AlertDialogDescription>
              Elpis will run anything without asking: any command, any file on this computer, the internet. It also runs
              commands it would otherwise refuse, such as rm -rf, and in new chats it runs enabled hooks you have not
              reviewed. Only your own rules, hooks and managed policy can still stop it.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button type="button" variant="outline" autoFocus />}>Cancel</AlertDialogClose>
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                setConfirming(false);
                onChange("bypass");
              }}
            >
              Bypass permissions
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** What the "+" menu does, one function each; the message box owns them. */
type PlusActions = {
  onAttach: () => void;
  onMention: () => void;
  onSlash: () => void;
  onPlan: (on: boolean) => void;
  onShell: () => void;
};

/** The "+" menu, as in the ChatGPT and Claude apps, limited to what Elpis runs: files (a picture is a file), an @ mention,
 * the slash commands and Plan mode. Closing it returns the focus to the message box (`returnFocus`). */
export function PlusMenu({
  disabled,
  attachDisabled,
  slashDisabled,
  plan,
  plain,
  returnFocus,
  onAttach,
  onMention,
  onSlash,
  onPlan,
  onShell,
  fast,
}: PlusActions & {
  disabled?: boolean;
  attachDisabled?: boolean;
  slashDisabled?: boolean;
  plan: boolean;
  /** Only files and mentions: for a chat that takes no commands, plan mode, shell or Fast mode. */
  plain?: boolean;
  returnFocus: RefObject<HTMLElement | null>;
  fast?: { on: boolean; disabled: boolean; onChange: () => void; unavailable?: string };
}) {
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const composer = returnFocus.current?.closest(".composer");
    if (!composer) return;
    const observer = new ResizeObserver(entries => {
      const entry = entries[0];
      if (entry) setCompact(entry.contentRect.width <= 640);
    });
    observer.observe(composer);
    return () => observer.disconnect();
  }, [returnFocus]);
  // An item that changes the message box (Mention, Slash commands) acts once the menu has closed and given the focus back.
  const afterClose = useRef<(() => void) | null>(null);
  const item = (
    Icon: ElementType,
    name: string,
    hint: string,
    props: { disabled?: boolean; onClick: () => void },
    on?: boolean,
  ) => (
    <DropdownMenuItem className="hud-menu-item" {...props}>
      <Icon aria-hidden="true" />
      <span className="grid gap-0.5">
        <span>{name}</span>
        <small>{hint}</small>
      </span>
      {on && <Check className="ml-auto" aria-label="On" />}
    </DropdownMenuItem>
  );
  return (
    <DropdownMenu
      onOpenChangeComplete={open => {
        if (!open) {
          const run = afterClose.current;
          afterClose.current = null;
          run?.();
        }
      }}
    >
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="composer-plus"
            data-composer-control="add"
            aria-label="Add files and more"
            title="Add files and more"
            disabled={disabled}
          />
        }
      >
        <PlusIcon size={16} />
        <span data-control-label="" className="hidden">Add</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="hud-menu w-80" finalFocus={returnFocus}>
        <p className="hud-menu-title">Add</p>
        {item(AttachIcon, "Add files or photos", "Pictures, PDFs and text", {
          disabled: Boolean(attachDisabled),
          onClick: onAttach,
        })}
        {item(AtSign, "Mention", "A file, chat, skill, plugin, or connector", {
          onClick: () => {
            afterClose.current = onMention;
          },
        })}
        {!plain && item(
          SquareSlash,
          "Slash commands",
          slashDisabled ? "Clear the message box first" : "Run a command such as /model or /review",
          {
            disabled: Boolean(slashDisabled),
            onClick: () => {
              afterClose.current = onSlash;
            },
          },
        )}
        {!plain && item(
          PlanIcon,
          "Plan mode",
          plan ? "Turn plan mode off" : "Turn plan mode on",
          { onClick: () => onPlan(!plan) },
          plan,
        )}
        {!plain && item(TerminalIcon, "Run as a shell command", "Run a command directly in this project's shell", {
          onClick: () => {
            afterClose.current = onShell;
          },
        })}
        {!plain &&
          compact &&
          fast &&
          item(
            Zap,
            "Fast mode",
            fast.unavailable ?? (fast.on ? "Fast is on" : "Fast is off"),
            { disabled: fast.disabled, onClick: fast.onChange },
            fast.on,
          )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Shown beside "+" while Plan mode is on; its button turns it off. */
export function PlanPill({ disabled, onOff }: { disabled?: boolean; onOff: () => void }) {
  return (
    <span className="composer-pill plan-pill" data-composer-control="plan" title="Plan mode is on">
      <PlanIcon size={14} aria-hidden="true" />
      <span data-control-label="">Plan</span>
      <Button
        variant="surface"
        data-slot="pill-remove"
        type="button"
        aria-label="Turn plan mode off"
        title="Turn plan mode off"
        disabled={disabled}
        onClick={onOff}
      >
        <X size={12} />
      </Button>
    </span>
  );
}
