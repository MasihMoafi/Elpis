import { ComposerRow, composerVisibility, useComposerDisplay } from "@/components/composer-visibility";
import { useEffect, useState, type RefObject } from "react";
import { LoaderCircle, Zap } from "lucide-react";
import { PermissionsMenu, PlanPill, PlusMenu, type PermissionMode } from "@/components/composer-controls";
import { ContextUsage } from "@/components/context-usage";
import { Dictation } from "@/components/dictation";
import { CheckIcon, SendIcon, StopIcon } from "@/components/elpis-icons";
import type { useMentionMenu } from "@/components/mention-menu";
import { EffortPicker, ModelPicker } from "@/components/model-picker";
import type { useSlashMenu } from "@/components/slash-menu";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Voice } from "@/components/voice";
import { serviceTierById, speedTierLabel } from "@/lib/service-tier.mts";
import type { Model, ProviderSettings, Thread } from "@/lib/api";
import { ATTACHMENT_LIMITS } from "@/lib/attachments";
import type { createCommandActions } from "@/lib/command-actions";
import type { createConversationSettings } from "@/lib/conversation-settings";
import { composerLabel } from "@/lib/composer-display";
import { insertTranscript } from "@/lib/dictation";
import type { useConversationOptions } from "@/lib/use-conversation-options";
import type { modelSelection } from "@/lib/model-selection";
import { followUpTooltip, type useAppPreferences } from "@/lib/preferences";
import type { usePromptKeys } from "@/lib/prompt-history";
import { openControl } from "@/lib/slash-focus";
import { reloadSettings } from "@/lib/settings-store";
import type { useComposerAttachments } from "@/lib/use-composer-attachments";
import type { useComposerState } from "@/lib/use-composer-state";
import type { useProjectState } from "@/lib/use-project-state";
import type { useRuntimeState } from "@/lib/use-runtime-state";
import { without } from "@/lib/utils";

type Props = {
  selected: Thread | null;
  selectedModel: ReturnType<typeof modelSelection>;
  settings: ReturnType<typeof createConversationSettings>;
  commands: ReturnType<typeof createCommandActions>;
  runtime: ReturnType<typeof useRuntimeState>;
  composer: ReturnType<typeof useComposerState>;
  attachmentsState: ReturnType<typeof useComposerAttachments>;
  projectState: ReturnType<typeof useProjectState>;
  slash: ReturnType<typeof useSlashMenu>;
  mention: ReturnType<typeof useMentionMenu>;
  promptKeys: ReturnType<typeof usePromptKeys>;
  models: Model[];
  settingsSnapshot: ProviderSettings | null;
  providerSettings: ProviderSettings | null;
  preferences: ReturnType<typeof useAppPreferences>;
  options: ReturnType<typeof useConversationOptions>;
  newDraftKey: RefObject<string>;
  permissionMode: PermissionMode;
  planMode: boolean;
  busy: boolean;
  activeTurn: string | undefined;
  readOnlyRun: boolean;
  continues: boolean;
  sendBlocked: boolean;
  selectedLoveChat: boolean;
  loveSpotAudioReason: string | undefined;
  manageConnections: () => void;
  pickFiles: () => void;
  startMention: () => void;
  startSlash: () => void;
  focusComposer: () => void;
  editDraft: (value: string) => void;
  stop: (thread: Thread) => Promise<void>;
};

export function ComposerControls(props: Props) {
  const [statusHost, setStatusHost] = useState<HTMLDivElement | null>(null);
  return (
    <>
      <ControlsRow {...props} statusHost={statusHost} />
      <div className="composer-audio-status" ref={setStatusHost} />
    </>
  );
}

function ControlsRow({
  statusHost,
  selected,
  selectedModel,
  settings,
  commands,
  runtime,
  composer,
  attachmentsState,
  projectState,
  slash,
  mention,
  promptKeys,
  models,
  settingsSnapshot,
  providerSettings,
  preferences,
  options,
  newDraftKey,
  permissionMode,
  planMode,
  busy,
  activeTurn,
  readOnlyRun,
  continues,
  sendBlocked,
  selectedLoveChat,
  loveSpotAudioReason,
  manageConnections,
  pickFiles,
  startMention,
  startSlash,
  focusComposer,
  editDraft,
  stop,
}: Props & { statusHost: HTMLDivElement | null }) {
  const {
    availableSpeedTiers,
    activeServiceTier,
    fastAvailable,
    fastOn,
    knownModel,
    modelChoices,
    turnModel,
    selectedChoice,
    turnEfforts,
    turnEffort,
    dictationProvider,
  } = selectedModel;
  const { setPlan, permissionsLocked, choosePermissions, setOverride, saveEffort } = settings;
  const { chooseFast } = commands;
  const { ready, connected, setFailedTurns } = runtime;
  const stopping = !!selected && runtime.stopping(selected.id);
  const { occupied, textRef, shellMode, setShellMode, composerRef, dictating, setDictating, voiceBusy, setVoiceBusy } =
    composer;
  const { attachments, attaching } = attachmentsState;
  const { projectChanging } = projectState;
  const display = useComposerDisplay();
  const visible = composerVisibility(display);
  const { requestedPicker, setRequestedPicker } = composer;
  useEffect(() => {
    if (!requestedPicker) return;
    const trigger = composerRef.current?.form?.querySelector<HTMLElement>(`[data-composer-control="${requestedPicker}"]`);
    if (!trigger) {
      setRequestedPicker(null);
      return;
    }
    // Permissions opens on mount and owns dismissal, including its confirmation dialog.
    if (requestedPicker === "permissions") {
      if (trigger.matches(":disabled, [aria-disabled=true]")) setRequestedPicker(null);
      return;
    }
    return openControl(trigger, () => composerRef.current, () => setRequestedPicker(null));
  }, [composerRef, requestedPicker, setRequestedPicker]);
  const sendLabel = composerLabel(display, "send");
  const stopLabel = composerLabel(display, "stop");
  const followUp = !!activeTurn && !continues && !shellMode;
  const defaultModel = selected ? null : providerSettings?.main.model;
  const speedLabel = speedTierLabel(knownModel, activeServiceTier);
  const speedStatus = fastOn ? `${speedLabel} is on.` : "Fast is off.";
  const speedLocked = !fastAvailable || !ready || !connected || busy || projectChanging || readOnlyRun;
  const activeTierId = serviceTierById(knownModel, activeServiceTier)?.id;
  function speedHint(picker = false) {
    if (!fastAvailable) return fastOn
      ? `${speedStatus} Speed changes are unavailable for this model.`
      : "Fast is not offered for this model.";
    if (readOnlyRun) return `${speedStatus} This chat is read-only.`;
    if (speedLocked) return `${speedStatus} Speed changes are temporarily unavailable.`;
    if (picker) return `${speedStatus} Choose speed for the next model request.`;
    return fastOn ? `${speedStatus} Switch to standard speed.`
      : `${speedStatus} Turn on Fast for the next model request. It uses plan limits faster.`;
  }
  const toggleFast = () => void chooseFast(fastOn ? "off" : "on");
  return (
    <ComposerRow className="composer-controls" permission={permissionMode} model={(selected ? turnModel : options.model) || defaultModel || ""}>
      <div className="composer-right">
        <div className="model-controls">
          {visible("add") && (
            <PlusMenu
              disabled={!ready || !connected || busy || projectChanging}
              attachDisabled={shellMode || attaching || attachments.length >= ATTACHMENT_LIMITS.count}
              slashDisabled={occupied}
              plan={planMode}
              // The Elpis chat takes files and mentions; commands, plan mode and the shell belong to an ordinary chat.
              plain={!!selected?.motherAgent}
              returnFocus={composerRef}
              fast={{
                hint: !fastAvailable && !fastOn ? "Not offered for this model" : speedHint(),
                on: fastOn,
                disabled: speedLocked,
                onChange: toggleFast,
              }}
              onAttach={pickFiles}
              onMention={() => {
                setShellMode(false);
                startMention();
              }}
              onSlash={() => {
                setShellMode(false);
                startSlash();
              }}
              onPlan={setPlan}
              onShell={() => {
                setShellMode(true);
                slash.close();
                mention.close();
                promptKeys.cancel();
                focusComposer();
              }}
            />
          )}
          {visible("plan") && planMode && <PlanPill disabled={!ready || busy} onOff={() => setPlan(false)} />}
          {(visible("permissions") || requestedPicker === "permissions") && !selected?.motherAgent && (
            <PermissionsMenu
              mode={permissionMode}
              pending={settings.pendingPermission}
              disabled={permissionsLocked}
              {...(requestedPicker === "permissions"
                ? { temporary: { returnFocus: composerRef, close: () => setRequestedPicker(null) } }
                : {})}
              {...(settingsSnapshot?.managed ? { managed: settingsSnapshot.managed } : {})}
              onChange={choosePermissions}
            />
          )}
        </div>
        {!selected?.motherAgent && <ContextUsage {...(selected ? { threadId: selected.id } : {})} />}
        {(visible("model") || requestedPicker === "model") && (
          <ModelPicker
            showInitialLoading
            catalogState={options.catalogState}
            returnFocus={composerRef}
            choices={modelChoices}
            models={models}
            model={selected ? turnModel : options.model}
            choiceId={selected ? selectedChoice?.id || "" : options.choiceId}
            {...(defaultModel !== undefined ? { defaultModel } : {})}
            disabled={!ready || busy || projectChanging}
            onConfigure={manageConnections}
            onKeySaved={() => void reloadSettings().catch(() => {})}
            onChange={choice => {
              if (selected) {
                setOverride(selected.id, { model: choice.model });
                setFailedTurns(previous => without(previous, selected.id));
              } else {
                options.setChoice(choice, providerSettings?.options?.reasoningEffort ?? "");
              }
            }}
          />
        )}
        {(visible("effort") || requestedPicker === "effort") && turnEfforts.length > 0 && (
          <EffortPicker
            efforts={turnEfforts}
            returnFocus={composerRef}
            value={turnEffort}
            onChange={effort => (selected ? void saveEffort(selected.id, effort) : options.setEffort(effort))}
            disabled={!ready || !connected || busy}
          />
        )}
        {visible("fast") && !selected?.motherAgent && (
          availableSpeedTiers.length > 1 ? (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="fast-toggle"
                    data-composer-control="fast"
                    aria-label="Fast mode"
                    aria-pressed={fastOn}
                    title={speedHint(true)}
                    disabled={speedLocked}
                  />
                }
              >
                <Zap size={16} fill={fastOn ? "currentColor" : "none"} aria-hidden="true" />
                {composerLabel(display, "fast") && (
                  <span data-control-label="">{fastOn ? speedLabel : "Speed"}</span>
                )}
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="hud-menu w-72" finalFocus={composerRef}>
                <p className="hud-menu-title">Speed</p>
                <DropdownMenuItem onClick={() => { if (fastOn) void chooseFast("default"); }}>
                  <span className="hud-option-text">
                    <span className="hud-option-label">Standard</span>
                    <span className="hud-option-description">Default response speed</span>
                  </span>
                  {!fastOn && <CheckIcon size={14} className="hud-option-check" aria-hidden="true" />}
                </DropdownMenuItem>
                {availableSpeedTiers.map(tier => {
                  const active = activeTierId === tier.id;
                  return (
                    <DropdownMenuItem key={tier.id} onClick={() => { if (!active) void chooseFast(tier.id); }}>
                      <span className="hud-option-text">
                        <span className="hud-option-label">{tier.name}</span>
                        {tier.description && <span className="hud-option-description">{tier.description}</span>}
                      </span>
                      {active && <CheckIcon size={14} className="hud-option-check" aria-hidden="true" />}
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="fast-toggle"
              data-composer-control="fast"
              data-unavailable={fastAvailable ? undefined : ""}
              aria-label="Fast mode"
              aria-pressed={fastOn}
              title={speedHint()}
              disabled={speedLocked}
              onClick={toggleFast}
            >
              <Zap size={16} fill={fastOn ? "currentColor" : "none"} aria-hidden="true" />
              {composerLabel(display, "fast") && <span data-control-label="">{fastOn ? speedLabel : "Fast"}</span>}
            </Button>
          )
        )}
      </div>
      <div className="composer-actions">
        {ready && selected && (visible("voice") || voiceBusy) && (
          <Voice
            key={`voice:${selected.id}`}
            threadId={selected.id}
            disabled={!connected || projectChanging || dictating}
            persistent={selectedLoveChat}
            {...(loveSpotAudioReason !== undefined ? { unavailableReason: loveSpotAudioReason } : {})}
            statusHost={statusHost}
            showLabel={composerLabel(display, "voice") === true}
            onBusy={setVoiceBusy}
          />
        )}
        {ready && (visible("dictation") || dictating) && (
          <Dictation
            key={selected?.id || newDraftKey.current}
            provider={dictationProvider}
            disabled={!ready || !connected || busy || projectChanging || voiceBusy}
            statusOnButton
            showLabel={composerLabel(display, "dictation") === true}
            onBusy={setDictating}
            selection={() => ({
              text: textRef.current,
              start: composerRef.current?.selectionStart ?? textRef.current.length,
              end: composerRef.current?.selectionEnd ?? textRef.current.length,
            })}
            onTranscript={(selection, transcript) => {
              const result = insertTranscript(textRef.current, selection, transcript);
              editDraft(result.text);
              requestAnimationFrame(() => {
                composerRef.current?.focus();
                composerRef.current?.setSelectionRange(result.caret, result.caret);
              });
            }}
          />
        )}
        {visible("stop") && activeTurn && (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="stop-button shrink-0 gap-1.5"
            data-composer-control="stop"
            aria-label="Stop response"
            aria-busy={stopping}
            data-stopping={stopping ? "" : undefined}
            title={
              stopping
                ? "Stop requested. Waiting for the agent’s current turn to stop."
                : "Stop response: stops the agent’s current turn."
            }
            disabled={!ready || !connected || stopping}
            onClick={() => {
              if (selected) void stop(selected);
            }}
          >
            {stopping ? <LoaderCircle size={16} aria-hidden="true" className="motion-safe:animate-spin" /> : <StopIcon size={16} aria-hidden="true" />}
            {stopLabel !== false && (
              <span data-control-label="" className="composer-action-label" aria-live="polite">{stopping ? "Stopping…" : "Stop response"}</span>
            )}
          </Button>
        )}
        {visible("send") && (
          <Button
            type="submit"
            variant="cutPrimary"
            className="send-button"
            data-composer-control="send"
            size={activeTurn && !continues ? "sm" : "icon"}
            aria-label={shellMode ? "Run shell command" : activeTurn && !continues ? "Send follow-up" : "Send message"}
            title={followUp ? followUpTooltip(preferences) : shellMode ? "Run shell command" : "Send message"}
            disabled={sendBlocked}
          >
            {sendLabel ? (
              <>
                <SendIcon size={18} />
                <span data-control-label="">{shellMode ? "Run" : followUp ? "Send follow-up" : "Send"}</span>
              </>
            ) : sendLabel === undefined && followUp ? (
              <>
                <span className="composer-action-label">Send follow-up</span>
                <SendIcon size={18} className="followup-send-icon" aria-hidden="true" />
              </>
            ) : (
              <SendIcon size={18} />
            )}
          </Button>
        )}
      </div>
    </ComposerRow>
  );
}
