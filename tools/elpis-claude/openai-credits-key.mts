// The bridge checks availability without initializing the credit adapter or its SDK.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";

const keyFile = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "elpis", "openai-credits.env");
export const hasCreditKey = () => Boolean(process.env.OPENAI_CREDITS_API_KEY?.trim() || existsSync(keyFile()));

export function readCreditKey() {
  const direct = process.env.OPENAI_CREDITS_API_KEY?.trim();
  if (direct) return direct;
  try {
    return parseEnv(readFileSync(keyFile(), "utf8")).OPENAI_API_KEY?.trim() || undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
