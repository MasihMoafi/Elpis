import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { extractZip } from "./attachment-zip.mts";
import { BridgeError, object } from "./validate.mts";
import { ATTACHMENT_BODY_LIMIT, PDF_BODY_LIMIT, extractPdf } from "./attachments.mts";
import { devServerRequest } from "./dev-servers.mts";
import { listDirectory, listFiles, readFile, readFileAsset, searchFiles, writeFile } from "./files.mts";
import { listFolders, projectDirectory } from "./folders.mts";
import { isRepository } from "./git.mts";
import { dismissPersonalTip, openPersonal, personalStatus } from "./personal.mts";
import { body, cwdOf, json } from "./server-http.mts";
import { audioMimeType, isAudioPath } from "../lib/audio-path.mts";

export async function handleFileRoutes(
  state: import("./server-http.mts").ServerState,
  request: import("node:http").IncomingMessage,
  response: import("node:http").ServerResponse,
  url: URL,
  method: string,
) {
  const { client, options, devServers, importChats, improvements } = state;
  if (url.pathname === "/api/dev-servers" || url.pathname.startsWith("/api/dev-servers/")) {
    json(
      response,
      200,
      await devServerRequest(devServers, method, url, method === "POST" ? await body(request) : undefined),
    );
    return true;
  }
  if (url.pathname === "/api/import-chats" && method === "GET") {
    json(response, 200, await importChats.list());
    return true;
  }
  if (url.pathname === "/api/import-chats" && method === "POST") {
    json(response, 200, await importChats.run(await body(request)));
    return true;
  }
  // Observability (5 Nov): the selected chat's rollout projected as the TUI's /dashboard does (bridge/trajectory-projection.mts).
  if (url.pathname === "/api/trajectory" && method === "GET") {
    if ([...url.searchParams.keys()].some(key => key !== "thread") || url.searchParams.getAll("thread").length !== 1)
      throw new BridgeError("Open a chat to see its trajectory.", 400);
    const thread = await client.readThreadMetadata(url.searchParams.get("thread"));
    if (typeof thread.path !== "string" || !thread.path)
      throw new BridgeError("This chat has no recorded history yet.", 404);
    const { projectFile } = await import("./trajectory-projection.mts");
    json(response, 200, await projectFile(thread.path));
    return true;
  }
  if (url.pathname === "/api/improvements/source") {
    const store = await improvements();
    if (method === "GET") {
      json(response, 200, await store.source());
      return true;
    }
    if (method === "POST") {
      json(response, 200, await store.setSource(await body(request)));
      return true;
    }
  }
  if (url.pathname === "/api/improvements") {
    const store = await improvements();
    json(
      response,
      method === "POST" ? 201 : 200,
      method === "POST" ? await store.start(await body(request, ATTACHMENT_BODY_LIMIT)) : { data: store.list() },
    );
    return true;
  }
  const improvement = url.pathname.match(/^\/api\/improvements\/([a-f0-9-]+)(?:\/(check))?$/);
  if (improvement) {
    const store = await improvements();
    if (method === "GET" && !improvement[2]) {
      json(response, 200, await store.get(improvement[1]));
      return true;
    }
    if (method === "POST" && improvement[2] === "check") {
      object(await body(request), []);
      json(response, 200, await store.check(improvement[1]));
      return true;
    }
    throw new BridgeError("Method is not allowed", 405);
  }
  if (url.pathname === "/api/personal" && method === "GET") {
    json(response, 200, await personalStatus(options.elpisHome));
    return true;
  }
  if (url.pathname === "/api/personal" && method === "POST") {
    const input = object(await body(request), ["action"]) as { action?: string };
    if (!input.action || !["open", "dismiss"].includes(input.action)) throw new BridgeError("Choose open or dismiss");
    json(response, 200, await (input.action === "open" ? openPersonal : dismissPersonalTip)(options.elpisHome));
    return true;
  }
  if (url.pathname === "/api/attachments/extract" && method === "POST") {
    const upload = await body(request, PDF_BODY_LIMIT);
    json(response, 200, await ((upload as { mimeType?: unknown }).mimeType === "application/zip" ? extractZip(upload) : extractPdf(upload)));
    return true;
  }
  if (url.pathname === "/api/folders" && method === "GET") {
    json(response, 200, await listFolders(cwdOf(url)));
    return true;
  }
  if (url.pathname === "/api/files" && method === "GET") {
    json(response, 200, await listFiles(cwdOf(url)));
    return true;
  }
  // The Files pane: a folder's entries, a file's text and saving it, a search of the contents.
  if (url.pathname === "/api/files/dir" && method === "GET") {
    json(
      response,
      200,
      await listDirectory(
        cwdOf(url, "dir", "hidden"),
        url.searchParams.get("dir") ?? "",
        url.searchParams.get("hidden") === "1",
      ),
    );
    return true;
  }
  if (url.pathname === "/api/files/search" && method === "GET") {
    json(response, 200, await searchFiles(cwdOf(url, "q"), url.searchParams.get("q") ?? ""));
    return true;
  }
  if (url.pathname === "/api/audio/file" && (method === "GET" || method === "HEAD")) {
    if ([...url.searchParams.keys()].some(key => key !== "path") || url.searchParams.getAll("path").length !== 1)
      throw new BridgeError("Choose an audio file.");
    const requested = url.searchParams.get("path") ?? "";
    if (!requested || !isAbsolute(requested) || /[\x00-\x1f\x7f]/.test(requested) || !isAudioPath(requested))
      throw new BridgeError("Choose an audio file.");
    let resolved: string;
    let info: Awaited<ReturnType<typeof stat>>;
    try {
      resolved = await realpath(requested);
      info = await stat(resolved);
    } catch {
      throw new BridgeError("This audio file is unavailable.", 404);
    }
    if (!info.isFile()) throw new BridgeError("This audio file is unavailable.", 404);
    if (!isAudioPath(resolved) || /[\x00-\x1f\x7f]/.test(resolved))
      throw new BridgeError("Choose an audio file.");
    const mimeType = audioMimeType(resolved);
    const total = info.size;
    const baseHeaders = {
      "Content-Type": mimeType,
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store",
    };
    if (method === "HEAD") {
      response.writeHead(200, { ...baseHeaders, "Content-Length": total });
      response.end();
      return true;
    }
    const range = request.headers.range;
    let start = 0;
    let end = total > 0 ? total - 1 : 0;
    let statusCode = 200;
    if (typeof range === "string" && total > 0) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      if (!match) {
        response.writeHead(416, { "Content-Range": `bytes */${total}` });
        response.end();
        return true;
      }
      const from = match[1] ? Number(match[1]) : undefined;
      const to = match[2] ? Number(match[2]) : undefined;
      if (from === undefined && to !== undefined) {
        start = Math.max(0, total - to);
        end = total - 1;
      } else {
        start = from ?? 0;
        end = to === undefined ? total - 1 : Math.min(total - 1, to);
      }
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || start >= total) {
        response.writeHead(416, { "Content-Range": `bytes */${total}` });
        response.end();
        return true;
      }
      statusCode = 206;
    }
    const length = total === 0 ? 0 : end - start + 1;
    response.writeHead(statusCode, {
      ...baseHeaders,
      "Content-Length": length,
      ...(statusCode === 206 ? { "Content-Range": `bytes ${start}-${end}/${total}` } : {}),
    });
    if (total === 0) {
      response.end();
      return true;
    }
    await new Promise<void>((resolve, reject) => {
      const stream = createReadStream(resolved, { start, end });
      const stop = () => stream.destroy();
      response.once("close", stop);
      stream.once("error", err => {
        response.off("close", stop);
        if (!response.headersSent) reject(err);
        else {
          response.destroy(err);
          resolve();
        }
      });
      response.once("finish", () => {
        response.off("close", stop);
        resolve();
      });
      stream.pipe(response);
    });
    return true;
  }
  if (url.pathname === "/api/file/asset" && method === "GET") {
    // The preview revision distinguishes reloads in the browser. It never selects a file.
    const cwd = cwdOf(url, "path", "revision");
    const revision = url.searchParams.get("revision");
    if (revision !== null && !/^\d{1,16}$/.test(revision)) throw new BridgeError("Invalid preview revision.");
    const asset = await readFileAsset(cwd, url.searchParams.get("path") ?? "");
    // Only these validated passive assets may be framed by the private app. Other routes retain DENY.
    response.setHeader("X-Frame-Options", "SAMEORIGIN");
    response.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; form-action 'none'",
    );
    const filename = encodeURIComponent(asset.name).replace(
      /['()*]/g,
      char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
    );
    response.writeHead(200, {
      "Content-Type": asset.mimeType,
      "Content-Length": asset.bytes.length,
      "Content-Disposition": `inline; filename*=UTF-8''${filename}`,
      "Cache-Control": "no-store",
    });
    response.end(asset.bytes);
    return true;
  }
  if (url.pathname === "/api/file" && method === "GET") {
    const cwd = cwdOf(url, "path", "page", "line", "mtimeMs");
    const page = url.searchParams.has("page") ? Number(url.searchParams.get("page")) : undefined;
    const mtimeMs = url.searchParams.has("mtimeMs") ? Number(url.searchParams.get("mtimeMs")) : undefined;
    const line = url.searchParams.has("line") ? Number(url.searchParams.get("line")) : undefined;
    if (mtimeMs !== undefined && !Number.isFinite(mtimeMs)) throw new BridgeError("Invalid file modification time.");
    json(response, 200, await readFile(cwd, url.searchParams.get("path") ?? "", { page, line, mtimeMs }));
    return true;
  }
  if (url.pathname === "/api/file" && method === "POST") {
    const edit = /** @type {{ cwd?: unknown, path?: unknown, content?: unknown, mtimeMs?: unknown }} */ object(
      await body(request, 3 * 1024 * 1024),
      ["cwd", "path", "content", "mtimeMs"],
    );
    json(response, 200, await writeFile(edit.cwd, edit.path, edit.content, edit.mtimeMs));
    return true;
  }
  // Whether the project is a Git repository with a commit: the canvas asks for worktree isolation only then.
  if (url.pathname === "/api/repository" && method === "GET") {
    json(response, 200, { repository: await isRepository(await projectDirectory(cwdOf(url))) });
    return true;
  }
  return false;
}
