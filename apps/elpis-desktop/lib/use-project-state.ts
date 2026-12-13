import { useRef, useState } from "react";
import type { Thread } from "@/lib/api";
import type { Project } from "@/lib/projects";

export function useProjectState(selected: Thread | null) {
  const [cwd, setCwd] = useState("");
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState<string | null>(null);
  // Workflows and Love Spot use the last project; new chats start without one.
  // A folder opened from Codebase can be planned in without saving a sidebar project or changing defaults.
  const [workflowSelection, setWorkflowSelection] = useState<string | Project | null>(null);
  const [projectChats, setProjectChats] = useState<Record<string, string>>({});
  const projectChatsRef = useRef(projectChats),
    projectChatSave = useRef(Promise.resolve());
  const [projectMove, setProjectMove] = useState<Thread[] | null>(null);
  const [newProjectFor, setNewProjectFor] = useState<Thread[] | null>(null);
  const [nestTargets, setNestTargets] = useState<Thread[] | null>(null);
  const projectRequest = useRef(0);
  const [check, setProjectCheck] = useState<{ project: Project; ready: Promise<void>; error?: string } | null>(null);
  const [workflowChanging, setWorkflowChanging] = useState(false);
  const draftCheck = !selected && check?.project.id === projectId ? check : null;
  const projectChanging = !!draftCheck;
  const project = projects.find(item => item.id === projectId) ?? draftCheck?.project ?? null;
  const workflowProject = typeof workflowSelection === "string"
    ? projects.find(item => item.id === workflowSelection) ?? null : workflowSelection;
  const [projectEdit, setProjectEdit] = useState<Project | null | undefined>(undefined);
  return {
    cwd,
    setCwd,
    projects,
    setProjects,
    projectId,
    setProjectId,
    setWorkflowSelection,
    projectChats,
    setProjectChats,
    projectChatsRef,
    projectChatSave,
    projectMove,
    setProjectMove,
    newProjectFor,
    setNewProjectFor,
    nestTargets,
    setNestTargets,
    projectChanging,
    projectRequest,
    setProjectCheck,
    draftCheck,
    workflowChanging,
    setWorkflowChanging,
    project,
    workflowProject,
    projectEdit,
    setProjectEdit,
  };
}
