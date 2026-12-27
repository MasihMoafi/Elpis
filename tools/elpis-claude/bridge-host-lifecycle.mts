import type { BridgeClient, BridgeContext } from "./bridge-types.mts";
import { createBridgeServer, stopBridgeListener, shutdownRuntime, createDrainServer, drainFile, probe, startToken, allowEngines, acquireLock, runtimeDir } from "./shared-runtime.mts";
import { closeWhenQuiet, currentDrain } from "./handover.mts";
import { WorkflowRunner } from "./workflow-runner.mts";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { join, dirname } from "node:path";
export function createHostLifecycle({ HOME, wss, clients, contexts, helperConns, sendClient, storeChain, log, workflows, noticesDue }: {
    HOME: string;
    wss: ReturnType<typeof createBridgeServer>;
    clients: Set<BridgeClient>;
    contexts: Set<BridgeContext>;
    helperConns: WeakSet<BridgeClient>;
    sendClient(client: BridgeClient, message: object): void;
    storeChain(): Promise<void>;
    log(message: string): void;
    workflows(): Pick<WorkflowRunner, 'close' | 'release' | 'busy' | 'recover'>;
    noticesDue(): number;
}) {
    let idleTimer: NodeJS.Timeout | undefined, stopping = false;
    async function stopBridge(successor?: string) {
        if (stopping)
            return;
        stopping = true;
        clearTimeout(idleTimer);
        workflows().close(); // its runs stay running: the next runtime resumes them from their journals
        if (draining) {
            draining.server.close();
            try {
                if (JSON.parse(readFileSync(drainFile(), "utf8")).pid === process.pid)
                    rmSync(drainFile(), { force: true });
            }
            catch { }
        }
        stopBridgeListener();
        await storeChain();
        for (const c of contexts)
            c.close();
        await shutdownRuntime();
        // Started only now, so the new bridge never meets this one's engines or unsaved chats.
        if (successor)
            spawn(process.execPath, [join(dirname(successor), "shared-runtime.mts"), successor], { detached: true, stdio: ["ignore", "ignore", "inherit"], cwd: HOME }).unref();
        process.exit(0);
    }
    // A newer installation takes over while chats work (handover.mts): this bridge gives it bridge.sock at once and keeps
    // only the chats working now, which the newer bridge reaches through this drain socket until each is done.
    type DrainState = {
        threads: Set<string>;
        held: Set<string>;
        released: Set<string>;
        server: ReturnType<typeof createDrainServer>;
        exiting?: NodeJS.Timeout | null;
    };
    let draining: DrainState | null = null;
    function busyThreads() { const ids = new Set<string>(); for (const c of contexts)
        for (const id of c.busyThreads())
            ids.add(id); return ids; }
    // `threads` are the chats working now (released one by one); `held` are the idle chats this bridge's engines have
    // locked for writing. Both are served here until this bridge ends, so the newer engine never meets their lock.
    function writeDrain() {
        const file = drainFile();
        const active = draining as NonNullable<typeof draining>;
        writeFileSync(`${file}.tmp`, JSON.stringify({ pid: process.pid, token: startToken(process.pid), sock: active.server.sock, threads: [...new Set([...active.threads, ...active.held])] }), { mode: 0o600 });
        renameSync(`${file}.tmp`, file);
    }
    let switching = false;
    async function startDrain(successor: string) {
        if (stopping || switching || draining || currentDrain()) return;
        switching = true;
        try {
            await handover(successor);
        } catch (error) {
            log(`handover deferred: ${(error as Error).message}`);
        } finally {
            switching = false;
            checkIdle();
        }
    }

    async function handover(successor: string) {
        if (![...contexts].some(c => c.busy())) {
            workflows().release();
            return void stopBridge(successor);
        }
        // Never hand locked chats to a second writer on an incomplete inventory. The
        // periodic successor check retries after failure, with the original listener intact.
        const owners = [...contexts];
        const held = new Set((await Promise.all(owners.map(c => c.loadedThreads()))).flat());
        if (stopping || currentDrain() || [...contexts].some(c => !owners.includes(c))) return;
        const rt = runtimeDir();
        const previous = readFileSync(rt.state, "utf8");
        if (JSON.parse(previous).pid !== process.pid || readFileSync(rt.successor, "utf8").trim() !== successor) return;
        const server = createDrainServer();
        server.wss.on("connection", (socket) => { const ws = socket as BridgeClient; ws.drainShadow = true; wss.emit("connection", ws); });
        try {
            await server.listening;
            if (stopping) { server.close(); return; }
            draining = { threads: busyThreads(), held, released: new Set(), server };
            writeDrain();
        } catch (error) {
            draining = null;
            server.close();
            throw error;
        }
        const started = Date.now();
        log(`handing over to ${successor} while ${draining.threads.size} chats work`);
        workflows().release();
        await stopBridgeListener();
        if (stopping) return;
        allowEngines();
        const launcher = spawn(process.execPath, [join(dirname(successor), "shared-runtime.mts"), successor],
            { detached: true, stdio: ["ignore", "ignore", "inherit"], cwd: HOME });
        let failed = false;
        launcher.once("error", () => { failed = true; });
        launcher.once("exit", code => { if (code !== 0) failed = true; });
        launcher.unref();
        let ready = false;
        while (!stopping && Date.now() - started < 30000) {
            if ((await probe(rt.sock)).ok) { ready = true; break; }
            if (failed) break;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        if (stopping) return;
        if (!ready) {
            // Keep every connected client. A failed launcher has released its lock by
            // now. Restore discovery only if no later launch currently owns the path.
            const release = await acquireLock(rt.lock);
            try {
                if (stopping) return;
                if ((await probe(rt.sock)).ok) ready = true;
                else if (!existsSync(rt.state)) {
                    const replacement = createBridgeServer(retireIfIdle);
                    replacement.on("connection", (socket, req) => wss.emit("connection", socket, req));
                    await once(replacement, "listening");
                    writeFileSync(rt.state, previous, { mode: 0o600, flag: "wx" });
                    if (JSON.parse(readFileSync(drainFile(), "utf8")).pid === process.pid)
                        rmSync(drainFile(), { force: true });
                    server.close();
                    draining = null;
                    log("handover failed before readiness; restored original listener");
                    workflows().recover();
                    return;
                }
            } finally { release(); }
            if (!ready) { log("successor not ready; keeping connected clients"); return; }
        }
        log(`the newer bridge answers after ${Date.now() - started} ms; moving the clients`);
        for (const ws of clients)
            if (!ws.drainShadow && !helperConns.has(ws)) closeWhenQuiet(ws, "Session backend changed");
    }
    function checkDrain() {
        if (!draining || stopping || switching)
            return;
        const now = busyThreads();
        // Work a remaining delegate connection started meanwhile stays here too.
        for (const id of now)
            if (!draining.released.has(id))
                draining.threads.add(id);
        let changed = false;
        for (const id of [...draining.threads]) {
            if (now.has(id))
                continue;
            draining.threads.delete(id);
            if (draining.held.has(id))
                continue; // its engine still locks it: it stays here until this bridge ends
            draining.released.add(id);
            changed = true;
            log(`handing over: chat ${id} is done here`);
            for (const ws of clients)
                if (ws.drainShadow)
                    sendClient(ws, { method: "bridge/released", params: { threadId: id } });
        }
        if (changed)
            writeDrain();
        // Its last events get a second to reach the newer bridge before this one exits.
        if (!draining.threads.size && ![...contexts].some((c) => c.busy()) && !draining.exiting) {
            draining.exiting = setTimeout(() => { (draining as DrainState).exiting = null; if (!(draining as DrainState).threads.size && ![...contexts].some((c) => c.busy()))
                void stopBridge();
            else
                checkDrain(); }, 1000);
        }
    }
    // A disconnected client can still own a turn. Workflow workers and pending
    // notifications must also outlive their windows.
    function working() {
        return clients.size > 0 || [...contexts].some(c => c.busy()) || workflows().busy() || noticesDue() > 0;
    }
    function retireIfIdle() {
        if (stopping || switching || draining || currentDrain() || working()) return false;
        void stopBridge();
        return true;
    }
    function checkIdle() {
        if (stopping)
            return;
        checkDrain();
        for (const c of [...contexts])
            c.releaseIfUnused();
        clearTimeout(idleTimer);
        if (!process.env.ELPIS_SHARED_BRIDGE || working())
            return;
        idleTimer = setTimeout(async () => {
            if (working())
                return;
            await stopBridge();
        }, 30000);
    }
    for (const signal of ["SIGTERM", "SIGINT"])
        process.once(signal, () => stopBridge());
    return { checkIdle, retireIfIdle, startDrain, clearIdle: () => clearTimeout(idleTimer), get stopping() { return stopping; }, get draining() { return !!draining; } };
}
