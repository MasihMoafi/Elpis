import type { createNodeRouting } from "./create-node-routing.mts";
import type { createRunProgress } from "./create-run-progress.mts";
import { randomUUID } from "node:crypto";
import { BridgeError } from "../validate.mts";
import { canRetryMother, MOTHER_FALLBACK, MOTHER_ROUTE, type MotherRoute } from "../workflow-models.mts";
import type { WorkflowRecord, NodeInput, NodeOptions, RequestedRoute } from "./types.mts";

export function createMotherTurns({
  runNode,
  progress,
}: {
  runNode: ReturnType<typeof createNodeRouting>["runNode"];
  progress: ReturnType<typeof createRunProgress>["progress"];
}) {
  /** Older records can predate resolved defaults or pin a different model. Keep their selection intact. */
  const motherRoute = (record: WorkflowRecord, fallback: RequestedRoute) => {
    if (record.defaults?.motherUnavailable) throw new BridgeError(record.defaults.motherUnavailable, 409);
    const chosen = record.motherModel;
    const resolved = record.defaults?.mother;
    if (!chosen) return resolved ?? fallback;
    if (!chosen.provider && resolved?.model === chosen.model) return { ...chosen, provider: resolved.provider };
    return chosen;
  };

  const motherOf = (record: WorkflowRecord, route: MotherRoute) => {
    const mother = (record.mother ??= { id: "mother", title: "Mother agent", progress: [], decisions: [] });
    mother.decisions ??= [];
    mother.progress ??= [];
    return Object.assign(mother, {
      model: route.model,
      provider: route.provider ?? "",
      reasoningEffort: route.reasoningEffort ?? "low",
    });
  };

  /** A definitive provider failure can move an automatic turn to its one eligible Claude fallback. */
  async function askMother(
    record: WorkflowRecord,
    route: MotherRoute,
    instructions: string,
    input: NodeInput,
    options: NodeOptions,
  ) {
    const mother = motherOf(record, route);
    try {
      return await runNode(
        record,
        mother,
        { model: route.model, provider: route.provider },
        instructions,
        input,
        options,
      );
    } catch (error) {
      const primary = record.defaults?.mother;
      const fallback = record.defaults?.motherFallback;
      if (
        record.motherModel ||
        record.recovery?.model ||
        primary?.model !== MOTHER_ROUTE.model ||
        primary.provider !== MOTHER_ROUTE.provider ||
        route.model !== primary.model ||
        route.provider !== primary.provider ||
        fallback?.model !== MOTHER_FALLBACK.model ||
        fallback.provider !== MOTHER_FALLBACK.provider ||
        !canRetryMother(error, options.signal)
      )
        throw error;
      motherOf(record, fallback);
      progress(record, mother, {
        sessionUpdate: "agent_message_chunk",
        messageId: `route-${randomUUID()}`,
        content: {
          type: "text",
          text: `${primary.model} failed. Continuing with ${fallback.model} on the same subscription.`,
        },
      });
      return runNode(
        record,
        mother,
        { model: fallback.model, provider: fallback.provider },
        instructions,
        input,
        options,
      );
    }
  }
  return { motherRoute, motherOf, askMother };
}
