"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { api, unconfirmedDelivery } from "@/lib/api";
import { hasGoalText } from "@/lib/goal-objective.mts";
import { openRef } from "@/lib/files-pane";
import { isAudioPath } from "@/lib/audio-path.mts";
import { errorText } from "@/lib/error-text.mts";

// thread/contextFiles/list and /set return the refreshed sources, including rows sharing one admission setting.
type ContextFile = {
  name: string;
  path: string;
  group: "sessionContinuity" | "durableMemory" | "instructions" | "skills";
  estimatedTokens: number;
  included: boolean;
  reason: string;
  selectable: boolean;
  exists?: boolean;
};
type Sources = {
  files: ContextFile[];
  goal?: { objective: string; status: string } | null | undefined;
  writable?: boolean | undefined;
  note?: string | undefined;
};
const groups = [
  ["sessionContinuity", "SESSION CONTINUITY"],
  ["durableMemory", "DURABLE MEMORY"],
  ["instructions", "INSTRUCTIONS"],
  ["skills", "SKILLS"],
] as const;
const tokens = (count: number) => (count >= 1000 ? `${(count / 1000).toFixed(1).replace(/\.0$/, "")}k` : String(count));
export type ContextSaveIssue<T> = { message: string; confirmedBy?: (current: T) => boolean };

/** A fresh read can settle a missing reply. It cannot revoke an explicit refusal. */
export function contextSaveIssue<T>(cause: unknown, confirmedBy: (current: T) => boolean): ContextSaveIssue<T> {
  const message = errorText(cause);
  return unconfirmedDelivery(cause) || (cause instanceof DOMException && cause.name === "TimeoutError")
    ? { message, confirmedBy }
    : { message };
}

/** A disconnected bridge must not lock the controls. A timed-out save is unconfirmed and is never replayed. */
export async function contextRequest<T>(endpoint: string, { signal, change }: { signal?: AbortSignal; change?: object } = {}): Promise<T> {
  const controller = new AbortController(),
    cancel = () => controller.abort();
  signal?.addEventListener("abort", cancel, { once: true });
  if (signal?.aborted) cancel();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      api<T>(endpoint, change, controller.signal, { deduplicate: change !== undefined }),
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new DOMException(change
            ? "Could not confirm the change. Check the current setting before trying again."
            : "Reading context took too long. Try again.", "TimeoutError"));
        }, 10000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}
function sourcesOf(value: unknown): Sources {
  const result = value as Partial<Sources> | null;
  if (
    !Array.isArray(result?.files) ||
    !result.files.every(
      file =>
        file &&
        typeof file.name === "string" &&
        typeof file.path === "string" &&
        groups.some(([group]) => group === file.group) &&
        Number.isFinite(file.estimatedTokens) &&
        file.estimatedTokens >= 0 &&
        typeof file.included === "boolean" &&
        typeof file.selectable === "boolean" &&
        typeof file.reason === "string",
    )
  ) {
    throw new Error("Context files unavailable. Update and restart Elpis, then retry.");
  }
  if (result.goal != null && (typeof result.goal.objective !== "string" || typeof result.goal.status !== "string"))
    throw new Error("Goal unavailable. Retry context files.");
  return {
    files: result.files,
    goal: result.goal,
    writable: result.writable,
    note: typeof result.note === "string" ? result.note : undefined,
  };
}

/** Mounted only while this chat's Ledger is open; refresh also sees changes made in the terminal. */
export function ContextFiles({
  threadId,
  onOpenFile,
  onReady,
  surface,
}: {
  threadId: string;
  onOpenFile: () => void;
  onReady?: () => void;
  surface: "panel" | "popup";
}) {
  const [sources, setSources] = useState<Sources | null>(null),
    [error, setError] = useState("");
  const [saveIssue, setSaveIssue] = useState<ContextSaveIssue<Sources> | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [edit, setEdit] = useState<{ original: string; draft: string; error: string } | null>(null);
  const request = useRef(0),
    writing = useRef(false),
    reading = useRef(false);
  const readController = useRef<AbortController | null>(null);
  const base = `/threads/${encodeURIComponent(threadId)}`;
  const endpoint = `${base}/session-context${surface === "popup" ? "?scope=portable" : ""}`;
  const refresh = useCallback(async () => {
    if (writing.current || reading.current) return;
    reading.current = true;
    const controller = new AbortController();
    readController.current = controller;
    const sequence = ++request.current;
    try {
      const value = sourcesOf(await contextRequest<unknown>(endpoint, { signal: controller.signal }));
      if (sequence === request.current) {
        setSources(value);
        setSaveIssue(issue => issue?.confirmedBy?.(value) ? null : issue);
        setError("");
      }
    } catch (cause) {
      if (sequence === request.current) setError(errorText(cause));
    } finally {
      if (readController.current === controller) {
        readController.current = null;
        reading.current = false;
      }
    }
  }, [endpoint]);
  useEffect(() => {
    if (sources || error) onReady?.();
  }, [sources, error, onReady]);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, 3000);
    const changed = (event: Event) => {
      if ((event as CustomEvent<{ threadId: string }>).detail?.threadId === threadId) void refresh();
    };
    window.addEventListener("elpis:goal-updated", changed);
    return () => {
      clearInterval(timer);
      window.removeEventListener("elpis:goal-updated", changed);
      request.current++;
      readController.current?.abort();
      readController.current = null;
      reading.current = false;
    };
  }, [refresh, threadId]);
  const write = async (marker: string, send: () => Promise<Sources>, onError: (cause: unknown) => void) => {
    if (writing.current) return false;
    writing.current = true;
    setSaving(marker);
    setError("");
    setSaveIssue(null);
    const sequence = ++request.current;
    try {
      const value = await send();
      if (sequence === request.current) {
        setSources(value);
        return true;
      }
    } catch (cause) {
      if (sequence === request.current) onError(cause);
    } finally {
      writing.current = false;
      if (sequence === request.current) setSaving(null);
    }
    return false;
  };
  const writeAndRefresh = (
    marker: string, path: string, change: object, confirmedBy: (current: Sources) => boolean,
  ) => {
    let accepted = false;
    return write(marker, async () => {
      await contextRequest(path, { change });
      accepted = true;
      const current = sourcesOf(await contextRequest(endpoint));
      if (!confirmedBy(current)) throw new Error("Waiting for the updated setting.");
      return current;
    }, cause => setSaveIssue(accepted
      ? { message: errorText(cause), confirmedBy }
      : contextSaveIssue(cause, confirmedBy)));
  };
  const save = (file: ContextFile, included: boolean) => {
    if (!file.selectable) return;
    return writeAndRefresh(file.path, `${base}/context-files`, { path: file.path, included },
      current => current.files.some(row => row.path === file.path && row.included === included));
  };
  const open = (file: ContextFile) => {
    if (openRef({ path: file.path }, { onError: setError })) {
      if (!isAudioPath(file.path)) onOpenFile();
    } else setError("Open a project folder to view this file.");
  };
  const changeGoal = (action: { clear: true } | { status: "active" | "paused" }) =>
    writeAndRefresh("goal", `${base}/goal`, action,
      current => "clear" in action ? current.goal === null : current.goal?.status === action.status);
  const objective = edit && hasGoalText(edit.draft) ? edit.draft.trim() : "";
  const latest = sources?.goal?.objective;
  const changed = edit && latest !== edit.original;
  const confirmed = changed && latest === objective;
  const canSave = edit && objective && objective !== edit.original && !changed &&
    saving === null && sources?.writable !== false;
  const saveEdit = async () => {
    if (!sources || !edit || !canSave) return;
    setEdit({ ...edit, error: "" });
    const saved = await write(
      "goal",
      async () => {
        const { goal } = await contextRequest<Pick<Sources, "goal">>(`${base}/goal`, {
          change: { edit: { objective, expectedObjective: edit.original } },
        });
        if (!goal || goal.objective !== objective) throw new Error("Could not confirm the edited goal. Try again.");
        return { ...sources, goal };
      },
      cause => setEdit({ ...edit, error: errorText(cause) }),
    );
    if (saved) {
      setEdit(null);
      window.dispatchEvent(new CustomEvent("elpis:goal-updated", { detail: { threadId } }));
    }
  };
  return (
    <div className="context-files" aria-label="Context files" aria-busy={saving !== null}>
      {!sources && !error && (
        <p className="context-ledger-note" role="status">
          Loading context files…
        </p>
      )}
      {(error || saveIssue) && (
        <div className="context-files-error">
          <p role="alert">{saveIssue?.message || error}</p>
          <Button size="sm" variant="ghost" disabled={saving !== null} onClick={() => {
            setSaveIssue(null);
            void refresh();
          }}>
            Retry context files
          </Button>
        </div>
      )}
      {sources && (surface === "panel" || sources.goal) && (
        <section aria-label="Goal">
          <h3 className="context-files-heading">GOAL</h3>
          {edit ? (
            <div className="flex flex-col gap-2">
              <Textarea
                autoFocus
                dir="auto"
                aria-label="Goal objective"
                className="max-h-64 resize-y"
                value={edit.draft}
                readOnly={saving === "goal"}
                onChange={event => setEdit({ ...edit, draft: event.target.value, error: "" })}
                onKeyDown={event => {
                  if (event.nativeEvent.isComposing || saving === "goal") return;
                  if (event.key === "Escape") {
                    event.stopPropagation();
                    setEdit(null);
                  } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
                    event.preventDefault();
                    event.stopPropagation();
                    void saveEdit();
                  }
                }}
              />
              {confirmed ? (
                <p role="status">This draft matches the saved goal.</p>
              ) : changed && latest ? (
                <>
                  <p role="alert">The goal changed elsewhere. Review the latest version before saving your draft.</p>
                  <p dir="auto" className="context-goal-objective select-text whitespace-pre-wrap">{latest}</p>
                  {sources.writable !== false && (
                    <Button size="sm" variant="outline" onClick={() => setEdit({ ...edit, original: latest, error: "" })}>
                      Keep my draft
                    </Button>
                  )}
                </>
              ) : changed ? (
                <p role="alert">The goal was cleared. Copy your draft before cancelling.</p>
              ) : sources.writable === false ? (
                <p role="alert">This chat is now read-only. Copy your draft before cancelling.</p>
              ) : edit.error ? (
                <p role="alert">{edit.error}</p>
              ) : !objective ? (
                <p className="context-file-meta">Enter a goal to save.</p>
              ) : null}
              <div className="context-goal-actions">
                <span className="context-file-meta">{sources.goal?.status.replaceAll("_", " ")}</span>
                <Button size="sm" variant="ghost" disabled={saving === "goal"} onClick={() => setEdit(null)}>
                  {confirmed ? "Done" : "Cancel"}
                </Button>
                <Button size="sm" disabled={!canSave} onClick={() => void saveEdit()}>
                  {saving === "goal" ? "Saving…" : "Save"}
                </Button>
              </div>
            </div>
          ) : sources.goal ? (
            <>
              <p dir="auto" className="context-goal-objective select-text whitespace-pre-wrap">{sources.goal.objective}</p>
              <div className="context-goal-actions">
                <span className="context-file-meta">{sources.goal.status.replaceAll("_", " ")}</span>
                {surface === "panel" && sources.writable !== false && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={saving !== null}
                    onClick={() => {
                      const original = sources.goal?.objective;
                      if (original) setEdit({ original, draft: original, error: "" });
                    }}
                  >
                    Edit goal
                  </Button>
                )}
                {["active", "paused", "blocked", "usageLimited", "usage_limited"].includes(sources.goal.status) && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={saving !== null || sources.writable === false}
                    onClick={() => void changeGoal({ status: sources.goal?.status === "active" ? "paused" : "active" })}
                  >
                    {sources.goal.status === "active" ? "Pause goal" : "Resume goal"}
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={saving !== null || sources.writable === false}
                  onClick={() => void changeGoal({ clear: true })}
                >
                  Clear goal
                </Button>
              </div>
            </>
          ) : (
            <p className="context-file-meta">No goal set.</p>
          )}
        </section>
      )}
      {sources?.files.length === 0 && <p className="context-ledger-note">No portable context is available.</p>}
      {sources && sources.writable !== false && sources.files.some(file => file.selectable && file.included) && (
        <p className="context-ledger-note">Excluding a file can reduce prompt cache reuse on the next turn.</p>
      )}
      {sources?.note && (
        <p className="context-ledger-note" role="status">
          {sources.note}
        </p>
      )}
      {groups.map(([group, label]) => {
        const rows = sources?.files.filter(file => file.group === group && !(group === "sessionContinuity" && file.name === "ES.md" && !file.included)) ?? [];
        if (!rows.length) return null;
        return (
          <section key={group} aria-label={label}>
            <h3 className="context-files-heading">{label}</h3>
            <ul>
              {rows.map(file => (
                <li key={file.path} data-context-path={file.path} data-included={file.included} title={file.reason}>
                  <Switch
                    size="sm"
                    aria-label={`Include ${file.name}`}
                    title={file.reason}
                    checked={file.included}
                    disabled={!file.selectable || saving !== null || sources?.writable === false}
                    onCheckedChange={included => void save(file, included)}
                  />
                  <div className="context-file-detail">
                    {file.exists === false ? (
                      <span className="context-file-name">{file.name}</span>
                    ) : (
                      <Button
                        variant="link"
                        size="content"
                        data-slot="file-name-link"
                        type="button"
                        className="context-file-name"
                        title={file.path}
                        aria-label={`Open ${file.name}`}
                        onClick={() => open(file)}
                      >
                        <bdi>{file.name}</bdi>
                      </Button>
                    )}
                    <div className="context-file-meta">
                      {file.exists === false ? (
                        <span>Not created yet</span>
                      ) : (
                        <>
                          <span>≈{tokens(file.estimatedTokens)} est. tokens</span>
                          <span className="context-file-state">
                            {saving === file.path
                              ? "Saving…"
                              : file.included ? "INCLUDED" : "EXCLUDED"}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
