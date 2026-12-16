import type { Dispatch, RefObject, SetStateAction } from "react";
import { chooseProject, message, projectAt } from "@/components/project-picker";
import { api, title, type Thread } from "@/lib/api";
import {
  chatSelectionRoots,
  chatSubtree,
  putChatsUnder,
  sidebarParents,
  writeGroups,
  type ChatGroups,
} from "@/lib/chat-groups";
import { recordChatStep } from "@/lib/chat-undo";
import { errorText } from "@/lib/error-text.mts";
import { appStorage, saveProjectChats, saveProjects, type Project } from "@/lib/projects";
import type { useConversationList } from "@/lib/use-conversation-list";
import type { useProjectState } from "@/lib/use-project-state";
import type { useRuntimeState } from "@/lib/use-runtime-state";
import type { useChatGroups } from "@/lib/use-sidebar-state";
import type { View } from "@/lib/workspace-types";

type Setter<T> = Dispatch<SetStateAction<T>>;
type Ref<T> = RefObject<T>;
type Placement = {
  opened: Record<string, boolean>;
  section: string;
  project: string | undefined;
  group: string | undefined;
};
type ProjectInputs = {
  projectState: ReturnType<typeof useProjectState>;
  conversations: ReturnType<typeof useConversationList>;
  runtime: ReturnType<typeof useRuntimeState>;
  chatGroupsRef: ReturnType<typeof useChatGroups>["chatGroupsRef"];
  commitGroups: ReturnType<typeof useChatGroups>["commitGroups"];
  getNativeParents: () => Readonly<Record<string, string | null | undefined>>;
  placementReveal: (
    target: string,
    state: ChatGroups,
    memberships: Record<string, string>,
    moved: string[],
  ) => Placement;
  revealPlacement: (paths: Placement[]) => void;
  setMarked: Setter<string[]>;
  viewRef: Ref<View>;
  selected: Thread | null;
  openNewChat: (draftKey?: string) => void;
  setError: Setter<string>;
};

export function createProjectActions({
  projectState,
  conversations,
  runtime,
  chatGroupsRef,
  commitGroups,
  getNativeParents,
  placementReveal,
  revealPlacement,
  setMarked,
  viewRef,
  selected,
  openNewChat,
  setError,
}: ProjectInputs) {
  const {
    projects,
    setProjects,
    projectId,
    setProjectId,
    setCwd,
    projectChatsRef,
    projectChatSave,
    setProjectChats,
    newProjectFor,
    setNewProjectFor,
    projectRequest,
    setProjectCheck,
    setWorkflowChanging,
    setWorkflowProjectId,
    setProjectEdit,
  } = projectState;
  const { patchThread, threadsRef } = conversations;
  const { ready, connected } = runtime;
  function commitPlacement(groups: ChatGroups, roots: string[], parentId?: string, next = projectChatsRef.current) {
    const reveals = parentId
      ? [placementReveal(parentId, groups, next, roots)]
      : roots.map(root => placementReveal(root, groups, next, []));
    const revealGroups = new Set(reveals.map(reveal => reveal.group));
    if (groups.collapsed.some(id => revealGroups.has(id)))
      groups = { ...groups, collapsed: groups.collapsed.filter(id => !revealGroups.has(id)) };
    if (!writeGroups(groups, appStorage())) return false;
    commitGroups(groups);
    if (next !== projectChatsRef.current) {
      projectChatsRef.current = next;
      setProjectChats(next);
    }
    setMarked([]);
    revealPlacement(reveals);
    return true;
  }
  function assignProject(
    threadIds: string | string[],
    destination: string | null | undefined,
    parentId?: string,
    arrangeGroups?: (state: ChatGroups, roots: string[]) => ChatGroups,
  ): Promise<void> {
    const saved = projectChatSave.current
      .catch(() => {})
      .then(async () => {
        const nativeParents = getNativeParents();
        const requested = typeof threadIds === "string" ? [threadIds] : threadIds;
        const currentParents = sidebarParents(Object.keys(nativeParents), chatGroupsRef.current, nativeParents);
        const roots = chatSelectionRoots(requested, currentParents),
          ids = new Set(chatSubtree(roots, currentParents));
        const previous = projectChatsRef.current,
          next = { ...previous };
        if (destination !== undefined)
          for (const id of ids) {
            if (destination) next[id] = destination;
            else delete next[id];
          }
        if (parentId && (!Object.hasOwn(nativeParents, parentId) || ids.has(parentId)))
          throw Error("A chat cannot be put under itself or one of its descendants.");
        // Preview the destination in the sidebar. Keep the committed ref for undo and queued moves.
        if (destination !== undefined) {
          setProjectChats(next);
          await saveProjectChats(next);
        }
        const state = chatGroupsRef.current;
        const latestParents = sidebarParents(Object.keys(nativeParents), state, nativeParents);
        if (parentId && chatSubtree(roots, latestParents).includes(parentId)) {
          if (destination !== undefined) await saveProjectChats(previous);
          throw Error("A chat cannot be put under one of its descendants.");
        }
        let groups = putChatsUnder(
          state,
          parentId ? roots : roots.filter(id => !!latestParents[id]),
          parentId ?? null,
          nativeParents,
        );
        if (arrangeGroups) groups = arrangeGroups(groups, roots);
        if (!commitPlacement(groups, roots, parentId, next)) {
          if (destination !== undefined) await saveProjectChats(previous);
          throw Error("Could not save chat placement on this device.");
        }
      })
      .catch(cause => {
        setProjectChats(projectChatsRef.current);
        throw cause;
      });
    projectChatSave.current = saved;
    return saved;
  }
  /** Record changes to the parent or project as one move. Skip pure reorders. */
  async function moveChats(
    threadIds: string[],
    destination: string | null | undefined,
    parentId?: string,
    drop?: { orderOnly: boolean; arrangeGroups: (state: ChatGroups, roots: string[]) => ChatGroups },
  ) {
    const arrangeGroups = drop?.arrangeGroups;
    // A reorder changes only the local order. Commit it in the drop event, even during a project save.
    if (drop?.orderOnly) {
      const groups = drop.arrangeGroups(chatGroupsRef.current, threadIds);
      if (!commitPlacement(groups, threadIds, parentId)) throw Error("Could not save chat placement on this device.");
      return;
    }
    await projectChatSave.current.catch(() => {});
    const nativeParents = getNativeParents();
    const parents = sidebarParents(Object.keys(nativeParents), chatGroupsRef.current, nativeParents);
    const before = chatSelectionRoots(threadIds, parents).map(id => ({
      id,
      project: projectChatsRef.current[id] ?? null,
      parent: parents[id] ?? null,
    }));
    await assignProject(threadIds, destination, parentId, arrangeGroups);
    const changedProject = destination !== undefined && before.some(item => item.project !== destination);
    if (!changedProject && before.every(item => item.parent === (parentId ?? null))) return;
    const name = (id: string | null) => projects.find(item => item.id === id)?.name ?? "a project";
    const chat = before.length === 1 ? threadsRef.current.find(item => item.id === before[0]!.id) : undefined;
    const what = chat ? `“${title(chat)}”` : `${before.length} chats`;
    const parent = parentId && threadsRef.current.find(item => item.id === parentId);
    const label = parentId
      ? `moved ${what} under ${parent ? `“${title(parent)}”` : "another chat"}`
      : destination
        ? `moved ${what} to ${name(destination)}`
        : changedProject
          ? `moved ${what} out of ${name(before[0]!.project)}`
          : `moved ${what} to the top level`;
    recordChatStep({
      kind: "move",
      label,
      undo: () => putBack(before),
      redo: () => assignProject(threadIds, destination, parentId, arrangeGroups),
    });
  }
  async function putBack(places: { id: string; project: string | null; parent: string | null }[]) {
    const together = new Map<string, typeof places>();
    for (const place of places) {
      const key = JSON.stringify([place.project, place.parent]);
      together.set(key, [...(together.get(key) ?? []), place]);
    }
    for (const group of together.values())
      await assignProject(
        group.map(place => place.id),
        group[0]!.project,
        group[0]!.parent ?? undefined,
      );
  }
  async function selectProject(next: Project | null) {
    const workflow = viewRef.current === "canvas";
    const revision = ++projectRequest.current;
    const adding = next && !projects.some(item => item.id === next.id);
    async function confirmProject() {
      if (adding && next) {
        // The native chooser or project dialog has already checked this folder.
        await saveProjects([...projects, next], next.id);
        setProjects(current => current.some(item => item.id === next.id) ? current : [...current, next]);
      } else {
        if (next && window.elpisDesktop?.resolveFolder) await window.elpisDesktop.resolveFolder(next.cwd);
        if (revision === projectRequest.current) await saveProjects(projects, next?.id ?? null);
      }
      if (revision === projectRequest.current) {
        projectState.setPlanningFolder(null);
        setWorkflowProjectId(next?.id ?? null);
      }
    }
    const ready = confirmProject();
    const check = !workflow && next ? { project: next, ready } : null;
    setWorkflowChanging(workflow);
    if (!workflow) {
      setProjectId(next?.id ?? null);
      setCwd(next?.cwd ?? "");
      setProjectCheck(check);
      openNewChat(next ? `new-${next.id}` : "new");
    }
    try {
      await ready;
      if (check) setProjectCheck(current => current === check ? null : current);
    } catch (cause) {
      if (check) {
        const retry = adding ? "Choose the same folder again to retry." : "Choose the project again to retry.";
        const error = `${message(cause).replace(/[.]$/, "")}. ${retry}`;
        setProjectCheck(current => current === check ? { ...check, error } : current);
      } else if (revision === projectRequest.current) {
        if (workflow) throw cause;
        setError(errorText(cause));
      }
    } finally {
      if (revision === projectRequest.current) setWorkflowChanging(false);
    }
  }
  async function saveProject(next: Project) {
    if (!projects.some(item => item.id === next.id)) return selectProject(next);
    const updated = projects.map(item => item.id === next.id ? next : item);
    await saveProjects(updated, projectId);
    setProjects(updated);
    if (projectId === next.id) setCwd(next.cwd);
  }
  function newProjectFrom(chats: Thread[]) {
    setNewProjectFor(chats);
    setProjectEdit(null);
  }
  async function saveProjectFromChats(next: Project) {
    const updated = [...projects, next];
    await saveProjects(updated, projectId);
    try {
      await assignProject(
        (newProjectFor ?? []).map(chat => chat.id),
        next.id,
      );
    } catch (cause) {
      await saveProjects(projects, projectId);
      throw cause;
    }
    setProjects(updated);
    setNewProjectFor(null);
  }
  /** "Add new project" in the sidebar and the project menu: one click opens the native folder chooser, as in the ChatGPT app.
   * A browser has no chooser, so it asks for the path instead. */
  /** Workflows' own folder choice (Transcribe images): the project that has it, or a new one named after it. */
  async function workIn(folder: string) {
    await selectProject(projectAt(projects, folder));
  }
  async function addProject() {
    try {
      const pending = projectState.draftCheck?.project;
      const chosen = await chooseProject(pending ? [...projects, pending] : projects);
      if (chosen === undefined) setProjectEdit(null);
      else if (chosen) await selectProject(chosen);
    } catch (e) {
      setError(errorText(e));
    }
  }
  /** Moves the open chat to a project's folder (A26): its next turns run there; earlier turns keep theirs. */
  async function moveChat(target: Project | null) {
    if (!ready || !connected || !selected || !target) return;
    const { cwd: moved } = await api<{ cwd: string }>(`/threads/${encodeURIComponent(selected.id)}/folder`, {
      cwd: target.cwd,
    });
    patchThread(selected.id, { cwd: moved });
  }
  /** The chip's "Choose folder…": the native chooser, then the move; cancelling moves nothing. */
  async function moveChatToFolder() {
    try {
      const chosen = await chooseProject(projects);
      if (chosen) await moveChat(chosen);
    } catch (e) {
      setError(errorText(e));
    }
  }
  /** Forgets the project; its folder and chats stay as they are. */
  async function removeProject(item: Project) {
    const updated = projects.filter(other => other.id !== item.id),
      current = projectId === item.id ? null : projectId;
    try {
      await saveProjects(updated, current);
      setProjects(updated);
      if (!current) {
        setProjectId(null);
        setCwd("");
      }
    } catch (e) {
      setError(errorText(e));
    }
  }
  return {
    assignProject,
    moveChats,
    selectProject,
    saveProject,
    newProjectFrom,
    saveProjectFromChats,
    workIn,
    addProject,
    moveChat,
    moveChatToFolder,
    removeProject,
  };
}
