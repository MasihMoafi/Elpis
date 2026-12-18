import { bridgedProviderOf } from "../lib/bridged-models.mts";

type UsageWindow = { usedPercent?: number | null; resetsAt?: number | null };
type Credits = { hasCredits?: boolean | null; unlimited?: boolean | null } | null;
type Usage = ({ primary?: UsageWindow | null; secondary?: UsageWindow | null; credits?: Credits } | null)[];
type Provider = {
  state?: string;
  signedOut?: boolean;
  auth?: { state?: string; method?: string | null };
  usage?: Usage;
};
export type CatalogModel = {
  model: string;
  isDefault?: boolean;
  supportedReasoningEfforts?: { reasoningEffort: string }[];
  defaultReasoningEffort?: string | null;
};

/** Workflow routes use the model prefix (agy), while provider status uses the account ID (gemini). */
export function workflowRoute(model: string = "", provider: string = "") {
  return {
    model,
    provider: bridgedProviderOf(model)?.prefix.slice(0, -1) || provider || "openai",
  };
}
const providerName = (provider: string) =>
  provider === "claude" ? "Claude" : provider === "agy" ? "Antigravity" : provider === "openai" ? "ChatGPT" : provider;

/** What he does next, for whom the model was chosen: a workflow's agent is resumed, an automation simply runs again. */
const another = (whom: "agent" | "automation") =>
  whom === "agent" ? "choose another model for this agent and resume" : "choose another model for this automation";

/** Agents stay on their selected subscription (E17). Show recovery options in the chat and run record
 * when quota runs out. `resetsAt` is in seconds when available. `during` indicates a limit reached mid-run.
 * Automations use the same message (E26). */
export function quotaStopLine(
  route: { model: string; provider: string },
  during: boolean,
  resetsAt?: number | null,
  whom: "agent" | "automation" = "agent",
) {
  const credits = route.provider === "openai-credits";
  const name = credits ? "OpenAI credits" : providerName(route.provider);
  const until = resetsAt
    ? ` until ${new Date(resetsAt * 1000).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`
    : "";
  const why = during
    ? `stopped because the ${name} usage limit was reached during its work`
    : `did not run because the ${name} usage limit is reached${until}`;
  const action = credits ? "check your OpenAI credit balance and usage limits" : "wait for the reset";
  return `${route.model || name} on ${name} ${why}; ${action}, or ${another(whom)}.`;
}
/** The line for a chosen model the current model list no longer has (or never had): nothing runs on another model. */
export function unlistedModelLine(route: { model: string; provider: string }, whom: "agent" | "automation" = "agent") {
  const name = providerName(route.provider);
  return `${route.model} on ${name} did not run because it is not in the current model list; ${another(whom)}.`;
}
/** The line for an automation's run that could not read the model list because Elpis had no connection to its runtime
 * for `minutes`: the model was never judged. Without a model it names the automation. */
export function unconnectedLine(route: { model: string; provider: string } | null, minutes: number) {
  const who = route ? `${route.model} on ${providerName(route.provider)}` : "This automation";
  return `${who} did not run because Elpis could not connect to its runtime within ${minutes} minutes; press Run now to try again.`;
}
export function quotaFailure(error: unknown) {
  const details = error as { errorKind?: string; message?: string } | null | undefined;
  return (
    /^(usage_limit_reached|rate_limit_error|quota_exceeded|insufficient_quota)$/.test(details?.errorKind ?? "") ||
    /\b(?:hit|reached|exceeded|exhausted)\s+(?:your\s+|the\s+)?(?:weekly|monthly|daily|usage|plan|credit)\s+(?:usage\s+)?(?:limit|quota)\b/i.test(
      details?.message ?? "",
    ) ||
    /(?:weekly|monthly|daily|usage|plan|credit).{0,60}(?:limit|quota).{0,40}(?:reach|exceed|exhaust)|(?:rate[_ -]?limit|quota)[_ -]?(?:error|exceeded|exhausted|reached)|too many requests/i.test(
      details?.message ?? "",
    )
  );
}
export function workflowModelRoutes(
  models: CatalogModel[],
  providers: { openai?: Provider; claude?: Provider; gemini?: Provider },
  requirements?: { modelProvider?: string } | null,
) {
  const now = Date.now() / 1000;
  // The engine reports credits alongside each limit. Block a full window only when credits also run out (E17).
  const blocking = (usage: Usage | undefined) =>
    usage?.some(limit => limit?.credits?.hasCredits || limit?.credits?.unlimited)
      ? []
      : (usage ?? []).flatMap(limit =>
          [limit?.primary, limit?.secondary].filter(
            (window): window is UsageWindow =>
              window != null &&
              (window.usedPercent ?? 0) >= 100 &&
              (window.resetsAt === null || window.resetsAt === undefined || window.resetsAt > now),
          ),
        );
  const subscriptions = [
    {
      id: "openai",
      connected: providers.openai?.auth?.state === "signedIn" && providers.openai.auth.method === "ChatGPT",
      usage: providers.openai?.usage,
    },
    {
      id: "claude",
      connected: ["connected", "available"].includes(providers.claude?.state ?? "") && !providers.claude?.signedOut,
      usage: providers.claude?.usage,
    },
    {
      id: "agy",
      connected: ["connected", "available"].includes(providers.gemini?.state ?? ""),
      usage: providers.gemini?.usage,
    },
  ];
  return subscriptions.flatMap(subscription => {
    if (!subscription.connected || (requirements?.modelProvider && requirements.modelProvider !== subscription.id))
      return [];
    const listed = models
      .filter(item => workflowRoute(item.model).provider === subscription.id)
      .sort((a, b) => Number(!!b.isDefault) - Number(!!a.isDefault));
    const full = blocking(subscription.usage),
      // When it can be used again: the last of its full windows to reset, if each says when.
      resetsAt = full.every(window => typeof window.resetsAt === "number")
        ? Math.max(...full.map(window => window.resetsAt as number))
        : null;
    return listed.map(item => ({
      model: item.model,
      provider: subscription.id,
      exhausted: full.length > 0,
      ...(full.length
        ? { reason: `${providerName(subscription.id)} usage limit reached`, ...(resetsAt ? { resetsAt } : {}) }
        : {}),
      efforts: item.supportedReasoningEfforts?.map(option => option.reasoningEffort).filter(Boolean),
      defaultEffort: item.defaultReasoningEffort,
    }));
  });
}

/** The Mother uses Opus at medium effort and falls back to Sonnet at low effort on the same Claude subscription. */
export const MOTHER_ROUTE = { model: "claude/opus", provider: "claude", reasoningEffort: "medium" };
export const MOTHER_FALLBACK = { model: "claude/sonnet", provider: "claude", reasoningEffort: "low" };

export type MotherModel = { model: string; provider?: string; reasoningEffort?: string };
export type MotherRoute = MotherModel & { provider: string };
export type MotherIntent = { kind: "automatic" } | { kind: "selected"; route: MotherRoute };
export type Candidates = { primary: MotherRoute; fallback?: MotherRoute };
export type Eligible = MotherRoute & { exhausted?: boolean };

/** An explicit choice never inherits a fallback. Only approved Claude defaults may be automatic. */
export function resolveMother(
  intent: MotherIntent,
  eligible: readonly Eligible[],
  policy?: { available: boolean; modelProvider?: string | null },
): Candidates | { blocked: "policy" | "quota" | "unavailable" } {
  const wanted = intent.kind === "selected" ? [intent.route] : [MOTHER_ROUTE, MOTHER_FALLBACK];
  if (policy && (!policy.available || (policy.modelProvider && policy.modelProvider !== wanted[0]!.provider)))
    return { blocked: "policy" };
  const matches = (route: MotherRoute) =>
    eligible.find(item => item.model === route.model && item.provider === route.provider);
  const [primary, fallback] = wanted.filter(route => {
    const listed = matches(route);
    return listed && !listed.exhausted;
  });
  if (!primary) return { blocked: wanted.some(route => matches(route)?.exhausted) ? "quota" : "unavailable" };
  return fallback ? { primary, fallback } : { primary };
}

/** A second provider turn is safe only after a definite refusal or provider failure. */
export function canRetryMother(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted || !error || typeof error !== "object" || quotaFailure(error)) return false;
  const { name, message, status, errorKind, code } = error as {
    name?: string; message?: string; status?: number; errorKind?: string; code?: string;
  };
  if (name === "AbortError" || name === "TimeoutError" || [401, 403, 408, 429, 499, 504].includes(status ?? 0)) return false;
  if (typeof message !== "string" || code !== undefined) return false;
  const failure = message.replace(/^(?:Mother agent|Elpis could not plan): /, "");
  if (errorKind === "server_error") return failure === "Overloaded";
  // provider_error also wraps uncertain delivery. Accept only the known complete failure messages.
  if (errorKind && errorKind !== "provider_error") return false;
  return /^Claude \(ACP\) error: Internal error\.?$/i.test(failure) ||
    /^(?:Mother agent|Claude) does not offer the model (?:claude\/)?opus\.?$/i.test(failure);
}

/** Explicit agent choices take precedence over catalogue defaults. Children use the smallest
 * non-Argon Gemini model listed by Antigravity at medium effort. The Mother uses MOTHER_ROUTE
 * or MOTHER_FALLBACK when listed. A null default preserves the run's earlier choice. */
export function workflowDefaults(catalog: { model?: unknown }[] = []) {
  const ids = catalog.map(item => item?.model).filter((id): id is string => typeof id === "string");
  const size = (id: string) => (/lite|nano/i.test(id) ? 0 : /flash/i.test(id) ? 1 : 2);
  const gemini = ids.filter(id => /^agy\/gemini-/i.test(id) && !/argon/i.test(id) && size(id) < 2);
  const smallest = Math.min(...gemini.map(size)),
    family = gemini.filter(id => size(id) === smallest);
  const child = family.find(id => /-medium$/.test(id)) ?? family[0] ?? null;
  const routes = resolveMother({ kind: "automatic" }, ids.map(id => workflowRoute(id)));
  return {
    child: child ? { model: child, provider: "agy" } : null,
    mother: "blocked" in routes ? null : routes.primary,
    motherFallback: "blocked" in routes ? null : routes.fallback ?? null,
  };
}
