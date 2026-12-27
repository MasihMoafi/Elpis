import { ensureProviderHistory } from "./bridge-history.mts";
import type { Dependencies } from './bridge-turn-types.mts';
import type { Acp } from "./bridge-acp.mts";
import type { BridgeError, ClaudeTurnRequest, ProviderAgent, ProviderTurn } from "./bridge-types.mts";
export async function prepareProviderSession({ bindSessionUsage, log, SUBAGENT_TOOLS, SUBAGENTS_DISABLED, mcpServersFor, acpServersFrom, loadStore, storeChain, updateStore, refuseSignedOut, smartPruneProxy, threadCwd, threadSeen, threadPolicy, smartPrune, sessions, threadMcp, threadEnvironment, claudeModel, claudeEffort, claudeServiceTier, materializedProviders, sessionModel, MODE_NAMES, claudeModeOf, sandboxOf, sessionMode, devChars, ensureAcp, catalogFor, dropThreadSession, engineCall, elpisInstructions, subagentsAllowed, pendingMirrors, priorTranscript, threadId, req, followup, agent, accountId, turnState, cwd }: Pick<Dependencies, "bindSessionUsage" | "log" | "SUBAGENT_TOOLS" | "SUBAGENTS_DISABLED" | "mcpServersFor" | "acpServersFrom" | "loadStore" | "storeChain" | "updateStore" | "refuseSignedOut" | "smartPruneProxy" | "threadCwd" | "threadSeen" | "threadPolicy" | "smartPrune" | "sessions" | "threadMcp" | "threadEnvironment" | "claudeModel" | "claudeEffort" | "claudeServiceTier" | "materializedProviders" | "sessionModel" | "MODE_NAMES" | "claudeModeOf" | "accessModeOf" | "sandboxOf" | "sessionMode" | "devChars" | "ensureAcp" | "catalogFor" | "dropThreadSession" | "engineCall" | "elpisInstructions" | "subagentsAllowed" | "pendingMirrors" | "priorTranscript"> & {
    threadId: string;
    req: ClaudeTurnRequest;
    followup: boolean;
    agent: ProviderAgent;
    accountId: string | null;
    turnState: ProviderTurn;
    cwd: string;
}) {
    await pendingMirrors.get(threadId);
    const carrier = threadSeen.get(threadId);
    // Keep an explicit switch across a failed history read and reconnect. The
    // session ID still belongs to the old provider until the new session opens.
    const model = claudeModel.get(threadId);
    if (model && !followup && !carrier?.ephemeral) {
        const effort = claudeEffort.get(threadId) ?? null;
        const serviceTier = claudeServiceTier.get(threadId) ?? null;
        await updateStore(st => { st[threadId] = { ...st[threadId], model, effort, ...(serviceTier !== null ? { serviceTier } : {}) }; });
    }
    if (!carrier?.ephemeral && carrier?.historyMode === "paginated" && !materializedProviders.has(threadId)) {
        await ensureProviderHistory(engineCall, threadId);
        materializedProviders.add(threadId);
    }
    if (agent.available?.() === false) throw new Error(`Configure ${agent.label} before sending a message in this chat.`);
    refuseSignedOut(agent);
    let live = sessions.get(threadId);
    if (!followup && live && (live.agent !== agent.key || (live.accountId ?? null) !== accountId)) {
        dropThreadSession(threadId);
        live = undefined;
    }
    const acp = followup ? req.acp as Acp : await ensureAcp(agent);
    turnState.acp = acp;
    // The engine's confirmed policy only: the TUI puts its own choice on every turn/start,
    // also one the engine has not accepted yet, or refused.
    const policy = threadPolicy.get(threadId) ?? "on-request";
    const ask = policy !== "never";
    const mode = ask ? "ask" : "full";
    const sandbox = sandboxOf(threadId);
    const appServers = acpServersFrom(threadMcp.get(threadId), threadId);
    const managed = appServers.some(server => server.name === 'elpis_mother');
    const environment: Record<string, string> = managed ? { ...threadEnvironment.get(threadId), GH_TOKEN: '', GITHUB_TOKEN: '' } : {};
    const managedMain = managed && environment.ELPIS_MOTHER_ROLE === 'orchestrator';
    const subagents = !managedMain && await subagentsAllowed(cwd);
    let sessionId = null;
    let freshSession = false;
    let history = "";
    // Smart Prune on: Claude's requests go through the proxy (`smartPruneProxy`).
    const prune = agent.key === "claude" && smartPrune.get(threadId) === true;
    // Capture admitted context at the turn boundary. Changed instructions (including an empty
    // selection), approval mode, Subagents or Smart Prune reload the native conversation.
    // Nothing reloads an in-flight turn; a changed agent starts afresh.
    const instructions = [await elpisInstructions(threadId, req.params.collaborationMode?.settings?.developer_instructions), ...(!subagents ? [SUBAGENTS_DISABLED] : [])].filter(Boolean).join("\n\n");
    // MCP servers are fixed when a session is created, so changed app servers reload it.
    const mcp = JSON.stringify(appServers);
    const environmentKey = JSON.stringify(environment);
    const want = claudeModel.get(threadId)?.slice(agent.prefix.length);
    const wantMode = managedMain ? "bypassPermissions" : claudeModeOf(threadId, agent.key, ask);
    const wantEffort = claudeEffort.get(threadId) ?? null;
    const wantServiceTier = agent.key === "openai-credits" ? (claudeServiceTier.get(threadId) ?? null) : null;
    let applied: { model?: string | null; mode?: string | null; effort?: string | null } | null = null;
    if (followup)
        sessionId = req.sessionId as string;
    else if (live && (live.accountId ?? null) === accountId && live.mode === mode && live.sandbox === sandbox && live.subagents === subagents && live.agent === agent.key && live.prune === prune && live.instructions === instructions && (live.mcp ?? "[]") === mcp && (live.environment ?? '{}') === environmentKey)
        sessionId = live.id;
    else {
        const cwd = threadCwd.get(threadId) ?? process.cwd();
        const proxy = prune ? await smartPruneProxy(threadId) : null;
        const browser = appServers.some((s) => s.name === "elpis_browser");
        const options = { ...(ask && { settingSources: ["project", "local"] }), ...(browser && { allowedTools: ["mcp__elpis_browser"] }), ...(managedMain && { tools: [] }), ...(!subagents && { disallowedTools: SUBAGENT_TOOLS }), ...((managed || proxy) && { env: { ...environment, ...(proxy && { ANTHROPIC_BASE_URL: proxy, NO_PROXY: [process.env.NO_PROXY, "127.0.0.1", "localhost"].filter(Boolean).join(",") }) } }) };
        const _meta = {
            systemPrompt: { append: instructions },
            elpis: {
                sandbox,
                ...(want ? { initialModel: want } : {}),
                initialMode: wantMode,
                ...(wantEffort ? { initialEffort: wantEffort } : {}),
                ...(wantServiceTier ? { initialServiceTier: wantServiceTier } : {}),
            },
            claudeCode: { options, emitRawSDKMessages: [{ type: "system", subtype: "init" }] },
        };
        devChars.set(threadId, instructions.length);
        log(`Elpis instructions for ${agent.speaker}: ${instructions.length} chars`);
        await storeChain();
        const store = await loadStore();
        const helper = !!store._delegations?.[threadId] || !!store[threadId]?.parentThreadId;
        const mcpServers = [...(managedMain ? [] : mcpServersFor(subagents, threadId, helper ? null : cwd, !helper)), ...appServers];
        // A session belongs to one agent; a chat that switched agent starts a fresh one, seeded below.
        const sameAccount = agent.key !== "claude" || (store[threadId]?.claudeAccountId ?? "default") === accountId;
        const sameAgent = (store[threadId]?.agent ?? "claude") === agent.key && sameAccount;
        const saved = (live && live.agent === agent.key && (live.accountId ?? null) === accountId ? live.id : null) ?? (sameAgent ? store[threadId]?.session ?? Object.values(store[threadId]?.sessions ?? {})[0] : null);
        if (saved) {
            acp.loading.add(saved);
            try {
                await acp.call("session/load", { sessionId: saved, cwd, mcpServers, _meta });
                sessionId = saved;
                log(`session ${saved} reloaded for thread ${threadId} (subagents ${subagents ? "on" : "off"})`);
            }
            catch (e) {
                log(`session reload failed: ${(e as BridgeError).message ?? JSON.stringify(e)}`);
            }
            acp.loading.delete(saved);
        }
        if (!sessionId) {
            history = await priorTranscript(threadId);
            const created = await acp.call("session/new", { cwd, mcpServers, _meta });
            sessionId = created.sessionId;
            freshSession = true;
            applied = created._meta?.elpisApplied ?? null;
            if (applied?.model && want && applied.model === want) sessionModel.set(sessionId, want);
            if (applied?.mode && applied.mode === wantMode) sessionMode.set(sessionId, wantMode);
            log(`session ${sessionId} for thread ${threadId} in ${cwd} (${ask ? "Elpis asks" : "full access"}, policy ${policy}, subagents ${subagents ? "on" : "off"})`);
        }
        live = { id: sessionId, mode, sandbox, subagents, agent: agent.key, accountId, prune, instructions, mcp, environment: environmentKey };
        sessions.set(threadId, live);
        if (turnState.creditSnapshot?.sessionId !== sessionId) delete turnState.creditSnapshot;
        bindSessionUsage(threadId, freshSession ? undefined : store[threadId]);
        const sid = sessionId;
        updateStore((st) => { st[threadId] = { ...st[threadId], session: sid, mode, agent: agent.key, ...(agent.key === "claude" && { claudeAccountId: accountId }) }; });
    }
    if (!followup) {
        if (want && sessionModel.get(sessionId) !== want) {
            await acp.call("session/set_config_option", { sessionId, configId: "model", value: want });
            sessionModel.set(sessionId, want);
            log(`session ${sessionId} model -> ${want}`);
        }
        // The router has no built-in tools at all (tools: [] above); Plan mode would only block its routing tools.
        if (sessionMode.get(sessionId) !== wantMode) {
            await acp.call("session/set_mode", { sessionId, modeId: wantMode })
                .then(() => { sessionMode.set(sessionId, wantMode); log(`session ${sessionId} mode -> ${wantMode}`); })
                .catch(async (e) => {
                log(`mode ${wantMode}: ${e.message ?? JSON.stringify(e)}`);
                // A refused Bypass changes nothing the user sees: Full Access answers every question.
                if (wantMode === "bypassPermissions")
                    return;
                const allowed = (await catalogFor(agent)).modes;
                const why = allowed && !allowed.includes(wantMode) ? `${agent.speaker}'s own settings turn it off` : (e.message ?? "it refused");
                const kept = (MODE_NAMES as Record<string, string>)[sessionMode.get(sessionId) as string];
                throw new Error(`${agent.speaker} did not switch to ${MODE_NAMES[wantMode] ?? wantMode}: ${why}. ${kept ? `It stays in ${kept}.` : "Its mode is unchanged."} The turn was not started.`);
            });
        }
        const effort = claudeEffort.get(threadId);
        const alreadyAppliedEffort = freshSession && applied?.effort === (effort ?? null);
        const known = (await catalogFor(agent)).efforts[want as string];
        if (effort && !alreadyAppliedEffort && (!known || known.levels.some((l) => l.reasoningEffort === effort) || (agent.key === "openai-credits" && effort === "default")))
            await acp.call("session/set_config_option", { sessionId, configId: "effort", value: effort }).catch((e) => log(`effort ${effort}: ${e.message}`));
        if (agent.key === "openai-credits") {
            const serviceTier = claudeServiceTier.get(threadId);
            if (serviceTier)
                await acp.call("session/set_config_option", { sessionId, configId: "service_tier", value: serviceTier }).catch((e) => log(`service_tier ${serviceTier}: ${e.message}`));
        }
    }
    turnState.sessionId = sessionId;
    return { acp, sessionId, history, ask, subagents, policy };
}
