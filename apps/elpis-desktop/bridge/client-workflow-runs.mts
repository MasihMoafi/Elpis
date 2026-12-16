import type { DesktopClient } from "./client.mts";
import type { DesktopClientOptions } from "./client-options.mts";
import { createWorkflowRuns } from "./workflow-acp.mts";
import path from "node:path";
import { workflowDefaults, workflowModelRoutes, type MotherModel } from "./workflow-models.mts";
import { choices, motherCandidates } from "./mother-candidates.mts";
import { BridgeError } from "./validate.mts";
import { ClientState } from "./client-state.mts";
import { internal_rpc } from "./client-rpc.mts";
import { internal_releaseNode } from "./client-rewind.mts";
import { internal_workflowEnded } from "./client-workflows.mts";
import type { FinishedWorkflow } from "./client-workflows.mts";

type WorkflowRunSetup = {
  profileHome: string;
  workflowOptions: DesktopClientOptions["workflowOptions"];
  workflowEnv: NodeJS.ProcessEnv;
};

/** The client's workflow engine: its store, its sessions and the model routes it may use. */
export function createClientWorkflowRuns(
  client: DesktopClient,
  state: () => ClientState,
  { profileHome, workflowOptions, workflowEnv }: WorkflowRunSetup,
) {
  return (createWorkflowRuns as (options: Record<string, unknown>) => ReturnType<typeof createWorkflowRuns>)({
    stateDir: path.join(profileHome, "desktop-workflows"),
    onSession: (_record: unknown, _task: unknown, id: string) => {
      state().known.add(id);
      return () => void internal_releaseNode.call(client, state(), id);
    },
    onEnd: (record: FinishedWorkflow) => internal_workflowEnded.call(client, state(), record),
    observeThread: (id: unknown) => client.readThreadMetadata(id),
    listThreadDescendants: (options: Parameters<DesktopClient["listThreads"]>[0]) => client.listThreads(options),
    modelRoutes: async () => {
      const [catalog, providers, policy] = await Promise.all([
        client.models(),
        client.providers(),
        internal_rpc(client, state(), "configRequirements/read", {}).catch(() => null),
      ]);
      // Unknown managed policy cannot authorize a different connection.
      return policy === null
        ? []
        : workflowModelRoutes(
            catalog.data ?? [],
            providers,
            policy.requirements as Parameters<typeof workflowModelRoutes>[2],
          );
    },
    modelDefaults: async (explicitMother?: MotherModel, requireMother = false) => {
      // Keep children's catalogue defaults even if a separate policy or subscription read times out.
      let child: ReturnType<typeof workflowDefaults>["child"] = null;
      const catalog = client.models().then(list => {
        child = workflowDefaults(list.data ?? []).child;
        return list;
      });
      const resolve = async () => {
        const options = await choices(client, catalog);
        const { primary, fallback } = await motherCandidates(client, explicitMother, options);
        return { child, mother: primary, motherFallback: fallback ?? null };
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          resolve(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new BridgeError("Checking the Mother model timed out. Reconnect and try again.", 504)),
              15000,
            );
          }),
        ]);
      } catch (error) {
        if (explicitMother || requireMother || !(error instanceof BridgeError) || ![409, 504].includes(error.status))
          throw error;
        return { child, mother: null, motherFallback: null, motherUnavailable: error.message };
      } finally {
        clearTimeout(timer);
      }
    },
    ...workflowOptions,
    env: workflowEnv,
  });
}
