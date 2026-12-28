import type { Control } from "@/lib/composer-display";
import { BranchIcon, FolderIcon, FullAccessIcon, MicIcon, ModelsIcon, PlanIcon, PlusIcon, SendIcon, StopIcon } from "@/components/elpis-icons";
import { ContextRingIcon } from "@/components/context-usage";
import { featureIcons } from "@/components/elpis-features";
import { EffortIcon, ModelLogo } from "@/components/model-picker";
import { EnvironmentIcon } from "@/components/project-picker";
import { VoiceIcon } from "@/components/voice";
import { FastIcon, PERMISSION_MODES, type PermissionMode } from "@/components/composer-controls";

// These are the toolbar's own symbols, including controls currently hidden by the user.
// The checkbox indicator is separate and stays on the trailing edge.
const symbols = {
  add: PlusIcon, plan: PlanIcon, permissions: FullAccessIcon, model: ModelsIcon,
  effort: EffortIcon, fast: FastIcon, voice: VoiceIcon, dictation: MicIcon, stop: StopIcon, send: SendIcon,
  environment: EnvironmentIcon, project: FolderIcon, branch: BranchIcon, ...featureIcons,
} satisfies Record<Exclude<Control, "context">, React.ElementType>;

export type ControlIdentity = {
  model?: string | undefined;
  permission?: PermissionMode | undefined;
  worktree?: boolean | undefined;
};

export function ComposerMenuIcon({ control, model, permission, worktree }: ControlIdentity & { control: Control }) {
  function symbol() {
    if (control === "context") return <ContextRingIcon pct={0} />;
    if (control === "model" && model) return <ModelLogo model={model} fallback />;
    const Icon = control === "permissions" && permission
      ? (PERMISSION_MODES.find(choice => choice.id === permission) ?? PERMISSION_MODES[0]).Icon
      : control === "environment" && worktree ? BranchIcon : symbols[control];
    return <Icon size={16} />;
  }
  return <span aria-hidden="true" data-control-symbol={control}>{symbol()}</span>;
}
