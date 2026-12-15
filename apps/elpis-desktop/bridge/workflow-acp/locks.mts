import fs from "node:fs/promises";
import { createRequire } from "node:module";
import { BridgeError } from "../validate.mts";

const { lock } = createRequire(import.meta.url)("proper-lockfile") as {
  lock(file: string, options: {
    realpath: false;
    retries: { retries: number; minTimeout: number; maxTimeout: number };
  }): Promise<() => Promise<void>>;
};

const validPid = (pid: number) => Number.isInteger(pid) && pid > 0 && pid <= 2147483647;

export const alive = (pid: number) => {
  if (!validPid(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
};

export const admissionGuard = (file: string) => lock(file, {
  realpath: false,
  retries: { retries: 40, minTimeout: 10, maxTimeout: 100 },
});

export async function acquireLock(file: string) {
  // Serialize the owner check and replacement across windows. The PID file outlives this guard.
  const release = await admissionGuard(file);
  try {
    const owner = await fs.readFile(file, "utf8").catch(error => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (owner !== null) {
      const pid = Number(owner);
      if (!validPid(pid) || String(pid) !== owner)
        throw new BridgeError("Cannot verify the workflow owner in this conversation", 409);
      if (alive(pid)) throw new BridgeError("A workflow is already running in this conversation", 409);
    }
    const temp = `${file}.tmp`;
    try {
      await fs.writeFile(temp, String(process.pid), { mode: 0o600 });
      await fs.rename(temp, file);
    } catch (error) {
      await fs.rm(temp, { force: true });
      throw error;
    }
  } finally {
    await release();
  }
}
