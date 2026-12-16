"use client";

import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  notificationPermission,
  playChime,
  requestNotificationPermission,
  sendTestNotification,
  type NotificationPermissionState,
} from "@/lib/notifications";
import { savePreferences, usePreferences, type Preferences } from "@/lib/preferences";
import {
  Choice,
  Segmented,
  SettingRow,
  SettingsGroup,
  SettingsHeader,
  SettingsNotice,
} from "@/components/settings/rows";
import { errorText } from "@/lib/error-text.mts";

const PERMISSION: Record<NotificationPermissionState, { label: string; tone: string; description: string }> = {
  granted: { label: "Allowed", tone: "ok", description: "Elpis can show system notifications." },
  default: { label: "Not allowed yet", tone: "warn", description: "Choose Allow to request desktop notifications." },
  denied: {
    label: "Blocked",
    tone: "warn",
    description: "Allow notifications for Elpis in your system or browser settings, then return here.",
  },
  unsupported: { label: "Unavailable", tone: "", description: "This window cannot show desktop notifications." },
};

export function NotificationSettings() {
  const preferences = usePreferences();
  const [notice, setNotice] = useState("");
  const save = (patch: Partial<Preferences>) => {
    setNotice("");
    try {
      savePreferences(patch);
    } catch (cause) {
      setNotice(`Could not save this preference: ${errorText(cause)}`);
    }
  };
  return (
    <div aria-label="Notifications">
      <SettingsHeader title="Notifications" description="Alerts for chats in this app. Saved on this device." />
      <SettingsGroup title="When to notify">
        <SettingRow
          title="Zen mode"
          description="Hide routine updates in Matilda’s bar and silence their alerts. Questions, approvals and errors stay visible."
        >
          <Switch aria-label="Zen mode" checked={preferences.zenMode} onCheckedChange={zenMode => save({ zenMode })} />
        </SettingRow>
        <SettingRow
          title="Turn completion notifications"
          description={preferences.zenMode
            ? "Zen mode silences successful replies. This setting still applies to errors."
            : "Choose when to get an alert after a chat replies or stops with an error."}
        >
          <Choice
            label="Turn completion notifications"
            value={preferences.turnNotifications}
            options={[
              { value: "never", label: "Never" },
              { value: "unfocused", label: "Only when unfocused" },
              { value: "always", label: "Always" },
            ]}
            onChange={turnNotifications => save({ turnNotifications })}
          />
        </SettingRow>
        <SettingRow
          title="Approval and question notifications"
          description="Alert you when a chat needs approval or an answer while Elpis is in the background."
        >
          <Switch
            aria-label="Approval and question notifications"
            checked={preferences.inputNotifications}
            onCheckedChange={inputNotifications => save({ inputNotifications })}
          />
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup title="Sound">
        <SettingRow title="Notification sound" description="Choose Chime to hear a preview and play it with desktop alerts.">
          <Segmented
            label="Notification sound"
            value={preferences.notificationSound ? "chime" : "none"}
            options={[
              { value: "none", label: "None" },
              { value: "chime", label: "Chime" },
            ]}
            onChange={value => {
              save({ notificationSound: value === "chime" });
              if (value === "chime") playChime();
            }}
          />
        </SettingRow>
      </SettingsGroup>
      {notice && <SettingsNotice tone="alert">{notice}</SettingsNotice>}
      <DesktopNotifications />
    </div>
  );
}

function DesktopNotifications() {
  const hint = useId();
  const [permission, setPermission] = useState<NotificationPermissionState>("unsupported");
  const [error, setError] = useState("");
  useEffect(() => {
    setPermission(notificationPermission());
  }, []);
  useEffect(() => {
    const refresh = () => {
      const current = notificationPermission();
      if (current !== permission) {
        setPermission(current);
        setError("");
      }
    };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [permission]);

  async function allow() {
    setError("");
    try {
      setPermission(await requestNotificationPermission());
    } catch {
      setError("Could not request permission. Check your system or browser notification settings.");
    }
  }

  function testDelivery() {
    try {
      if (sendTestNotification()) {
        setError("");
        return;
      }
    } catch {
      // Some windows expose the permission API but cannot create a notification.
    }
    setPermission(notificationPermission());
    setError("The test notification could not be shown.");
  }

  const state = PERMISSION[permission];
  return (
    <SettingsGroup title="Desktop notifications">
      <SettingRow title="Notification permission" description={<span id={hint}>{state.description}</span>}>
        <span role="status" className={`settings-badge ${state.tone}`}>{state.label}</span>
        {permission === "default" && (
          <Button aria-describedby={hint} onClick={() => void allow()}>Allow</Button>
        )}
        {permission === "granted" && (
          <Button aria-describedby={hint} variant="outline" onClick={testDelivery}>Send test</Button>
        )}
      </SettingRow>
      {error && <SettingsNotice tone="alert">{error}</SettingsNotice>}
    </SettingsGroup>
  );
}
