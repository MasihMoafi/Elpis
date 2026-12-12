import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("the desktop follows the shared design rules", () => {
  const script = new URL("../scripts/ui-lint.mts", import.meta.url);
  const run = spawnSync(process.execPath, [fileURLToPath(script)], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
});

test("the shared rules run in a clean checkout and catch a new violation", t => {
  const root = mkdtempSync(join(tmpdir(), "elpis-ui-rules-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const scripts = join(root, "scripts");
  mkdirSync(scripts);
  for (const script of ["ui-lint.mts", "ui-lint.generated.mjs"]) {
    cpSync(new URL("../scripts/" + script, import.meta.url), join(scripts, script));
  }
  writeFileSync(join(root, "ui-check.json"), JSON.stringify({ src: ["components"] }));
  const check = () => spawnSync(process.execPath, [join(scripts, "ui-lint.mts")], { cwd: root, encoding: "utf8" });
  const missing = check();
  assert.equal(missing.status, 2, "missing source must not count as a clean check");
  assert.match(missing.stderr, /components/);
  mkdirSync(join(root, "components"));
  const file = join(root, "components", "note.css");
  writeFileSync(file, ".note { color:var(--foreground); overflow:auto; }");
  const valid = check();
  assert.equal(valid.status, 0, valid.stdout + valid.stderr);
  writeFileSync(file, ".note { color:#abcdef; overflow:scroll; }");
  const invalid = check();
  assert.equal(invalid.status, 1);
  assert.match(invalid.stdout, /R4 .*note\.css/);
  assert.match(invalid.stdout, /R1 .*note\.css/);
});
