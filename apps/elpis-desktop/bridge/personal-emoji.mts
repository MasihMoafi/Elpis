import { constants } from "node:fs";
import { open, readdir } from "node:fs/promises";
import path from "node:path";
import type { ServerResponse } from "node:http";
import { BridgeError } from "./validate.mts";
import { json } from "./server-http.mts";

export async function serveEmoji(home: string, pathname: string, response: ServerResponse) {
  const directory = path.join(home, "emoji");
  if (pathname === "/api/emoji") {
    const files = await readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    const keys = files.filter(file => file.isFile() && /^[a-z_]{1,24}\.webp$/.test(file.name))
      .map(file => file.name.slice(0, -5)).sort();
    return json(response, 200, { keys });
  }
  const key = /^\/api\/emoji\/([a-z_]{1,24})$/.exec(pathname)?.[1];
  if (!key) throw new BridgeError("Unknown emoji", 404);
  const file = await open(path.join(directory, key + ".webp"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    .catch(() => { throw new BridgeError("Unknown emoji", 404); });
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 512 * 1024) throw new BridgeError("Invalid emoji", 400);
    const bytes = await file.readFile();
    response.writeHead(200, { "Content-Type": "image/webp", "Cache-Control": "private, no-store" });
    response.end(bytes);
  } finally {
    await file.close();
  }
}
