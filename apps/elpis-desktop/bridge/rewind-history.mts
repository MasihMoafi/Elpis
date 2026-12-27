import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";

type Thread = {
  id: string;
  name?: string | null | undefined;
  preview?: string | null | undefined;
  model?: string | null | undefined;
  modelProvider?: string | undefined;
};
type State = {
  original: string;
  prefix: string;
  current: string;
  action: string;
  tips: Record<string, string | null>;
  continuation?: { turnId: string; inherited: string[]; messageId?: string };
  invalid?: boolean;
  hidden?: boolean;
};
type Rpc = (
  method: string,
  body: Record<string, unknown>,
) => Promise<{ data?: { id?: string; status?: string }[]; thread?: Thread }>;

/** Native forks retain model-visible tool history. Only one checkpoint is visible at a time. Undo/redo swaps
 * conversations, never files, until another turn is sent. */
export class RewindHistory {
  home: string;
  rpc: Rpc;
  constructor(home: string, rpc: Rpc) {
    this.home = home;
    this.rpc = rpc;
  }
  file(id: string) {
    return path.join(this.home, "history", `${createHash("sha256").update(id).digest("hex")}.json`);
  }
  async read(id: string): Promise<State | null> {
    return JSON.parse(
      await fs.readFile(this.file(id), "utf8").catch(error => {
        if (error.code === "ENOENT") return "null";
        throw error;
      }),
    );
  }
  async save(state: State) {
    await fs.mkdir(path.join(this.home, "history"), { recursive: true, mode: 0o700 });
    for (const id of [state.original, state.prefix]) {
      const file = this.file(id),
        temporary = `${file}.${randomUUID()}.tmp`;
      await fs.writeFile(temporary, JSON.stringify(state), { mode: 0o600 });
      await fs.rename(temporary, file);
    }
  }
  async tip(id: string) {
    const page = await this.rpc("thread/turns/list", {
      threadId: id,
      limit: 1,
      sortDirection: "desc",
      itemsView: "notLoaded",
    });
    if (!Array.isArray(page.data)) throw new Error("Could not verify the conversation checkpoint.");
    if (page.data[0]?.status === "inProgress") throw new Error("Rewind is unavailable while Elpis is working.");
    return page.data[0]?.id ?? null;
  }
  async status(id: string) {
    const state = await this.read(id);
    if (!state || state.invalid || state.current !== id) return null;
    if ((await this.tip(id)) !== state.tips[id]) return null;
    return { action: state.action };
  }
  async invalidate(id: string) {
    const state = await this.read(id);
    if (state && !state.invalid) {
      state.invalid = true;
      await this.save(state);
      if (state.current === id && state.prefix === id && state.continuation)
        return { original: state.original, ...state.continuation };
    }
  }
  async hide(id: string, hidden: boolean) {
    const state = await this.read(id);
    if (state && state.current === id) {
      state.hidden = hidden;
      await this.save(state);
    }
  }
  async currentIds() {
    const directory = path.join(this.home, "history"),
      ids = new Set<string>();
    const files = await fs.readdir(directory).catch(error => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    for (const file of files.filter(name => name.endsWith(".json"))) {
      const state = await fs
        .readFile(path.join(directory, file), "utf8")
        .then(JSON.parse)
        .catch(() => null);
      if (typeof state?.current !== "string" || ids.has(state.current)) continue;
      const current = await this.read(state.current).catch(() => null);
      if (current && current.current === state.current && !current.hidden) ids.add(state.current);
    }
    return [...ids];
  }
  async restore(
    thread: Thread,
    beforeTurnId: string,
    restoreFiles: (id: string) => Promise<unknown>,
    inherited?: string[],
    beforeUserMessageId?: string,
  ) {
    const tip = await this.tip(thread.id);
    const fork = await this.rpc("thread/fork", {
      threadId: thread.id,
      beforeTurnId,
      ...(beforeUserMessageId ? { beforeUserMessageId } : {}),
      excludeTurns: true,
      ...(thread.model ? { model: thread.model } : {}),
      ...(thread.modelProvider ? { modelProvider: thread.modelProvider } : {}),
    });
    if (!fork.thread?.id || fork.thread.id === thread.id)
      throw new Error("Could not preserve this conversation for Undo rewind.");
    const forkThread = fork.thread;
    try {
      const name =
        thread.name?.trim() ||
        String(thread.preview || "Chat")
          .split("\n")[0]!
          .slice(0, 120);
      await this.rpc("thread/name/set", { threadId: forkThread.id, name });
      forkThread.name = name;
      const prefixTip = await this.tip(forkThread.id);
      // Older engines ignore unknown fields. Never switch to a fork that dropped the whole turn.
      if (beforeUserMessageId && prefixTip !== beforeTurnId)
        throw new Error("The running engine cannot rewind individual follow-ups. Your original chat is unchanged.");
      if ((await this.tip(thread.id)) !== tip) throw new Error("The conversation changed. Close Rewind and try again.");
      await restoreFiles(forkThread.id);
      const state = {
        original: thread.id,
        prefix: forkThread.id,
        current: forkThread.id,
        action: "undo",
        ...(inherited ? {
          continuation: { turnId: beforeTurnId, inherited, ...(beforeUserMessageId ? { messageId: beforeUserMessageId } : {}) },
        } : {}),
        tips: { [thread.id]: tip, [forkThread.id]: prefixTip },
      };
      await this.save(state);
      await this.rpc("thread/archive", { threadId: thread.id });
      return { thread: forkThread, undo: "undo" };
    } catch (error) {
      await this.rpc("thread/archive", { threadId: forkThread.id }).catch(() => {});
      throw error;
    }
  }
  async toggle(id: string, action: string) {
    const state = await this.read(id);
    if (!state || state.invalid || state.current !== id || state.action !== action)
      throw new Error("This rewind is no longer available.");
    if ((await this.tip(id)) !== state.tips[id])
      throw new Error("Couldn’t undo this rewind because a message was sent after it.");
    const target = action === "undo" ? state.original : state.prefix;
    if ((await this.tip(target)) !== state.tips[target])
      throw new Error("The saved conversation changed. This rewind is no longer available.");
    const result = await this.rpc("thread/unarchive", { threadId: target });
    try {
      await this.rpc("thread/archive", { threadId: id });
    } catch (error) {
      await this.rpc("thread/archive", { threadId: target }).catch(() => {});
      throw error;
    }
    state.current = target;
    state.action = action === "undo" ? "redo" : "undo";
    await this.save(state);
    return { thread: result.thread as Thread, undo: state.action };
  }
}
