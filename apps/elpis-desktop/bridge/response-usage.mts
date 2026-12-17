import { existsSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker, parentPort, workerData } from "node:worker_threads";

export type UsageDay = {
  day: string;
  agent: number;
  requests: number;
  cached: number;
  fresh: number;
  output: number;
};

function readUsage(file: string) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='response_usage'").get()) return null;
    return db.prepare(`
      SELECT date(completed_at,'unixepoch','localtime') AS day, agent,
             count(*) AS requests, sum(cached_tokens) AS cached,
             sum(input_tokens - cached_tokens) AS fresh, sum(output_tokens) AS output
      FROM response_usage GROUP BY day, agent ORDER BY day DESC, agent
    `).all();
  } finally {
    db.close();
  }
}

if (parentPort && workerData?.usageFile) parentPort.postMessage(readUsage(workerData.usageFile));

export async function responseUsage(home: string): Promise<UsageDay[] | null> {
  const file = path.join(home, "state_5.sqlite");
  if (!existsSync(file)) return null;
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { usageFile: file } });
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", () => reject(Error("The usage reader exited without a result.")));
  });
}
