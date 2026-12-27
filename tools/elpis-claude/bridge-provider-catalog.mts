import { wireObject } from "./bridge-wire.mts";
import type { ClaudeWindow, AgyBucket, AgyGroup, RateLimit, ProviderAgent, Catalog } from "./bridge-types.mts";
import { isSignedOut, SIGNED_OUT_MESSAGE } from "./anthropic-signout.mts";
import { ClaudeAccounts } from "./claude-accounts.mts";
import { execFile } from "node:child_process";
import { hasCreditKey } from "./openai-credits-key.mts";
import { existsSync } from "node:fs";
import { redactSecrets } from "./log-redaction.mts";
export function createProviderCatalog({ HOME, STATE_DIR, CLAUDE, ADAPTER, claudeAccounts, log }: {
    HOME: string;
    STATE_DIR: string;
    CLAUDE: string;
    ADAPTER: string;
    claudeAccounts: ClaudeAccounts;
    log(text: string): void;
}) {
    const CATALOG = `${STATE_DIR}/catalog.json`;
    // Elpis's own sign-out of the Claude subscription (anthropic-signout.mts), read whenever it matters, so
    // the terminal and the desktop follow it at once. While it is on, Claude's models, usage and turns are
    // gone from Elpis; Claude Code's own login (~/.claude) is never touched.
    const rejectedTokens = new Map<string, { token: string; until: number }>();
    const claudeSignedOut = () => isSignedOut(STATE_DIR);
    const claudeUnavailable = () => {
        const rejected = rejectedTokens.get(claudeAccounts.activeId());
        return !!(rejected && rejected.until > Date.now() && rejected.token === claudeAccounts.credentials()?.accessToken);
    };
    const rejectClaudeAccount = () => {
        const token = claudeAccounts.credentials()?.accessToken;
        if (token) rejectedTokens.set(claudeAccounts.activeId(), { token, until: Date.now() + 60_000 });
    };
    // The subscriptions Elpis reaches through ACP, each by a model-id prefix. Antigravity (Gemini on
    // the Google sign-in) runs through agy-acp.mts and is offered only when `agy` is installed.
    const AGY_BIN = process.env.AGY_BIN ?? `${HOME}/.local/bin/agy`;
    const AGY_CATALOG = CATALOG.replace(/catalog\.json$/, "catalog-agy.json");
    const AGENTS: [
        ProviderAgent,
        ...ProviderAgent[]
    ] = [
        { key: "claude", speaker: "Claude", prefix: "claude/", label: "Claude subscription", description: "Claude Code on your Pro/Max plan", adapter: ADAPTER, get env() { return { CLAUDE_CODE_EXECUTABLE: CLAUDE, ...claudeAccounts.environment() }; }, catalogFile: CATALOG, signedOut: () => claudeSignedOut() || claudeUnavailable(), limits: () => (claudeSignedOut() ? Promise.resolve([]) : claudeLimitsCached().then((one) => [one])) },
        {
            key: "openai-credits", prefix: "openai-credits/", speaker: "OpenAI", label: "OpenAI API credits",
            description: "Elpis using the OpenAI API", adapter: new URL("./openai-credits-acp.mts", import.meta.url).pathname,
            env: {}, available: hasCreditKey, catalogFile: CATALOG.replace(/catalog\.json$/, "catalog-openai-credits.json"), limits: async () => [],
        },
        ...(!process.env.ELPIS_NO_AGY && existsSync(AGY_BIN)
            ? [{
                key: "agy",
                speaker: "Gemini",
                prefix: "agy/",
                label: "Antigravity",
                description: "Antigravity, your Google sign-in",
                adapter: new URL("./agy-acp.mts", import.meta.url).pathname,
                env: { AGY_BIN, AGY_CATALOG_FILE: AGY_CATALOG },
                catalogFile: AGY_CATALOG,
                limits: () => agyLimitsCached(),
            }]
            : []),
    ];
    const agentOf = (model: unknown) => (typeof model === "string" ? AGENTS.find((a) => model.startsWith(a.prefix)) : undefined);
    // Whether a model (or agent) is one Elpis has signed out of, and the error that refuses its turn.
    const signedOutModel = (model: unknown) => agentOf(model)?.signedOut?.() === true;
    const refuseSignedOut = (agent: ProviderAgent | undefined) => { if (agent?.signedOut?.())
        throw Object.assign(new Error(claudeUnavailable() ? "The Claude account is unavailable. Check its account access in Models & accounts, or choose another model." : SIGNED_OUT_MESSAGE), { signedOut: true }); };
    // A dropped or timed-out connection is no error to show: the chat retries on its own (any message retries at once).
    const RECONNECT_MS = Number(process.env.ELPIS_RECONNECT_MS) || 180000;
    const CONNECTION_ERROR_RE = /connection(?: error| reset| refused| closed| lost| terminated)?|timed? ?out|timeout|ECONN|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|EPIPE|ERR_STREAM_DESTROYED|socket hang up|fetch failed|network|premature close|other side closed|stream ended before the response completed|bad gateway|service unavailable|gateway timeout|\b(?:502|503|504)\b|ACP adapter exited|acp closed|^closed$/i;
    const NON_CONNECTION_ERROR_RE = /\b(?:400|401|403|404|422|429)\b|rate[-_ ]?limit|usage limit|quota|unauthorized|forbidden|invalid[_ ]api[_ ]key|invalid[_ ]request|authentication|sign(?:ed)? out|permission|reading claude context files timed out/i;
    const connectionDropped = (e: {
        signedOut?: boolean;
        message?: string;
    } | null | undefined) => {
        if (e?.signedOut) return false;
        const msg = typeof e?.message === "string" ? e.message.trim() : "";
        return Boolean(msg) && CONNECTION_ERROR_RE.test(msg) && !NON_CONNECTION_ERROR_RE.test(msg);
    };
    const RECONNECT_NOTE = `Connection lost. Retrying in ${RECONNECT_MS >= 60000 ? `${RECONNECT_MS / 60000} minutes` : `${RECONNECT_MS / 1000} seconds`}; send a message to retry now.`;
    const acpErrorMessage = (e: {
        signedOut?: boolean;
        message?: string;
        data?: { details?: unknown } | null;
    } | null | undefined, agent = AGENTS[0]) => {
        const message = typeof e?.message === "string" ? e.message.trim() : "";
        const data = e?.data;
        const detail = wireObject(data) && typeof data.details === "string" ? data.details.trim() : "";
        const generic = !message || /^(?:[^:\n]+ \(ACP\) error:\s*)?internal error\.?$/i.test(message);
        const raw = generic && detail ? detail : message;
        if (agent.key === "claude" && /account (?:can't|cannot) receive replies|portal\.anthropic\.com\/verify|(?:account|organization).{0,60}(?:disabled|suspended|banned)/i.test(raw))
            rejectClaudeAccount();
        if (e?.signedOut) return e.message;
        if (connectionDropped(e)) return RECONNECT_NOTE;
        const cleaned = redactSecrets(raw)
            .replace(/^[^:\n]+ \(ACP\) error:\s*/i, "")
            .replace(/\s+Is it installed at\s+\S+\??/gi, "")
            .trim();
        if (!cleaned || /^\{[\s\S]*\}$/.test(cleaned) || /ACP adapter exited|acp closed|^closed$/i.test(cleaned)) {
            return `${agent.speaker} could not finish this reply. Try again.`;
        }
        return cleaned;
    };
    async function readJson(path: string): Promise<Catalog | null> { try {
        const { readFile } = await import("node:fs/promises");
        return JSON.parse(await readFile(path, "utf8")) as Catalog;
    }
    catch {
        return null;
    } }
    async function claudeLimits() {
        const creds = claudeAccounts.credentials();
        if (!creds?.accessToken)
            throw new Error("Sign in to the selected Claude account in Models & accounts.");
        const r = await fetch(process.env.ELPIS_CLAUDE_USAGE_URL ?? "https://api.anthropic.com/api/oauth/usage", {
            headers: { Authorization: `Bearer ${creds.accessToken}`, "anthropic-beta": "oauth-2025-04-20", Accept: "application/json" },
            signal: AbortSignal.timeout(15000),
        });
        if (r.status === 403) rejectClaudeAccount();
        if (!r.ok)
            throw new Error(`Claude usage request failed (HTTP ${r.status})`);
        const u = await r.json() as {
            five_hour?: ClaudeWindow | null;
            seven_day?: ClaudeWindow | null;
        };
        const win = (w: ClaudeWindow | null | undefined, mins: number) => w ? { usedPercent: Math.round(w.utilization ?? 0), windowDurationMins: mins, resetsAt: w.resets_at ? Math.floor(Date.parse(w.resets_at) / 1000) : null } : null;
        return { limitId: "claude", limitName: "Claude", normalModelSlug: null, primary: win(u.five_hour, 300), secondary: win(u.seven_day, 10080), credits: null, individualLimit: null, spendControlReached: null, planType: null, rateLimitReachedType: null };
    }
    // Antigravity's own /usage answer: each model group has a 5-hour and a weekly limit.
    async function agyLimits() {
        const out = await new Promise<string>((resolve, reject) => execFile(AGY_BIN, ["--print", "/usage", "--output-format", "json"], { cwd: HOME, timeout: 30000 }, (err, stdout) => (err ? reject(err) : resolve(stdout))));
        const groups = (JSON.parse(out) as {
            command?: {
                data?: {
                    groups?: AgyGroup[];
                };
            };
        }).command?.data?.groups ?? [];
        const win = (b: AgyBucket | undefined, mins: number) => b ? { usedPercent: Math.round((1 - (b.remaining_fraction ?? 1)) * 100), windowDurationMins: mins, resetsAt: b.reset_time ? Math.floor(Date.parse(b.reset_time) / 1000) : null } : null;
        return groups.map((g) => ({
            limitId: `antigravity-${g.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`, limitName: `Antigravity ${g.name}`, normalModelSlug: null,
            primary: win(g.buckets?.find((b) => b.window === "5h"), 300), secondary: win(g.buckets?.find((b) => b.window === "weekly"), 10080),
            credits: null, individualLimit: null, spendControlReached: null, planType: null, rateLimitReachedType: null,
        }));
    }
    // Anthropic refuses (HTTP 429) when asked after every turn, so each subscription is asked at
    // most once a minute, and its last answer stays when a request fails.
    function everyMinute<T>(fetchLimits: () => Promise<T>, what: string) {
        const c: {
            at: number;
            value: T | null;
            inFlight: Promise<T> | null;
        } = { at: 0, value: null, inFlight: null };
        return () => {
            if (Date.now() - c.at < 60000)
                return c.value ? Promise.resolve(c.value) : Promise.reject(new Error(`${what} unavailable (retrying in a minute)`));
            c.inFlight ??= fetchLimits()
                .then((v) => { c.value = v; return v; })
                .catch((e) => { if (c.value)
                return c.value; throw e; })
                .finally(() => { c.at = Date.now(); c.inFlight = null; });
            return c.inFlight;
        };
    }
    const claudeLimitCaches = new Map<string, () => Promise<RateLimit>>();
    const claudeLimitsCached = () => {
        const id = claudeAccounts.activeId();
        let cache = claudeLimitCaches.get(id);
        if (!cache) {
            cache = everyMinute(claudeLimits, "Claude usage");
            claudeLimitCaches.set(id, cache);
        }
        return cache();
    };
    const agyLimitsCached = everyMinute(agyLimits, "Antigravity usage");
    // The TUI applies a resumed or started thread's collaboration mode after its model, so a bridged
    // chat must name its own model there too, or the engine's default replaces it on screen.
    function nameModel(result: {
        thread: object;
        collaborationMode?: {
            settings?: object;
        } | null;
    }, model: string, effort: string | null | undefined, serviceTier?: string | null) {
        const tierPatch = serviceTier ? { serviceTier } : {};
        Object.assign(result, { model, reasoningEffort: effort ?? null, ...tierPatch });
        Object.assign(result.thread, { model, reasoningEffort: effort ?? null, ...tierPatch });
        const settings = result.collaborationMode?.settings;
        if (settings)
            Object.assign(settings, { model, reasoning_effort: effort ?? null });
    }
    let agyActive = false;
    // A subscription's limits as account/rateLimits/updated notifications, so /usage has them as soon
    // as its chat opens or a turn ends.
    function announceLimits(agent: ProviderAgent | undefined, send: (method: string, params: {
        rateLimits: RateLimit;
    }) => void) {
        if (agent?.key === "agy")
            agyActive = true;
        agent?.limits().then((all) => {
            for (const rateLimits of all) {
                log(`${rateLimits.limitName} limits: 5h ${rateLimits.primary?.usedPercent}% week ${rateLimits.secondary?.usedPercent}%`);
                send("account/rateLimits/updated", { rateLimits });
            }
        }).catch((e) => log(`${agent.key} limits: ${e.message}`));
    }
    // /usage reads every account's limits at once, but the engine only knows OpenAI's, so a Claude
    // chat showed the GPT plan. Each subscription answers within 5 s or is left out; without a
    // ChatGPT sign-in the engine refuses, and the subscriptions' limits answer instead.
    async function addSubscriptionLimits(answer: {
        result?: Record<string, unknown> | null;
        error?: unknown;
    }, activeProviders?: ReadonlySet<string>) {
        if (activeProviders?.has("agy"))
            agyActive = true;
        const within = (limits: Promise<RateLimit[]>) => Promise.race([limits, new Promise<RateLimit[]>((resolve) => setTimeout(resolve, 5000, []))]).catch(() => []);
        const active = AGENTS.filter((agent) => agent.key !== "agy" || agyActive);
        const limits = (await Promise.all(active.map((agent) => within(agent.limits())))).flat();
        if (!limits.length)
            return;
        const byId = Object.fromEntries(limits.map((one) => [one.limitId, one]));
        if (answer.result)
            answer.result.rateLimitsByLimitId = { ...(wireObject(answer.result.rateLimitsByLimitId) ? answer.result.rateLimitsByLimitId : {}), ...byId };
        else {
            delete answer.error;
            answer.result = { rateLimits: limits[0] as RateLimit, rateLimitsByLimitId: byId };
        }
    }
    return { AGENTS, agentOf, signedOutModel, refuseSignedOut, acpErrorMessage, RECONNECT_MS, connectionDropped, RECONNECT_NOTE, readJson, nameModel, announceLimits, addSubscriptionLimits, claudeSignedOut };
}
