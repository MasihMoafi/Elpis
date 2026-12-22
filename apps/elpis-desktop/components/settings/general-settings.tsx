"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { followUpSummary, savePreferences, usePreferences, type Preferences } from "@/lib/preferences";
import { SidebarSettings } from "@/components/settings/sidebar-settings";
import { editable, reloadSettings, saveOptions } from "@/lib/settings-store";
import {
  Choice,
  SaveFeedback,
  Segmented,
  SettingRow,
  SettingsActions,
  SettingsGroup,
  SettingsHeader,
  SettingsNotice,
  MiddlePath,
} from "@/components/settings/rows";
import { useSaver } from "@/components/settings/use-saver";
import { ConfigChoice, SettingsLoader } from "@/components/settings/config-choice";
import { SystemSettings } from "@/components/settings/system-settings";
import { ProfileFields } from "@/components/profile-fields";
import { errorText } from "@/lib/error-text.mts";

const message = (error: unknown) => errorText(error);

/** Where chats started outside a project run. The desktop app picks and checks the folder natively. */
function DefaultFolder({ folder, onSave }: { folder: string; onSave: (folder: string) => void }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState("");
  // A late folder resolution cannot save a cancelled or superseded draft.
  const revision = useRef(0);
  const desktop = typeof window !== "undefined" ? window.elpisDesktop : undefined;
  async function choose() {
    setError("");
    try {
      const picked = await desktop?.chooseFolder?.();
      if (picked) onSave(picked);
    } catch (cause) {
      setError(message(cause));
    }
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    if (editing === null) return;
    const value = editing.trim();
    if (!value.startsWith("/")) {
      setError("Enter an absolute folder path, such as /home/you/projects.");
      return;
    }
    const request = ++revision.current;
    try {
      const resolved = desktop?.resolveFolder ? await desktop.resolveFolder(value) : value;
      if (request !== revision.current) return;
      onSave(resolved);
      setEditing(null);
    } catch (cause) {
      if (request === revision.current) setError(message(cause));
    }
  }
  function cancel() {
    revision.current++;
    setEditing(null);
    setError("");
  }
  const path = (
    <span className={`settings-path${folder ? "" : " unset"}`} title={editing === null && folder ? folder : undefined}>
      {folder ? <MiddlePath text={folder} /> : <bdi>Elpis default</bdi>}
      {editing !== null && (
        <Input
          variant="inline"
          aria-label="Default folder for new chats"
          aria-invalid={!!error}
          autoFocus
          value={editing}
          placeholder="/home/you/projects"
          onChange={event => {
            revision.current++;
            setEditing(event.target.value);
            setError("");
          }}
        />
      )}
    </span>
  );
  const actions = (
    <>
      <Button type="button" variant="outline" onClick={() => (desktop?.chooseFolder ? void choose() : setEditing(folder))}>
        Change
      </Button>
      {folder && (
        <Button type="button" variant="ghost" onClick={() => onSave("")}>
          Reset
        </Button>
      )}
    </>
  );
  return (
    <SettingRow
      title="Default folder for new chats"
      description={
        error ? (
          <span className="text-destructive" role="alert">
            {error}
          </span>
        ) : (
          "Applies outside projects."
        )
      }
    >
      {desktop?.chooseFolder ? (
        <>{path}{actions}</>
      ) : (
        <form
          className="settings-folder"
          onSubmit={event => void submit(event)}
          onKeyDown={event => {
            if (editing === null || event.key !== "Escape" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.stopPropagation();
            cancel();
          }}
        >
          {path}
          <div className="settings-folder-actions">
            <div className={editing !== null ? "invisible" : undefined}>{actions}</div>
            <div className={editing === null ? "invisible" : undefined}>
              <Button type="submit">Save</Button>
              <Button type="button" variant="ghost" onClick={cancel}>Cancel</Button>
            </div>
          </div>
        </form>
      )}
    </SettingRow>
  );
}

/** `service_tier`, as ChatGPT's Speed setting. */
function Speed() {
  const saver = useSaver();
  return (
    <SettingsLoader>
      {settings => (
        <>
          <ConfigChoice
            settings={settings}
            name="serviceTier"
            title="Speed"
            scope="new chats"
            description="Saved in the Elpis configuration. On supported models, Fast uses more of your plan."
            values={[
              { value: "default", label: "Standard" },
              { value: "fast", label: "Fast" },
              { value: "ultrafast", label: "Ultrafast" },
            ]}
            disabled={!editable(settings) || saver.pending !== null}
            onSave={patch =>
              void saver.run("speed", () => saveOptions(settings, patch), "Speed saved. Applies to new conversations.")
            }
          />
          {saver.outcome && (
            <SettingsActions
              feedback={
                <SaveFeedback
                  outcome={saver.outcome}
                  onReload={() => void saver.run("reload", reloadSettings, "Settings reloaded.")}
                />
              }
            />
          )}
        </>
      )}
    </SettingsLoader>
  );
}

/** The name the sidebar shows; it saves when the field loses focus. */
function Profile({ name, save }: { name: string; save: (patch: Partial<Preferences>) => void }) {
  const [draft, setDraft] = useState(name);
  return (
    <SettingRow title="Name" description="Shown at the bottom of the sidebar.">
      <ProfileFields
        name={draft}
        onName={setDraft}
        onNameCommit={() => {
          if (draft.trim() !== name) save({ profileName: draft.trim() });
        }}
      />
    </SettingRow>
  );
}

export function GeneralSettings({ onAppearance }: { onAppearance: () => void }) {
  const preferences = usePreferences();
  const [error, setError] = useState("");
  const attemptSave = (write: () => void) => {
    setError("");
    try {
      write();
    } catch (cause) {
      setError(`Could not save this preference: ${message(cause)}`);
    }
  };
  const save = (patch: Partial<Preferences>) => attemptSave(() => savePreferences(patch));
  return (
    <div aria-label="General">
      <SettingsHeader
        title="General"
        description="Saved on this device unless noted."
        action={
          <Button type="button" variant="outline" title="Theme, text size and reading widths" onClick={onAppearance}>
            Appearance
          </Button>
        }
      />
      {error && <SettingsNotice tone="alert">{error}</SettingsNotice>}
      <SettingsGroup title="Composer">
        <SettingRow
          title="Send shortcut"
          description={preferences.sendShortcut === "enter" ? "Shift+Enter starts a new line." : "Enter starts a new line."}
        >
          <Choice
            label="Send shortcut"
            value={preferences.sendShortcut}
            options={[
              { value: "enter", label: "Enter" },
              { value: "modEnter", label: "Ctrl+Enter" },
            ]}
            onChange={sendShortcut => save({ sendShortcut })}
          />
        </SettingRow>
        <SettingRow title="Follow-up behavior" description={followUpSummary(preferences)}>
          <Segmented
            label="Follow-up behavior"
            value={preferences.followUp}
            options={[
              { value: "queue", label: "Queue" },
              { value: "steer", label: "Steer" },
            ]}
            onChange={followUp => save({ followUp })}
          />
        </SettingRow>
        <SettingRow
          title="Show context window usage"
          description="See how much context the last request used."
        >
          <Switch
            aria-label="Show context window usage"
            checked={preferences.showContextUsage}
            onCheckedChange={showContextUsage => save({ showContextUsage })}
          />
        </SettingRow>
      </SettingsGroup>
      <SidebarSettings />
      <SettingsGroup title="Profile">
        <Profile name={preferences.profileName} save={save} />
        <DefaultFolder folder={preferences.defaultFolder} onSave={defaultFolder => save({ defaultFolder })} />
      </SettingsGroup>
      <SettingsGroup title="Confirmations">
        <SettingRow
          title="Confirm before closing the window"
          description="Running chats continue after the window closes."
        >
          <Switch
            aria-label="Confirm before closing the window"
            checked={preferences.confirmClose}
            onCheckedChange={confirmClose => save({ confirmClose })}
          />
        </SettingRow>
        <SettingRow
          title="Confirm before deleting chats"
          description="Also applies to pages, skills and themes."
        >
          <Switch
            aria-label="Confirm before deleting chats"
            checked={preferences.confirmDeleteChats}
            onCheckedChange={confirmDeleteChats => save({ confirmDeleteChats })}
          />
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup title="Chat preferences">
        <Speed />
        <SettingRow
          title="Prevent sleep while Elpis is working"
          description="Normal sleep settings resume when all turns finish."
        >
          <Switch
            aria-label="Prevent sleep while Elpis is working"
            checked={preferences.preventSleep}
            onCheckedChange={preventSleep => save({ preventSleep })}
          />
        </SettingRow>
        <SettingRow
          title="Change the theme with the Love Spot chat"
          description="Use the character’s theme when you open its chat."
        >
          <Switch
            aria-label="Change the theme with the Love Spot chat"
            checked={preferences.themeFollowsLoveChat}
            onCheckedChange={themeFollowsLoveChat => save({ themeFollowsLoveChat })}
          />
        </SettingRow>
      </SettingsGroup>
      <SystemSettings preferences={preferences} save={save} />
    </div>
  );
}
