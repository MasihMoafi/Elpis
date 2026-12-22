import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

// Shared earlier turns can appear on several branches. threadId is the last one visited.
type Version = { threadId: string; turnId: string; messageId?: string; branches?: string[] };
type VersionState = { groups: Version[][]; listed: string[] };

function contains(version: Version, id: string) {
  return version.threadId === id || version.branches?.includes(id);
}

function prefer(version: Version, id: string) {
  if (version.threadId === id) return;
  version.branches = [version.threadId, ...(version.branches ?? []).filter(other => other !== id)];
  version.threadId = id;
}

function appendVersion(state: VersionState, original: Version, threadId: string, turnId: string | null | undefined) {
  let group = state.groups.find(versions =>
    versions.some(version => contains(version, original.threadId) && version.turnId === original.turnId &&
      version.messageId === original.messageId),
  );
  if (!group) {
    group = [original];
    state.groups.push(group);
  }
  if (turnId) group.push({ threadId, turnId });
}

/** ChatGPT's ‹ 1/2 › on an edited message. Editing keeps the chat as it was in an archived copy (a native fork), so every
 * version of a message is a chat: `groups` lists them oldest first as { threadId, turnId }. `listed` holds chats the
 * engine does not list by itself (a fork has no first message of its own until its next turn). */
export class MessageVersions {
  file: string;
  queue: Promise<unknown>;
  constructor(file: string) {
    this.file = file;
    this.queue = Promise.resolve();
  }
  async read() {
    const state = (await fs
      .readFile(this.file, "utf8")
      .then(JSON.parse)
      .catch(error => {
        if (error.code === "ENOENT") return null;
        throw error;
      })) as Partial<VersionState> | null;
    return {
      groups: Array.isArray(state?.groups) ? state.groups : [],
      listed: Array.isArray(state?.listed) ? state.listed : [],
    };
  }
  update<T>(change: (state: VersionState) => T) {
    const run = this.queue.then(async () => {
      const state = await this.read();
      const result = change(state);
      await fs.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
      const temporary = `${this.file}.${randomUUID()}.tmp`;
      await fs.writeFile(temporary, JSON.stringify(state), { mode: 0o600 });
      await fs.rename(temporary, this.file);
      return result;
    });
    this.queue = run.catch(() => {});
    return run;
  }
  /** `threadId`'s turn `turnId` was replaced by `newTurnId`; `copyId` now holds the turns `moved` from it (that turn on). */
  record(threadId: string, turnId: string, copyId: string, newTurnId: string | null | undefined, moved: string[]) {
    const movedIds = new Set(moved);
    return this.update(state => {
      for (const version of state.groups.flat()) {
        if (!contains(version, threadId)) continue;
        prefer(version, threadId);
        if (movedIds.has(version.turnId)) version.threadId = copyId;
        else (version.branches ??= []).push(copyId);
      }
      appendVersion(state, { threadId: copyId, turnId }, threadId, newTurnId);
    });
  }
  /** A rewind keeps the original chat intact. Its first new prompt starts a sibling version. */
  continued(original: string, turnId: string, prefix: string, newTurnId: string, inherited: string[], messageId?: string) {
    return this.update(state => {
      const retained = new Set(inherited);
      for (const version of state.groups.flat()) {
        if (!contains(version, original)) continue;
        if (version.turnId === turnId && messageId && !version.messageId) prefer(version, prefix);
        else if (version.turnId === turnId) prefer(version, original);
        else if (retained.has(version.turnId)) prefer(version, prefix);
      }
      appendVersion(state, { threadId: original, turnId, ...(messageId ? { messageId } : {}) }, prefix, newTurnId);
    });
  }
  switched(from: string, to: string) {
    return this.update(state => {
      for (const version of state.groups.flat()) {
        if (contains(version, to)) prefer(version, to);
        else if (contains(version, from)) prefer(version, from);
      }
      state.listed = state.listed.filter(id => id !== from && id !== to);
      state.listed.push(to);
    });
  }
  /** The versions shown under this chat's messages: [{ turnId, index, count, previous, next }]. */
  async of(threadId: string) {
    const { groups } = await this.read();
    return groups.flatMap(group =>
      group.flatMap((version, at) =>
        contains(version, threadId)
          ? [
              {
                turnId: version.turnId,
                ...(version.messageId ? { messageId: version.messageId } : {}),
                index: at + 1,
                count: group.length,
                ...(at > 0 ? { previous: group[at - 1]!.threadId } : {}),
                ...(at < group.length - 1 ? { next: group[at + 1]!.threadId } : {}),
              },
            ]
          : [],
      ),
    );
  }
  listed() {
    return this.read().then(state => state.listed);
  }
  list(id: string, shown: boolean) {
    return this.update(state => {
      state.listed = state.listed.filter(other => other !== id);
      if (shown) state.listed.push(id);
    });
  }
}
