import fs from 'node:fs';

// A polled append-only log can end mid-write. Only the newline commits a record.
export function fixtureLog<T = Record<string, unknown>>(file: string): T[] {
  if (!fs.existsSync(file)) return [];
  const records = fs.readFileSync(file, 'utf8').split('\n');
  records.pop();
  return records.filter(Boolean).map(line => JSON.parse(line));
}
