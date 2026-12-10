import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type { DesktopClient } from "./client.mts";
import { usageLimit } from "./provider-projections.mts";

const execute = promisify(execFile);
const bucket = z.object({
  window: z.string(),
  remaining_fraction: z.number().min(0).max(1).nullish(),
  reset_time: z.string().nullish(),
});
const reply = z.object({ command: z.object({ data: z.object({
  groups: z.array(z.object({ name: z.string(), buckets: z.array(bucket) })),
}) }) });

export function antigravityLimits(stdout: string) {
  function window(value: z.infer<typeof bucket> | undefined, windowDurationMins: number) {
    if (!value) return null;
    const reset = Date.parse(value.reset_time ?? "");
    return {
      usedPercent: value.remaining_fraction == null ? null : Math.round((1 - value.remaining_fraction) * 100),
      windowDurationMins,
      resetsAt: Number.isFinite(reset) ? Math.floor(reset / 1000) : null,
    };
  }
  return reply.parse(JSON.parse(stdout)).command.data.groups.map(group => usageLimit({
    limitId: "antigravity-" + group.name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
    limitName: "Antigravity " + group.name,
    primary: window(group.buckets.find(item => item.window === "5h"), 300),
    secondary: window(group.buckets.find(item => item.window === "weekly"), 10080),
  }));
}

type Snapshot = Awaited<ReturnType<DesktopClient["providers"]>>;
type Reading = { expires: number; limits: ReturnType<typeof antigravityLimits> };
const readings = new WeakMap<DesktopClient, Reading>();

// Older shared runtimes wait for a Gemini chat before including its limits. Only the desktop
// subscription display requests this fallback. The other accounts can paint while it runs.
export function sidebarSubscriptions(client: DesktopClient, data: Snapshot) {
  if (data.gemini.usage.length || data.gemini.state !== "available" || process.env.ELPIS_NO_AGY) {
    readings.delete(client);
    return data;
  }
  let reading = readings.get(client);
  if (!reading || Date.now() >= reading.expires) {
    const next: Reading = { expires: Date.now() + 300_000, limits: [] };
    readings.set(client, next);
    const binary = process.env.AGY_BIN || join(homedir(), ".local", "bin", "agy");
    void execute(binary, ["--print", "/usage", "--output-format", "json"], {
      cwd: homedir(), timeout: 15_000, maxBuffer: 256_000,
    }).then(({ stdout }) => {
      if (readings.get(client) !== next) return;
      next.limits = antigravityLimits(stdout);
      if (next.limits.length) client.emit("event", { type: "account", data: { method: "account/rateLimits/updated" } });
    }).catch(() => { /* The sidebar displays the unreported state until a later refresh. */ });
    reading = next;
  }
  return reading.limits.length
    ? { ...data, gemini: { ...data.gemini, state: "connected", usage: reading.limits } }
    : data;
}
