"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CustomizeRow } from "@/components/customize-row";
import { SettingsNotice, SettingsEmpty } from "@/components/settings/rows";
import { api, unreadable } from "@/lib/api";
import { openAuthPage } from "@/lib/provider-auth-page";

type App = { id: string; name: string; description?: string | null; installUrl: string | null; isAccessible: boolean; isEnabled: boolean; callable: boolean };
type Directory = { signedIn: boolean; apps: App[]; nextCursor: string | null };
function trusted(url: string | null) {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.hostname === "chatgpt.com" && !parsed.port &&
      !parsed.username && !parsed.password && parsed.pathname.startsWith("/apps/");
  }
  catch { return false; }
}
export function CustomizeApps() {
  const [open, setOpen] = useState(false), [directory, setDirectory] = useState<Directory | null>(null);
  const [loading, setLoading] = useState(false), [error, setError] = useState(""), [query, setQuery] = useState("");
  const request = useRef(0);
  const load = useCallback(async (cursor?: string, refresh = false) => {
    const serial = ++request.current;
    setLoading(true); setError("");
    try {
      const params = new URLSearchParams({ ...(cursor ? { cursor } : {}), ...(refresh ? { refresh: "true" } : {}) });
      const next = await api<Directory>(`/customize/apps?${params}`);
      if (typeof next.signedIn !== "boolean" || !Array.isArray(next.apps)) throw unreadable("app directory");
      if (serial === request.current) setDirectory(previous => cursor && previous ? {
        ...next,
        apps: [...previous.apps, ...next.apps.filter(app => !previous.apps.some(old => old.id === app.id))],
      } : next);
    } catch (cause) { if (serial === request.current) setError(cause instanceof Error ? cause.message : "Could not load apps."); }
    finally { if (serial === request.current) setLoading(false); }
  }, []);
  useEffect(() => {
    if (!open) return;
    void load();
    return () => { request.current++; };
  }, [open, load]);
  const connect = async (app: App) => {
    if (!trusted(app.installUrl)) { setError("This app has no supported ChatGPT setup link."); return; }
    try { await openAuthPage(app.installUrl!); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not open the setup page."); }
  };
  const filtered = directory?.apps.filter(app => `${app.name} ${app.description ?? ""}`.toLowerCase().includes(query.trim().toLowerCase())) ?? [];
  return (
    <section aria-label="ChatGPT apps" className="mt-5 grid gap-3">
      <div className="customize-title">
        <h2>ChatGPT apps</h2>
        <Button size="sm" variant="outline" aria-expanded={open} onClick={() => setOpen(value => !value)}>
          {open ? "Close apps" : "Browse apps"}
        </Button>
      </div>
      {open && <>
        <p className="customize-note">Connect apps through ChatGPT, then refresh here to check whether their tools are available to Elpis.</p>
        <div className="flex flex-wrap gap-2">
          <Input className="flex-[1_1_12rem]" aria-label="Filter loaded apps" placeholder="Filter loaded apps" value={query}
            onChange={event => setQuery(event.target.value)} />
          <Button size="sm" variant="outline" disabled={loading} onClick={() => void load(undefined, true)}>
            Refresh app status
          </Button>
        </div>
        {loading && <SettingsNotice>Loading apps…</SettingsNotice>}
        {error && <SettingsNotice tone="alert">{error}</SettingsNotice>}
        {directory && !directory.signedIn && <SettingsEmpty title="Sign in to ChatGPT to browse apps" />}
        {directory?.signedIn && !loading && !filtered.length && (
          <SettingsEmpty title={query.trim() ? "No loaded apps match" : "No apps available"}>
            {query.trim() ? "Load more apps to search the rest of the catalog." :
              "Availability depends on your account, workspace and app settings."}
          </SettingsEmpty>
        )}
        <ul className="customize-list">
          {filtered.map(app => {
            const setupAvailable = trusted(app.installUrl);
            const status = app.callable ? "Available in Elpis (last reported status)" :
              !app.isEnabled ? "Disabled in app settings" : app.isAccessible ?
                "App accessible; tools are not currently available in Elpis" : "Not available in Elpis";
            const notice = !app.callable && !setupAvailable ? `${status}. No supported ChatGPT setup link is available.` : status;
            return (
              <CustomizeRow key={app.id} name={app.name} description={app.description ?? ""} notice={notice}>
                {!app.callable && (
                  <Button size="sm" variant="outline" disabled={!setupAvailable} aria-label={`Connect ${app.name}`}
                    onClick={() => void connect(app)}>Connect</Button>
                )}
              </CustomizeRow>
            );
          })}
        </ul>
        {directory?.nextCursor && <Button size="sm" variant="outline" disabled={loading} onClick={() => void load(directory.nextCursor!)}>Load more apps</Button>}
      </>}
    </section>
  );
}
