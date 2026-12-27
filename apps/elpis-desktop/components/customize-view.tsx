"use client";

import { updateSkillSuggestions } from "@/lib/use-skill-suggestions";
import { Disclosure, DisclosureSummary } from "@/components/ui/disclosure-summary";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { RefreshCw, Trash2 } from "lucide-react";
import { FolderIcon, PlusIcon, SettingsIcon } from "@/components/elpis-icons";
import { FileRefLink } from "@/components/file-ref";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Tooltip } from "@/components/ui/tooltip";
import { Description, CustomizeRow } from "@/components/customize-row";
import { CustomizePlugins, type ConfigWrite, type Plugin, type PluginChange } from "@/components/customize-plugins";
import { CustomizeApps } from "@/components/customize-apps";
import { ConfirmDelete } from "@/components/confirm-delete";
import { Segmented, SettingsEmpty, SettingsNotice } from "@/components/settings/rows";
import { api, unreadable } from "@/lib/api";
import { errorText } from "@/lib/error-text.mts";
import "@/components/customize.css";

/** Claude's Customize page (its /customize: Skills, Plugins and Connectors, each with "Your …" and Add) over what
 * Elpis has: the skills it finds for the project, the plugins installed, and gh and MCP servers as connectors
 * (bridge/customize.mjs). */

type Part<T> = { data?: T[]; error?: string };
type Skill = {
  id: string;
  name: string;
  description: string;
  path: string;
  scope: "user" | "repo" | "system" | "admin";
  enabled: boolean;
  plugin: string | null;
  deletable: boolean;
};
type Connector = { name: string; enabled: boolean; transport: "stdio" | "http" | "gh"; login?: string | null };
type Customize = {
  skills: Part<Skill> & { errors?: { path: string; message: string }[] };
  plugins: Part<Plugin> & ConfigWrite;
  connectors: Part<Connector> & ConfigWrite;
};
type Section = "skills" | "plugins" | "connectors";

function readCustomize(data: Customize): Customize {
  for (const part of [data.skills, data.plugins, data.connectors]) {
    if (
      !part ||
      typeof part !== "object" ||
      Array.isArray(part) ||
      (part.data !== undefined && !Array.isArray(part.data))
    )
      throw unreadable("customize");
  }
  return data;
}

const SCOPE: Record<Skill["scope"], string> = {
  user: "Yours",
  repo: "This project",
  system: "Built in",
  admin: "Admin",
};
const message = (error: unknown) => errorText(error);
const folderOf = (path: string) => path.split("/").slice(0, -1).join("/") || "/";
const skillOrigin = (skill: Skill) =>
  skill.plugin
    ? `From plugin ${skill.plugin.split("@")[0]}`
    : skill.scope === "system"
      ? "Built in with Elpis"
      : skill.scope === "admin"
        ? "Managed by your system administrator"
        : "Protected skill";
const skillProtection = (skill: Skill) => `${folderOf(skill.path)}. This skill can be turned off instead.`;

// Keep only the last project's discovery in this window. A return visit can reuse an
// unfinished read, and a write that finishes while away can update the reopened page.
const empty: Customize = { skills: {}, plugins: {}, connectors: {} };
function discovery(cwd: string | null) {
  let snapshot = { data: empty, error: "" };
  let pending: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  const publish = (data: Customize, error = "") => {
    pending = null;
    snapshot = { data, error };
    if (!error && data.skills.data) updateSkillSuggestions(cwd, data.skills);
    listeners.forEach(listener => listener());
  };
  const load = () => {
    if (pending) return pending;
    if (snapshot.error) publish(snapshot.data);
    const read: Promise<void> = api<Customize>(`/customize${cwd ? `?cwd=${encodeURIComponent(cwd)}` : ""}`)
      .then(readCustomize)
      .then(data => {
        if (pending === read) publish(data);
      })
      .catch(cause => {
        if (pending === read) publish(snapshot.data, message(cause));
      });
    pending = read;
    return read;
  };
  return {
    cwd,
    get: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    load,
    reload: () => {
      pending = null; // A read started before the settings write cannot confirm it.
      return load();
    },
    publish,
  };
}
let lastProject: ReturnType<typeof discovery> | undefined;

type CustomizeProps = {
  cwd: string | null;
  onCreateSkill: () => void;
  onOpenSettings: () => void;
  onConnectGithub?: () => void;
};
export function CustomizeView(props: CustomizeProps) {
  return <ProjectCustomize key={props.cwd ?? ""} {...props} />;
}
function ProjectCustomize({ cwd, onCreateSkill, onOpenSettings, onConnectGithub }: CustomizeProps) {
  const [skillQuery, setSkillQuery] = useState("");
  const [section, setSection] = useState<Section>("skills");
  const [project] = useState(() => lastProject?.cwd === cwd ? lastProject : discovery(cwd));
  const { data, error: loadError } = useSyncExternalStore(project.subscribe, project.get, project.get);
  const { load, reload, publish: setData } = project;
  const [error, setError] = useState("");
  const [savingGithub, setSavingGithub] = useState(false);
  const [savingMcp, setSavingMcp] = useState<string | null>(null),
    [connectorErrors, setConnectorErrors] = useState<Record<string, string>>({});
  const mcpLock = useRef(false);
  const [deleting, setDeleting] = useState<Skill | null>(null);
  const [deleted, setDeleted] = useState<{ name: string; token: string } | null>(null),
    [savingSkill, setSavingSkill] = useState(false);
  const skillList = useRef<HTMLUListElement>(null),
    returnFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!deleted) return;
    const timer = window.setTimeout(() => setDeleted(null), 4000);
    return () => window.clearTimeout(timer);
  }, [deleted]);
  useEffect(() => {
    lastProject = project;
    void project.load();
  }, [project]);
  useEffect(() => {
    if (section !== "connectors") return;
    const refresh = () => {
      void load();
    };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [section, load]);
  const setGithub = async (enabled: boolean, connect = false) => {
    if (connect && !onConnectGithub) {
      setError("Connect GitHub in the Elpis desktop app.");
      return;
    }
    try {
      setSavingGithub(true);
      setError("");
      setData(readCustomize(await api<Customize>("/customize/github", { enabled, ...(cwd ? { cwd } : {}) })));
      if (connect) onConnectGithub?.();
    } catch (cause) {
      setError(message(cause));
    } finally {
      setSavingGithub(false);
    }
  };
  /** The switch flips as it is pressed and the engine catches up; a refused change puts it back and says why. */
  const [flipped, setFlipped] = useState<Record<string, boolean>>({});
  const setSkill = async (skill: Skill, enabled: boolean) => {
    setFlipped(previous => ({ ...previous, [skill.path]: enabled }));
    try {
      setError("");
      const { skills } = await api<Pick<Customize, "skills">>("/customize/skill", {
        path: skill.path,
        enabled,
        ...(cwd ? { cwd } : {}),
      });
      setData(readCustomize({ ...project.get().data, skills }));
    } catch (cause) {
      setError(message(cause));
    } finally {
      setFlipped(({ [skill.path]: _settled, ...rest }) => rest);
    }
  };
  const setMcp = async (connector: Connector, enabled: boolean) => {
    if (mcpLock.current) return;
    mcpLock.current = true;
    setSavingMcp(connector.name);
    setConnectorErrors(previous => ({ ...previous, [connector.name]: "" }));
    try {
      await api("/mcp", { action: "enable", name: connector.name, enabled, version: data.connectors.version });
    } catch (cause) {
      setConnectorErrors(previous => ({ ...previous, [connector.name]: message(cause) }));
    } finally {
      await reload();
      mcpLock.current = false;
      setSavingMcp(null);
    }
  };
  const changePlugin = async (change: PluginChange) => {
    const result = await api<Customize & { appsNeedingAuth: { name: string }[] }>("/customize/plugin", {
      ...change,
      ...(cwd ? { cwd } : {}),
    });
    setData(readCustomize(result));
    return result.appsNeedingAuth?.map(app => app.name) ?? [];
  };
  const requestDelete = (skill: Skill) => {
    if (!skill.deletable) return;
    returnFocus.current =
      skillList.current?.querySelector<HTMLElement>(`[data-skill-path="${CSS.escape(skill.path)}"]`) ?? null;
    setDeleting(skill);
  };
  const deleteSkill = async (skill: Skill) => {
    setSavingSkill(true);
    try {
      const result = await api<Customize & { deleted: { name: string; token: string } }>("/customize/skill/delete", {
        path: skill.path,
        ...(cwd ? { cwd } : {}),
      });
      setData(readCustomize(result));
      setDeleted(result.deleted);
    } finally {
      setSavingSkill(false);
    }
  };
  const undoDelete = async () => {
    if (!deleted || savingSkill) return;
    setSavingSkill(true);
    setError("");
    try {
      setData(
        readCustomize(await api<Customize>("/customize/skill/undo", { token: deleted.token, ...(cwd ? { cwd } : {}) })),
      );
      setDeleted(null);
    } catch (cause) {
      setError(message(cause));
    } finally {
      setSavingSkill(false);
    }
  };
  const openFolder = async (folder: string) => {
    const open = window.elpisDesktop?.openFolder;
    if (!open) {
      setError("Folders open in the Elpis desktop app.");
      return;
    }
    try {
      await open(folder);
    } catch (cause) {
      setError(message(cause));
    }
  };
  const skills = data.skills.data ?? [],
    plugins = data.plugins.data ?? [],
    connectors = data.connectors.data ?? [];
  const terms = skillQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const visibleSkills = !terms.length ? skills : skills.filter(skill => {
    const source = plugins.find(plugin => plugin.id === skill.plugin)?.name;
    const searchable = [skill.id, skill.name, skill.description, skill.plugin, source].join(" ").toLowerCase();
    return terms.every(term => searchable.includes(term));
  });
  const own = skills.find(skill => skill.scope === "user");

  const reading = data === empty && !loadError && <SettingsNotice>Reading what Elpis has…</SettingsNotice>;
  const content = (
    <div className="customize" aria-label="Customize">
      {error && <SettingsNotice tone="alert">{error}</SettingsNotice>}
      {deleted && (
        <div className="error-banner notice" role="status">
          <span>Deleted {deleted.name} ·</span>
          <Button variant="link" size="sm" disabled={savingSkill} onClick={() => void undoDelete()}>
            Undo
          </Button>
        </div>
      )}
      {loadError && (
        <SettingsNotice tone="alert">
          {loadError}
          <Button size="sm" variant="link" onClick={() => void load()}>Retry</Button>
        </SettingsNotice>
      )}
      {section === "skills" && (
        <section aria-label="Your skills">
          <div className="customize-title">
            <h2>Your skills</h2>
            <span className="customize-actions">
              {own && (
                <Button variant="ghost" size="sm" onClick={() => void openFolder(folderOf(folderOf(own.path)))}>
                  <FolderIcon />
                  Skills folder
                </Button>
              )}
              <Button size="sm" onClick={onCreateSkill}>
                <PlusIcon />
                Create skill
              </Button>
            </span>
          </div>
          <Input type="search" aria-label="Search skills" placeholder="Search skills" value={skillQuery}
            onChange={event => setSkillQuery(event.target.value)} />
          <p className="customize-note">
            Type <code>@</code> or <code>$</code> in a chat to choose an enabled skill.
          </p>
          {reading}
          {data.skills.error && <SettingsNotice tone="alert">{data.skills.error}</SettingsNotice>}
          {data !== empty && !data.skills.error && !skills.length && (
            <SettingsEmpty title="No skills yet">
              Create one, or add a folder with a SKILL.md to your skills folder.
            </SettingsEmpty>
          )}
          {terms.length > 0 && skills.length > 0 && !visibleSkills.length && (
            <SettingsNotice>No matching skills.</SettingsNotice>
          )}
          <ul ref={skillList} className="customize-list">
            {visibleSkills.map(skill => (
              <li
                key={skill.path}
                className="customize-item"
                tabIndex={0}
                data-skill-path={skill.path}
                title={skill.deletable ? skill.path : `${skillOrigin(skill)} · ${skillProtection(skill)}`}
                onKeyDown={event => {
                  if (event.key === "Delete" && event.target === event.currentTarget && !savingSkill && !event.repeat) {
                    event.preventDefault();
                    event.stopPropagation();
                    requestDelete(skill);
                  }
                }}
              >
                <span className="customize-text">
                  <span className="customize-name">
                    <FileRefLink target={{ path: skill.path }}>{skill.name}</FileRefLink>
                  </span>
                  {skill.description && <Description text={skill.description} />}
                </span>
                <span className="customize-controls">
                  {skill.deletable ? (
                    <span className="customize-badge">{SCOPE[skill.scope]}</span>
                  ) : (
                    skill.plugin ? (
                      <span className="customize-badge max-w-40 truncate" title={skill.plugin}>
                        {plugins.find(plugin => plugin.id === skill.plugin)?.name ?? skill.plugin.split("@")[0]}
                      </span>
                    ) : (
                      <Tooltip
                        content={skillOrigin(skill)}
                        detail={<span className="break-all">{skillProtection(skill)}</span>}
                      >
                        <span className="customize-badge">{SCOPE[skill.scope]}</span>
                      </Tooltip>
                    )
                  )}
                  <Switch
                    aria-label={`Use ${skill.name}`}
                    checked={flipped[skill.path] ?? skill.enabled}
                    onCheckedChange={enabled => void setSkill(skill, enabled)}
                  />
                  <span className="flex size-6 shrink-0 items-center justify-center">
                    {skill.deletable && (
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Delete ${skill.name}`}
                        title="Delete (Delete key)"
                        disabled={savingSkill}
                        onClick={() => requestDelete(skill)}
                      >
                        <Trash2 size={14} />
                      </Button>
                    )}
                  </span>
                </span>
              </li>
            ))}
          </ul>
          {(data.skills.errors?.length ?? 0) > 0 && (
            <Disclosure className="customize-errors">
              <DisclosureSummary>
                {data.skills.errors!.length} {data.skills.errors!.length === 1 ? "skill" : "skills"} could not be read
              </DisclosureSummary>
              <ul>
                {data.skills.errors!.map(item => (
                  <li key={item.path}>
                    <FileRefLink target={{ path: item.path }}>
                      <code>{item.path}</code>
                    </FileRefLink>{" "}
                    {item.message}
                  </li>
                ))}
              </ul>
            </Disclosure>
          )}
        </section>
      )}
      {section === "plugins" && (
        <section aria-label="Your plugins">
          {data.plugins.error && <SettingsNotice tone="alert">{data.plugins.error}</SettingsNotice>}
          <CustomizePlugins
            cwd={cwd}
            plugins={plugins}
            skills={skills}
            loaded={Array.isArray(data.plugins.data)}
            config={data.plugins}
            onChange={changePlugin}
            onReload={reload}
          />
          {reading}
        </section>
      )}
      {section === "connectors" && (
        <section aria-label="Your connectors">
          <div className="customize-title">
            <h2>Your connectors</h2>
            <span className="customize-actions">
              <Button size="icon-sm" variant="ghost" aria-label="Refresh connectors" onClick={() => void load()}>
                <RefreshCw />
              </Button>
              <Button size="sm" variant="outline" onClick={onOpenSettings}>
                <SettingsIcon />
                Manage connectors
              </Button>
            </span>
          </div>
          <p className="customize-note">Connectors give Elpis access to other apps and services.</p>
          {reading}
          {data.connectors.error && <SettingsNotice tone="alert">{data.connectors.error}</SettingsNotice>}
          {data !== empty && !data.connectors.error && !connectors.length && (
            <SettingsEmpty title="No connectors yet">Add an MCP server under Manage connectors.</SettingsEmpty>
          )}
          {savingMcp && <SettingsNotice>Saving connector changes…</SettingsNotice>}
          <ul className="customize-list">
            {connectors.map(connector => (
              <CustomizeRow
                key={`${connector.transport}:${connector.name}`}
                name={connector.name}
                description={
                  connector.transport === "gh"
                    ? connector.login
                      ? `Connected as ${connector.login}`
                      : "Not connected"
                    : connector.transport === "http"
                      ? "Remote server"
                      : "Local server"
                }
                error={connectorErrors[connector.name]}
                notice={
                  connector.transport !== "gh" && (!data.connectors.version || !data.connectors.write?.available)
                    ? "Reload Customize to read writable MCP settings."
                    : undefined
                }
              >
                {connector.transport === "gh" ? (
                  <>
                    {!connector.login && (
                      <Button size="sm" disabled={savingGithub} onClick={() => void setGithub(true, true)}>
                        Connect
                      </Button>
                    )}
                    <Switch
                      aria-label="Use GitHub"
                      checked={connector.enabled}
                      disabled={savingGithub}
                      onCheckedChange={enabled => void setGithub(enabled)}
                    />
                  </>
                ) : (
                  <Switch
                    aria-label={`Use ${connector.name}`}
                    checked={connector.enabled}
                    disabled={savingMcp !== null || !data.connectors.version || !data.connectors.write?.available}
                    onCheckedChange={enabled => void setMcp(connector, enabled)}
                  />
                )}
              </CustomizeRow>
            ))}
          </ul>
          <CustomizeApps />
        </section>
      )}
      <ConfirmDelete
        request={deleting}
        names={deleting ? [deleting.name] : []}
        noun="skill"
        description="Move this skill’s folder to Trash? You can undo for 4 seconds."
        finalFocus={() =>
          returnFocus.current?.isConnected
            ? returnFocus.current
            : skillList.current?.querySelector<HTMLElement>(".customize-item")
        }
        onDelete={deleteSkill}
        onClose={() => setDeleting(null)}
      >
        <p className="text-sm break-all">{deleting && folderOf(deleting.path)}</p>
      </ConfirmDelete>
    </div>
  );
  return (
    <>
      <div className="section-toolbar">
        <Segmented
          label="Customize"
          value={section}
          onChange={setSection}
          options={[
            { value: "skills", label: "Skills" },
            { value: "plugins", label: "Plugins" },
            { value: "connectors", label: "Connectors" },
          ]}
        />
      </div>
      <div className="page-scroll" key={section}>{content}</div>
    </>
  );
}
