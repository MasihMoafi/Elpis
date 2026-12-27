import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

// One atomic file per chat: separate bridge connections never overwrite other chats' choices.
// Absence means inherit. Engine turn contexts alone cannot establish that the person chose a mode.
export class PermissionChoices {
  readonly directory: string;
  // All connections in this bridge must respect an applied restriction even if
  // its file could not be replaced. A failed write must never grant access.
  private readonly unsavedReadOnly = new Map<string, object>();
  constructor(home: string) { this.directory = path.join(home, 'permission-choices'); }
  file(id: string) {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,200}$/.test(id)) throw new Error('Invalid chat permission record');
    return path.join(this.directory, `${id}.json`);
  }
  async read(id: string) {
    let saved = null;
    try { saved = JSON.parse(await fs.readFile(this.file(id), 'utf8')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const restriction = this.unsavedReadOnly.get(id);
    return restriction ? { ...restriction } : saved;
  }
  async write(id: string, settings: unknown) {
    const file = this.file(id);
    const explicit = typeof settings === 'object' && settings !== null &&
      !('inherit' in settings && settings.inherit) && !('automatic' in settings && settings.automatic);
    if (explicit && 'permissions' in settings && settings.permissions === ':read-only') {
      this.unsavedReadOnly.set(id, { ...settings });
    }
    const restriction = this.unsavedReadOnly.get(id);
    const pending = `${file}.${randomUUID()}`;
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    await fs.writeFile(pending, JSON.stringify(settings), { mode: 0o600, flag: 'wx' });
    try { await fs.rename(pending, file); }
    catch (error) { await fs.unlink(pending).catch(() => {}); throw error; }
    if (explicit && this.unsavedReadOnly.get(id) === restriction) this.unsavedReadOnly.delete(id);
  }
}
