"use client";

import { useEffect, useState } from "react";
import { api, unreadable } from "@/lib/api";
import { AppUpdate } from "@/components/app-update";
import { Button } from "@/components/ui/button";
import { SettingRow, SettingsGroup, SettingsHeader, SettingsNotice } from "@/components/settings/rows";
import { errorText } from "@/lib/error-text.mts";

type Identity = { version: string; commit: string | null; releaseNotes: string };
export function AboutSettings() {
  const [identity, setIdentity] = useState<Identity | null>(null),
    [error, setError] = useState("");
  async function load() {
    setError("");
    try {
      const current = await api<Identity>("/about");
      if (typeof current?.version !== "string" || !current.version.trim() ||
          (current.commit != null && typeof current.commit !== "string") ||
          typeof current.releaseNotes !== "string" || !current.releaseNotes.startsWith("https://")) {
        throw unreadable("the installed Elpis version");
      }
      setIdentity(current);
    } catch (cause) {
      setError(errorText(cause));
    }
  }
  useEffect(() => {
    void load();
  }, []);
  const pending = error ? "Unavailable" : "Loading…";
  return (
    <div aria-label="About">
      <SettingsHeader title="About" description="Installed Elpis version and updates." />
      <SettingsGroup>
        <SettingRow title="Installed version">
          <span className="wrap-anywhere">{identity?.version ?? pending}</span>
        </SettingRow>
        <SettingRow title="Commit">
          <bdi className="max-w-full wrap-anywhere font-mono text-xs text-muted-foreground">
            {identity ? (identity.commit || "Unavailable in this installation") : pending}
          </bdi>
        </SettingRow>
        <SettingRow title="Updates" description="Restart applies an update already installed on this device.">
          <AppUpdate showCurrent />
        </SettingRow>
        {identity && (
          <SettingRow title="Release notes" description="Changes and release history.">
            <Button variant="outline" render={<a href={identity.releaseNotes} target="_blank" rel="noreferrer" />}>
              Release notes
            </Button>
          </SettingRow>
        )}
      </SettingsGroup>
      {error && (
        <SettingsGroup>
          <SettingsNotice tone="alert">{error}</SettingsNotice>
          <Button variant="outline" onClick={() => void load()}>
            Retry
          </Button>
        </SettingsGroup>
      )}
    </div>
  );
}
