import { ProjectDialog } from "@/components/project-picker";
import type { useProjectState } from "@/lib/use-project-state";
import type { useSidebarThreads } from "@/lib/use-sidebar-threads";
import type { createProjectActions } from "@/lib/project-actions";

type Props = {
  projectState: ReturnType<typeof useProjectState>;
  model: ReturnType<typeof useSidebarThreads>;
  actions: ReturnType<typeof createProjectActions>;
  children: React.ReactNode;
};

export function WorkspaceOrganizationDialogs({
  projectState,
  model,
  actions,
  children,
}: Props) {
  const {
    projects,
    projectEdit,
    setProjectEdit,
    cwd,
    newProjectFor,
    setNewProjectFor,
  } = projectState;
  const { ordinaryThreads } = model;
  const { saveProjectFromChats, saveProject } = actions;
  return (
    <>
      <ProjectDialog
        projects={projects}
        editing={projectEdit}
        previewName={projectState.previewName}
        folders={projectEdit !== undefined ? [cwd, ...ordinaryThreads.map(thread => thread.cwd ?? "")] : []}
        {...(newProjectFor
          ? {
              description: `${newProjectFor.length} chats will move into this project. Their working folders stay as they are.`,
            }
          : {})}
        onClose={() => {
          setProjectEdit(undefined);
          setNewProjectFor(null);
        }}
        onSave={newProjectFor ? saveProjectFromChats : saveProject}
      />
      {children}
    </>
  );
}
