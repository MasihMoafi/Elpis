import { cachedCodebaseReport, openingCodebaseReport, savedCodebaseReport } from "./codebase.mts";
import { codebaseProjects, repositoryOf, selectedCodebaseRepository, withSelectedRepositories, type CodebaseProject } from "./codebase-projects.mts";
import { elpisHome } from "./client-paths.mts";
import { elpisChatRefusal } from "./router/mother-agent.mts";
import { createHash } from "node:crypto";
import { readProjectLedger } from "./project-ledger.mts";
import { isArchivedThread, type ListedThread } from "./client-thread-list.mts";
import { isAgentRun } from "../lib/agent-runs.mts";
import { readPins, PINS_KEY } from "../lib/pins.ts";
import { readProjects } from "../lib/projects.ts";
import { preferredLedgerRoot } from "../lib/project-checklist.ts";
export { readProjectLedger };
import { lstat, stat } from "node:fs/promises";
import { join } from "node:path";
import { BridgeError, object } from "./validate.mts";
import { ATTACHMENT_BODY_LIMIT } from "./attachments.mts";
import { smartPruneDetail } from "./smart-prune.mts";
import { body, json, pageQuery } from "./server-http.mts";
import { prepareLoveSpotTurn } from "./server-love-spot.mts";

/** Provider continuations include consumed native item IDs and can exceed the HTTP
 * query limit. Keep that engine state here; the renderer gets a short, chat-bound
 * continuation. The prompt index uses the engine directly and cannot evict these. */
export function createHistoryCursors() {
  const historyCursors = new Map<string, { id: string; cursor: string }>();
  return {
    expose(id: string, cursor: unknown) {
      if (typeof cursor !== "string" || cursor.length <= 4096) return cursor;
      const token = "desktop-page:" + createHash("sha256").update(id).update("\0").update(cursor).digest("base64url");
      historyCursors.delete(token);
      historyCursors.set(token, { id, cursor });
      const oldest = historyCursors.keys().next().value;
      if (historyCursors.size > 256 && oldest !== undefined) historyCursors.delete(oldest);
      return token;
    },
    resolve(id: string, cursor: string | undefined) {
      if (!cursor?.startsWith("desktop-page:")) return cursor;
      const saved = historyCursors.get(cursor);
      if (!saved || saved.id !== id)
        throw new BridgeError("This conversation history page has expired. Reopen the chat and try again.");
      historyCursors.delete(cursor);
      historyCursors.set(cursor, saved);
      return saved.cursor;
    },
  };
}

const THREAD_POST_OPS: Record<
  string,
  | "send"
  | "steer"
  | "interrupt"
  | "resume"
  | "continueThread"
  | "deleteThread"
  | "renameThread"
  | "archiveThread"
  | "unarchiveThread"
  | "revert"
  | "rewind"
  | "versions"
  | "forkThread"
  | "compact"
  | "review"
  | "setPermissions"
  | "setEffort"
  | "setServiceTier"
  | "setFolder"
> = {
  turns: "send",
  steer: "steer",
  interrupt: "interrupt",
  resume: "resume",
  continue: "continueThread",
  delete: "deleteThread",
  rename: "renameThread",
  archive: "archiveThread",
  unarchive: "unarchiveThread",
  revert: "revert",
  rewind: "rewind",
  versions: "versions",
  fork: "forkThread",
  compact: "compact",
  review: "review",
  permissions: "setPermissions",
  effort: "setEffort",
  "service-tier": "setServiceTier",
  folder: "setFolder",
};

type Client = import("./server-http.mts").ServerState["client"];
function savedProject(state: import("./server-http.mts").ServerState, root: string) {
  try {
    const values = state.options?.workspaceStore?.snapshot().values;
    if (!values) return false;
    return readProjects({ getItem: key => values[key] ?? null }).projects.some(project => project.cwd === root);
  } catch {
    return false;
  }
}

/** The last project list each bridge client gave, so a report for one of them needs no second listing. */
const codebaseProjectsSeen = new WeakMap<Client, CodebaseProject[]>();
const scanning = new WeakMap<Client, Promise<CodebaseProject[]>>();
function knownCodebaseProjects(client: Client) {
  const pending = scanning.get(client);
  if (pending) return pending;
  const next = scanCodebaseProjects(client).finally(() => scanning.delete(client));
  scanning.set(client, next);
  return next;
}

async function scanCodebaseProjects(client: Client) {
  const chats: { cwd?: unknown; usedAt?: unknown }[] = [];
  let cursor: string | null | undefined;
  // His newest 1,000 chats are enough to name the projects he works in.
  for (let pages = 0; pages < 10; pages++) {
    const page = await client.listThreads({ limit: 100, ...(cursor ? { cursor } : {}) });
    for (const thread of page.data as { cwd?: unknown; recencyAt?: unknown; updatedAt?: unknown; createdAt?: unknown }[])
      chats.push({ cwd: thread.cwd, usedAt: thread.recencyAt ?? thread.updatedAt ?? thread.createdAt });
    if (!page.nextCursor || page.nextCursor === cursor) break;
    cursor = page.nextCursor;
  }
  const projects = await codebaseProjects(chats);
  codebaseProjectsSeen.set(client, projects);
  return projects;
}

async function readCodebase(folder: string, home: string, subject: string, query: URLSearchParams) {
  if (query.get("preferSaved") === "1") {
    const saved = await savedCodebaseReport(folder, home);
    if (saved) return saved;
  }
  const read = query.get("overview") === "1" ? openingCodebaseReport : cachedCodebaseReport;
  return read(folder, home).catch(async (cause: unknown) => {
    // A folder that is gone fails to start git at all, with no words from git (it read "Could not read the project: ").
    if (!(await stat(folder).then(info => info.isDirectory(), () => false)))
      throw new BridgeError(`${subject} no longer exists.`, 409);
    const said = String((cause as { stderr?: unknown }).stderr || cause);
    throw new BridgeError(
      /not a git repository/i.test(said)
        ? `${subject} is not a Git project, so there is nothing to measure.`
        : `Could not read the project: ${said.trim().split("\n")[0]}`,
      /not a git repository/i.test(said) ? 409 : 503,
    );
  });
}

export async function handleThreadRoutes(
  state: import("./server-http.mts").ServerState,
  request: import("node:http").IncomingMessage,
  response: import("node:http").ServerResponse,
  url: URL,
  method: string,
) {
  const { client, options, trash, loveSpot, historyCursors } = state;
  // A change asked of the Elpis chat is done by the router, done as for any chat, or refused in words (see
  // `elpisChatRefusal`): its messages are not turns the engine holds.
  const asked = method === "POST" ? url.pathname.match(/^\/api\/threads\/([^/]+)\/([a-z-]+)$/) : null;
  if (asked && state.mother.owns(decodeURIComponent(asked[1] ?? ""))) {
    const refusal = elpisChatRefusal(asked[2] ?? "");
    if (refusal) throw new BridgeError(refusal, 409);
    if (asked[2] === "revert") {
      json(response, 200, await state.mother.resend(decodeURIComponent(asked[1] ?? ""), await body(request, 65536)));
      return true;
    }
  }
  const media = url.pathname.match(/^\/api\/threads\/([^/]+)\/turns\/([^/]+)\/items\/([^/]+)\/media\/(\d{1,3})$/);
  if (media && method === "GET") {
    const [threadId, turnId, itemId] = media.slice(1, 4).map(decodeURIComponent);
    const asset = await client.media(threadId, turnId, itemId, Number(media[4]));
    response.writeHead(200, {
      "Content-Type": asset.mimeType,
      "Content-Length": asset.bytes.length,
      "Cache-Control": "no-store",
    });
    response.end(asset.bytes);
    return true;
  }
  if (url.pathname === "/api/smart-prune" && method === "GET") {
    json(response, 200, await client.smartPruneLog(url.searchParams.get("cursor") ?? undefined));
    return true;
  }
  const pruneRecord = url.pathname.match(/^\/api\/smart-prune\/([^/]+)\/([^/]+)$/);
  if (pruneRecord && method === "GET") {
    const [threadId, attemptId] = pruneRecord.slice(1).map(decodeURIComponent);
    json(response, 200, await client.smartPruneRecord(threadId, attemptId));
    return true;
  }
  const inlinePrune = url.pathname.match(/^\/api\/threads\/([^/]+)\/smart-prune\/([^/]+)\/([^/]+)$/);
  if (inlinePrune && method === "GET") {
    const [threadId, turnId, itemId] = inlinePrune.slice(1).map(decodeURIComponent);
    json(response, 200, await smartPruneDetail(client, threadId, turnId, itemId));
    return true;
  }
  // Sidebar deletion: archived now, Ctrl+Z brings back the newest, quitting deletes for good.
  if (url.pathname === "/api/trash" && method === "POST") {
    const input = /** @type {{ threadIds?: unknown }} */ object(await body(request), ["threadIds"]);
    json(response, 200, await trash.trash(input.threadIds));
    return true;
  }
  if (url.pathname === "/api/trash/undo" && method === "POST") {
    object(await body(request), []);
    json(response, 200, await trash.undo());
    return true;
  }
  if (url.pathname === "/api/threads") {
    if (method === "GET") {
      const { includePinned, ...query } = pageQuery(url, true);
      const seen = new Set<string>();
      let page = query;
      for (;;) {
        const listed = await (page.archived && client.listArchivedThreads
          ? client.listArchivedThreads(page)
          : client.listThreads(page));
        let background = await state.automations?.discoveryThreadIds(listed.data);
        // Keep a page of private reviews from leaving Recents empty when ordinary chats follow it.
        const next = listed.nextCursor;
        if (next && listed.data.every(row => background?.has(row.id))) {
          if (next === page.cursor || seen.has(next)) throw new BridgeError("Conversation paging stalled.", 502);
          seen.add(next);
          page = { ...query, cursor: next };
          continue;
        }
        const visible: ListedThread[] = [...listed.data];
        // Restore pins outside the first page without consuming its slots or moving the history cursor.
        if (includePinned && next && !query.cursor && !query.searchTerm && !query.archived &&
            !query.ancestorThreadId && !query.includeAgentRuns) {
          const values = options.workspaceStore?.snapshot().values;
          const pins = values ? readPins(PINS_KEY, { getItem: key => values[key] ?? null }) : [];
          const known = new Set(listed.data.map(row => row.id));
          const missing = [...new Set(pins)].filter(id => !known.has(id) && !trash.has(id));
          const restored: Awaited<ReturnType<typeof client.readThreadMetadata>>[] = [];
          for (let start = 0; start < missing.length; start += 4) {
            const rows = await Promise.all(missing.slice(start, start + 4).map(id =>
              client.readThreadMetadata(id).catch(() => undefined),
            ));
            for (const row of rows) if (row) restored.push(row);
          }
          // A review descendant can precede its parent on the page or in another metadata batch.
          if (restored.length)
            background = await state.automations?.discoveryThreadIds([...listed.data, ...restored]);
          for (const row of restored)
            if (!isArchivedThread(row) && !row.ephemeral && !isAgentRun(row) &&
                (row.desktopAccess.mode !== "unavailable" || row.status?.type === "active"))
              visible.push(row);
        }
        const data = await state.mother.list(visible, query, id => trash.has(id) || !!background?.has(id));
        json(response, 200, { ...listed, data });
        return true;
      }
    }
    json(response, 201, await client.createThread(await body(request), "composer"));
    return true;
  }
  const sideChat = url.pathname.match(/^\/api\/side-chats\/([^/]+)\/(turns|close)$/);
  if (sideChat && method === "POST") {
    const sideId = decodeURIComponent(sideChat[1] ?? "");
    json(
      response,
      200,
      await (sideChat[2] === "turns"
        ? client.sendSideChat(sideId, await body(request))
        : client.closeSideChat(sideId, await body(request))),
    );
    return true;
  }
  // Explicit Codebase selections never enter the chat discovery cache or a Ledger response.
  if (url.pathname === "/api/codebase/projects" && method === "GET") {
    const id = url.searchParams.get("thread");
    const [projects, current] = await Promise.all([
      knownCodebaseProjects(client),
      id
        ? client.readThreadMetadata(id).then(
            thread => (typeof thread.cwd === "string" && thread.cwd ? repositoryOf(thread.cwd) : null),
            () => null,
          )
        : null,
    ]);
    const includeLedger = url.searchParams.get("includeLedger") === "1";
    const entries = url.searchParams.get("ledger") === "1"
      ? await Promise.all(projects.map(async project => ({
          ...project,
          hasLedger: await lstat(join(project.root, ".elpis-ledger.json")).then(info => info.isFile(), () => false),
        })))
      : includeLedger ? projects : await withSelectedRepositories(options?.elpisHome ?? elpisHome(), projects);
    const initialRoot = includeLedger
      ? preferredLedgerRoot(entries, url.searchParams.get("preferred"), current)
      : undefined;
    // Only roots found above are eligible. A damaged ledger must not block the chooser.
    const initialLedger = initialRoot
      ? await client.projectLedger(initialRoot).then(data => ({ root: initialRoot, data }), () => undefined)
      : undefined;
    json(response, 200, { projects: entries, current, initialLedger });
    return true;
  }
  // Saved sidebar projects grant only Ledger access. Native Codebase selections grant only report access.
  if ((url.pathname === "/api/codebase/report" || url.pathname === "/api/codebase/ledger") && method === "GET") {
    const root = url.searchParams.get("root") ?? "";
    const listed = (projects: { root: string }[]) => projects.some(project => project.root === root);
    const ledger = url.pathname === "/api/codebase/ledger";
    const home = options?.elpisHome ?? elpisHome();
    const allowed = listed(codebaseProjectsSeen.get(client) ?? []) ||
      (ledger ? savedProject(state, root) : await selectedCodebaseRepository(home, root));
    if (!allowed && !listed(await knownCodebaseProjects(client)))
      throw new BridgeError("This project is unavailable.", 404);
    if (ledger) {
      json(response, 200, await client.projectLedger(root));
    } else {
      json(response, 200, await readCodebase(root, home, "This folder", url.searchParams));
    }
    return true;
  }
  // The Codebase page of Observability: the project of the chat he picked (docs/specs/codebase-dashboard.md).
  const codebase = url.pathname.match(/^\/api\/threads\/([^/]+)\/codebase$/);
  if (codebase && method === "GET") {
    const thread = await client.readThreadMetadata(decodeURIComponent(codebase[1] ?? ""));
    if (typeof thread.cwd !== "string" || !thread.cwd) throw new BridgeError("This chat has no folder.", 409);
    json(response, 200, await readCodebase(thread.cwd, options.elpisHome ?? elpisHome(), "This chat's folder", url.searchParams));
    return true;
  }
  const contextFiles = url.pathname.match(/^\/api\/threads\/([^/]+)\/context-files$/);
  const backgroundProcesses = url.pathname.match(/^\/api\/threads\/([^/]+)\/background-processes$/);
  if (backgroundProcesses && method === "GET") {
    const cursor = url.searchParams.get("cursor") ?? undefined;
    json(response, 200, await client.backgroundProcesses(decodeURIComponent(backgroundProcesses[1] ?? ""), cursor));
    return true;
  }
  if (contextFiles) {
    const id = decodeURIComponent(contextFiles[1] ?? "");
    if (method === "GET") {
      json(response, 200, await client.contextFiles(id));
      return true;
    }
    if (method === "POST") {
      json(response, 200, await state.writeContext(request, input => client.setContextFile(id, input)));
      return true;
    }
  }
  const sessionContext = url.pathname.match(/^\/api\/threads\/([^/]+)\/(goal|session-context)$/);
  if (sessionContext) {
    const id = decodeURIComponent(sessionContext[1] ?? ""),
      action = sessionContext[2];
    if (action === "goal" && method === "GET") {
      json(response, 200, await client.goal(id));
      return true;
    }
    if (action === "goal" && method === "POST") {
      json(response, 200, await state.writeContext(request, input => client.setGoal(id, input)));
      return true;
    }
    if (action === "session-context" && method === "GET") {
      json(response, 200, await client.sessionContext(id, url.searchParams.get("scope") === "portable" ? "portable" : "full"));
      return true;
    }
    throw new BridgeError("Method is not allowed", 405);
  }
  const thread = url.pathname.match(
    /^\/api\/threads\/([^/]+)(?:\/(turns|steer|interrupt|resume|continue|context|prompts|delete|rename|archive|unarchive|revert|rewind|versions|fork|compact|review|git|permissions|effort|service-tier|folder|shell|side-chat))?$/,
  );
  if (thread) {
    const id = decodeURIComponent(thread[1] ?? "");
    // Restored tabs read and resume by ID before the first list arrives. Only the desktop projection
    // excludes reviews. The scheduler continues to use the engine client directly.
    const checkChat = async (row?: { id: string; parentThreadId?: string | null | undefined; source?: unknown }) => {
      if ((await state.automations?.backgroundThreadIds(row ? [row] : []))?.has(id))
        throw new BridgeError("This review runs in the background.", 410);
    };
    if (method === "GET" && (!thread[2] || thread[2] === "prompts")) await checkChat();
    if (method === "POST" && thread[2] === "resume") await checkChat();
    if (thread[2] === "shell" && method === "POST") {
      json(response, 200, await client.shellCommand(id, await body(request)));
      return true;
    }
    if (thread[2] === "side-chat" && method === "POST") {
      json(response, 200, await client.createSideChat(id, await body(request)));
      return true;
    }
    if (!thread[2] && method === "GET") {
      const query = pageQuery(url);
      if (query.cursor) query.cursor = historyCursors.resolve(id, query.cursor);
      const page = await client.readThread(id, query);
      await checkChat(page.thread);
      const effort = await loveSpot.linkedEffort(id);
      json(response, 200, {
        ...page,
        thread: state.mother.decorate(effort ? { ...page.thread, reasoningEffort: effort } : page.thread),
        nextCursor: historyCursors.expose(id, page.nextCursor),
      });
      return true;
    }
    if (thread[2] === "prompts" && method === "GET") {
      const { thread: metadata, data } = await client.readPrompts(id);
      await checkChat(metadata);
      json(response, 200, { data });
      return true;
    }
    if (thread[2] === "context" && method === "GET") {
      json(response, 200, await client.context(id));
      return true;
    }
    if (thread[2] === "git" && method === "GET") {
      if (
        [...url.searchParams.keys()].some(key => key !== "view" && key !== "path") ||
        url.searchParams.getAll("view").length !== 1 ||
        url.searchParams.getAll("path").length > 1
      )
        throw new BridgeError("Unsupported Git query");
      json(
        response,
        200,
        await client.git(id, url.searchParams.get("view"), url.searchParams.get("path") ?? undefined),
      );
      return true;
    }
    if (thread[2] === "git" && method === "POST") {
      json(response, 200, await client.discardChange(id, await body(request, 65536)));
      return true;
    }
    const operation = thread[2] ? THREAD_POST_OPS[thread[2]] : undefined;
    if (operation && method === "POST") {
      const input = await body(request, ["send", "steer"].includes(operation) ? ATTACHMENT_BODY_LIMIT : 65536);
      if (["send", "steer"].includes(operation) && state.mother.owns(id)) {
        json(response, 200, await state.mother.send(id, input));
        return true;
      }
      if (operation === "interrupt" && state.mother.owns(id)) {
        json(response, 200, await state.mother.interrupt());
        return true;
      }
      // A targeted Stop can pass slow sidebar operations. Without a turn ID,
      // preserve the order of pending starts before finding the running turn.
      if (operation === "interrupt" && input?.turnId !== undefined) {
        json(response, 200, await client.interrupt(id, input));
        return true;
      }
      if (operation === "setEffort" && state.mother.owns(id)) {
        await state.mother.chooseRouter(input as { effort?: unknown });
        json(response, 200, {});
        return true;
      }
      await prepareLoveSpotTurn(loveSpot, id, operation, input);
      const result = await state.mother.mutate(id, operation, () => client[operation](id, input));
      if (operation === "setEffort") {
        // Only a successful engine write can update the preference shared with the pin.
        await loveSpot.linkedEffort(id, { saved: input.effort });
      }
      if (operation === "resume") {
        const resumed = result as { thread?: { id: string; reasoningEffort?: string } };
        await checkChat(resumed.thread);
        if (resumed.thread?.id === id) {
          const effort = await loveSpot.linkedEffort(id, { resumed: resumed.thread.reasoningEffort });
          if (effort) resumed.thread = { ...resumed.thread, reasoningEffort: effort };
        }
      }
      json(
        response,
        200,
        operation === "resume" ? state.mother.resumed(id, result as { thread?: { id: string } }) : result,
      );
      return true;
    }
    throw new BridgeError("Method is not allowed", 405);
  }
  const approval = url.pathname.match(/^\/api\/approvals\/([a-f0-9-]+)(\/instead)?$/);
  if (approval && method === "POST") {
    json(
      response,
      200,
      approval[2]
        ? await client.denyInstead(approval[1], await body(request))
        : client.answerApproval(approval[1], await body(request)),
    );
    return true;
  }
  return false;
}
