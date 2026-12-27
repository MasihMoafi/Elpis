import { ATTACHMENT_BODY_LIMIT } from "./attachments.mts";
import { BridgeError, object, text, threadId } from "./validate.mts";
import { PORTRAIT_ATTACHMENT_NAME, PORTRAIT_INSTRUCTIONS } from "./matilda-portrait.cts";
import { body, json } from "./server-http.mts";

const TALK = "/api/love-spot/talk";
const TALK_EVENTS = `${TALK}/events`;
const TALK_STOP = `${TALK}/stop`;

function talkSession(url: URL, talk: import("./server-http.mts").ServerState["loveTalk"]) {
  const profiles = url.searchParams.getAll("profile");
  if (!profiles.length) return talk;
  if (profiles.length !== 1 || profiles[0] !== "outreach" || ![TALK, TALK_EVENTS, TALK_STOP].includes(url.pathname))
    throw new BridgeError("Invalid Love Spot profile");
  return talk.outreach;
}

export async function handleLoveSpotRoutes(
  state: import("./server-http.mts").ServerState,
  request: import("node:http").IncomingMessage,
  response: import("node:http").ServerResponse,
  url: URL,
  method: string,
) {
  if (url.pathname !== "/api/love-spot" && !url.pathname.startsWith("/api/love-spot/")) return false;
  const { loveSpot, companion, loveTalk, voice, loveAgents, loveStreams } = state;
  const session = talkSession(url, loveTalk);
  const picture = url.pathname.match(/^\/api\/love-spot\/talk\/pictures\/([\w-]+)\/([\w-]+)\/([\w-]+)$/);
  if (picture && method === "GET") {
    const [, thread, turn, item] = picture;
    if (!thread || thread !== await loveSpot.chat()) throw new BridgeError("Unknown picture", 404);
    const asset = await state.client.media(thread, turn, item, "generated");
    response.writeHead(200, {
      "Content-Type": asset.mimeType, "Content-Length": asset.bytes.length,
      "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    });
    response.end(asset.bytes);
    return true;
  }
  if (url.pathname === "/api/love-spot") {
    const value = method === "GET" ? await loveSpot.read() : await loveSpot.save(await body(request, 64 * 1024 * 1024));
    // A drawing with screenshots can exceed the paginated chat response limit.
    response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    response.end(JSON.stringify(value));
    return true;
  }
  if (url.pathname === "/api/love-spot/text" && method === "POST") {
    json(response, 200, await loveSpot.saveText(await body(request)));
    return true;
  }
  if (url.pathname === "/api/love-spot/pages" && ["GET", "POST"].includes(method)) {
    const value = method === "GET" ? await loveSpot.listPages() : await loveSpot.changePage(await body(request));
    response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    response.end(JSON.stringify(value));
    return true;
  }
  if (url.pathname === "/api/love-spot/picture" && method === "POST") {
    json(response, 200, await loveSpot.picture(await body(request, 32 * 1024 * 1024)));
    return true;
  }
  if (url.pathname === "/api/love-spot/screenshots" && ["GET", "POST"].includes(method)) {
    const value =
      method === "GET"
        ? { screenshots: loveSpot.screenshotsList() }
        : await loveSpot.chooseScreenshot(await body(request, 32 * 1024 * 1024));
    response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    response.end(JSON.stringify(value));
    return true;
  }
  if (url.pathname === "/api/love-spot/companion" && ["GET", "POST"].includes(method)) {
    json(
      response,
      200,
      method === "GET"
        ? await companion.read(url.searchParams.get("page") ?? "")
        : await companion.act(await body(request)),
    );
    return true;
  }
  if (url.pathname === "/api/love-spot/matilda") {
    json(response, 200, method === "POST" ? await loveTalk.setMatilda(await body(request)) : await loveTalk.matilda());
    return true;
  }
  if (url.pathname === TALK_STOP && method === "POST") {
    json(response, 200, await session.stop());
    return true;
  }
  if (url.pathname === "/api/love-spot/talk/call" && method === "POST") {
    const input = object(await body(request), ["threadId", "persona", "selected"]);
    if (typeof input.selected !== "boolean") throw new BridgeError("Invalid call target");
    const id = await loveTalk.callTarget(threadId(input.threadId), text(input.persona, "persona", 4000), input.selected);
    json(response, 200, { threadId: id });
    return true;
  }
  if (url.pathname === "/api/love-spot/talk/new" && method === "POST") {
    json(response, 201, await loveTalk.startFresh(await body(request)));
    return true;
  }
  if (url.pathname === TALK + "/earlier" && method === "GET") {
    const id = threadId(url.searchParams.get("thread"));
    json(response, 200, await loveTalk.earlier(id, Number(url.searchParams.get("page") ?? -1)));
    return true;
  }
  if (url.pathname === TALK) {
    json(response, 200, method === "GET" ? await session.read() : await session.send(await body(request, ATTACHMENT_BODY_LIMIT)));
    return true;
  }
  if (url.pathname === "/api/love-spot/voice/settings" && ["GET", "POST"].includes(method)) {
    const voiceState = method === "GET" ? await loveTalk.voice() : await loveTalk.setVoice(await body(request));
    if (method === "POST" && voiceState.muted) await voice.closeStream();
    json(response, 200, voiceState);
    return true;
  }
  if (url.pathname === "/api/love-spot/voice" && method === "POST") {
    await voice.start(
      await body(request),
      response,
      /** @type {Parameters<typeof voice.start>[2]} */ { source: await loveTalk.speech() },
    );
    return true;
  }
  if (url.pathname === "/api/love-spot/voice/call" && method === "POST") {
    const input = await body(request);
    object(input, ["sdp", "persona"]);
    if (input.persona !== undefined) text(input.persona, "persona", 4000);
    await voice.start(
      { sdp: input.sdp },
      response,
      /** @type {Parameters<typeof voice.start>[2]} */ {
        conversation: await loveTalk.conversation(input.persona as string | undefined),
      },
    );
    return true;
  }
  if (url.pathname === TALK_EVENTS && method === "GET") {
    // Load first so a failed resume still returns a useful HTTP error.
    await session.read();
    response.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
    });
    loveStreams.add(response);
    const stop = await session.watch((value: unknown) => {
      if (response.writableLength > 1024 * 1024) response.destroy();
      else response.write(`data: ${JSON.stringify(value)}\n\n`);
    });
    const disconnect = () => {
      stop();
      loveStreams.delete(response);
    };
    if (response.destroyed) disconnect();
    else response.once("close", disconnect);
    return true;
  }
  if (url.pathname === "/api/love-spot/agents/run" && method === "POST") {
    json(response, 200, await loveAgents.run(await body(request)));
    return true;
  }
  if (url.pathname === "/api/love-spot/agents/interview" && method === "POST") {
    json(response, 200, await loveAgents.interview(await body(request)));
    return true;
  }
  if (url.pathname === "/api/love-spot/agents/permission" && method === "POST") {
    json(response, 200, loveAgents.answer(await body(request)));
    return true;
  }
  if (url.pathname === "/api/love-spot/events" && method === "GET") {
    const hint = url.searchParams.get("revision");
    if (hint !== null && (!/^[a-f0-9]{64}$/.test(hint) || url.searchParams.getAll("revision").length > 1))
      throw new BridgeError("Invalid drawing revision", 400);
    // Skip only the fresh subscription's already loaded snapshot. All live
    // updates and reconnect snapshots retain the existing reconciliation path.
    let bootstrap = request.headers["last-event-id"] === undefined ? hint : null;
    response.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
    });
    loveStreams.add(response);
    const write = (value: { type?: string; revision?: string }) => {
      if (value.type === "scene") {
        if (bootstrap !== null && value.revision === bootstrap) return;
        bootstrap = null;
      }
      if (response.writableLength > 64 * 1024 * 1024) response.destroy();
      else response.write(`${hint === null ? "" : "id: love-spot\n"}data: ${JSON.stringify(value)}\n\n`);
    };
    const stopVoice = loveTalk.watchVoice(write);
    response.on("close", () => {
      stopVoice();
      loveStreams.delete(response);
    });
    const stop = await loveSpot.watch(write);
    if (response.destroyed) stop();
    else response.on("close", stop);
    return true;
  }
  return false;
}

export async function prepareLoveSpotTurn(
  loveSpot: import("./server-http.mts").ServerState["loveSpot"],
  id: string,
  operation: string,
  input: Record<string, unknown>,
) {
  // A normal chat tab uses the same portrait choices as the board, including existing conversations.
  // Messaging Matilda directly reactivates her. Until then, disabling her keeps the board quiet.
  if (
    ["send", "steer"].includes(operation) &&
    (await loveSpot.chat()) === id &&
    !(await loveSpot.matildaSettings()).replies
  )
    await loveSpot.matildaSettings({ replies: true });
  if (
    ["send", "steer"].includes(operation) &&
    (await loveSpot.chat()) === id &&
    input &&
    typeof input === "object" &&
    !Array.isArray(input) &&
    (input.attachments === undefined || Array.isArray(input.attachments))
  ) {
    if (input.effort === undefined) {
      const effort = await loveSpot.linkedEffort(id);
      if (effort) input.effort = effort;
    }
    input.attachments = [
      ...(input.attachments ?? []),
      {
        id: "matilda-portrait",
        name: PORTRAIT_ATTACHMENT_NAME,
        type: "text",
        mimeType: "text/plain",
        text: PORTRAIT_INSTRUCTIONS,
      },
    ];
  }
}
