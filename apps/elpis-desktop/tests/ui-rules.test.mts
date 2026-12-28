import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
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
  // The primitive may own the native element. Recreating it in a screen is a regression,
  // even when an older installation has a stale allowance for this exact path.
  const kit = join(root, "components", "ui");
  mkdirSync(kit);
  writeFileSync(join(kit, "button.tsx"), "export const Button = () => <button>Review</button>;");
  const page = join(root, "components", "review.tsx");
  writeFileSync(page, "export const Review = () => <button>Review</button>;");
  const key = "R5|components/review.tsx|hand-written control; use the shadcn/ui component from components/ui";
  writeFileSync(join(root, "ui-check.known.json"), JSON.stringify({ [key]: 1 }));
  const bypass = check();
  assert.equal(bypass.status, 1);
  assert.match(bypass.stdout, /R5 .*review\.tsx/);
  writeFileSync(page, "import { Button } from './ui/button'; export const Review = () => <Button />;");
  const file = join(root, "components", "note.css");
  writeFileSync(file, ".note { color:var(--foreground); overflow:auto; }");
  const valid = check();
  assert.equal(valid.status, 0, valid.stdout + valid.stderr);
  writeFileSync(file, ".note { color:#abcdef; overflow:scroll; }");
  const invalid = check();
  assert.equal(invalid.status, 1);
  assert.match(invalid.stdout, /R4 .*note\.css/);
  assert.match(invalid.stdout, /R1 .*note\.css/);

  // Theme sheets also contain screen styles. Only token definitions own literal values.
  writeFileSync(join(root, "ui-check.json"), JSON.stringify({ src: ["components"], themeFiles: ["components/theme.css"] }));
  const theme = join(root, "components", "theme.css");
  writeFileSync(theme, ":root { --ink: #123456; --text-sm: .8125rem; }\n.note { color: #123456; }");
  writeFileSync(file, ".local-audio-bar { font-size: 13px; }\n.local-audio-time { font-size:\n  .75rem; }");
  appendFileSync(file, '\n.loading { font:12px/18px Arial, sans-serif; }');
  mkdirSync(join(root, 'public'));
  const adapter = join(root, 'public/trajectory-appearance.css');
  writeFileSync(adapter, 'body { font-family: "Unrelated Font"; }');
  mkdirSync(join(root, 'desktop'));
  const overlay = join(root, 'desktop/overlay.html');
  writeFileSync(overlay, '<style>\n.hint { font:13px/1.3 Inter; }\n</style>');
  const wire = join(root, 'components/wire.tsx');
  writeFileSync(wire, 'export const Wire = () => <Edge labelStyle={{ fontSize: 12 }} />;');
  const fixed = check();
  assert.equal(fixed.status, 1, fixed.stdout + fixed.stderr);
  assert.match(fixed.stdout, /R4 .*theme\.css:2/);
  assert.match(fixed.stdout, /font-size .*note\.css:1/);
  assert.match(fixed.stdout, /font-size .*note\.css:2/);
  writeFileSync(theme, ":root { --ink: #123456; --text-sm: .8125rem; }\n.note { color: var(--ink); }");
  assert.match(fixed.stdout, /font-size .*note\.css:4/);
  assert.match(fixed.stdout, /font-family .*trajectory-appearance\.css:1/);
  assert.match(fixed.stdout, /font-size .*overlay\.html:2/);
  assert.match(fixed.stdout, /font-role .*wire\.tsx:1/);
  writeFileSync(overlay, '<style>.hint { font:var(--text-sm)/1.3 var(--ui-font); }</style>');
  writeFileSync(wire, 'export const Wire = () => <Edge className="text-xs" />;');
  writeFileSync(adapter, 'body { font:var(--report-text); } input { font-family:inherit; }');
  // Past regression: a custom label split the row and removed the group's alignment box.
  writeFileSync(file, `.composer-controls:is([data-labeled-controls], :not(:has(.composer-plus))) {
    flex-wrap:wrap;
    & .composer-actions { display: contents; }
  }
  @container composer (max-width:330px) { .composer-controls { flex-flow:row wrap-reverse } }`);
  const split = check();
  assert.equal(split.status, 1, split.stdout + split.stderr);
  assert.match(split.stdout, /composer-row .*note\.css:1/);
  assert.match(split.stdout, /composer-actions .*note\.css:3/);
  assert.match(split.stdout, /composer-row .*note\.css:5/);
  writeFileSync(file, `.composer-controls { flex-wrap:nowrap; }
    .composer-actions { display:flex; margin-inline-start:auto; }
    .attachment-list { flex-flow:row wrap; }
    /* .composer-actions { display:contents; } .old { font-size: 13px; } */
    .note { font-size:var(--text-sm); } .icon { font-size:0; }`);
  const themed = check();
  assert.equal(themed.status, 0, themed.stdout + themed.stderr);
});

test("checker sync follows the owner commit through a link and rejects damaged offline copies", t => {
  const home = mkdtempSync(join(tmpdir(), "elpis-lint-sync-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const owner = join(home, "owner");
  const source = join(home, "Desktop/p/agent-home/dev/ui-check");
  mkdirSync(source, { recursive: true });
  mkdirSync(owner);
  symlinkSync(join(owner, "lint.mjs"), join(source, "lint.mjs"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: owner });
  git("init", "--quiet");
  writeFileSync(join(owner, "lint.mjs"), "export const version = 1;");
  git("add", "lint.mjs");
  const commit = () => git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "rules");
  commit();
  writeFileSync(join(owner, "lint.mjs"), "private draft");
  cpSync(new URL("../scripts/ui-lint-sync.mts", import.meta.url), join(home, "sync.mts"));
  const run = (arg: string) => spawnSync(process.execPath, ["sync.mts", arg], {
    cwd: home, encoding: "utf8", env: { ...process.env, HOME: home },
  }).status;
  assert.equal(run("--write"), 0);
  const copy = join(home, "ui-lint.generated.mjs");
  assert.match(readFileSync(copy, "utf8"), /version = 1;/);
  assert.equal(run("--check"), 0);
  git("add", "lint.mjs");
  commit();
  assert.equal(run("--check"), 1);
  renameSync(source, join(home, "disconnected"));
  assert.equal(run("--check"), 0);
  appendFileSync(copy, "unexpected");
  assert.equal(run("--check"), 1);
});

function importFixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "elpis-imports-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  for (const dir of ["app", "components", "scripts", "lib"]) mkdirSync(join(root, dir));
  const baseline = join(root, "scripts/legacy-lucide.txt");
  writeFileSync(baseline, "");
  const check = () => spawnSync(process.execPath, [
    fileURLToPath(new URL("../scripts/check-icon-imports.mts", import.meta.url)),
  ], { cwd: root, encoding: "utf8" });
  return { root, baseline, check };
}

test("the icon check catches the old queue Send icon and lets the shared one replace it", t => {
  const { root, baseline, check } = importFixture(t);
  writeFileSync(baseline, "components/queued-follow-ups.tsx LoaderCircle\n");
  const queue = join(root, "components/queued-follow-ups.tsx");
  writeFileSync(queue, 'import { LoaderCircle, SendHorizontal as Send } from "lucide-react";');
  const old = check();
  assert.equal(old.status, 1);
  assert.match(old.stderr, /queued-follow-ups.*SendHorizontal.*elpis-icons/);
  writeFileSync(queue, 'import { LoaderCircle } from "lucide-react"; import { SendIcon } from "@/components/elpis-icons";');
  const valid = check();
  assert.equal(valid.status, 0, valid.stderr);
  writeFileSync(join(root, "lib", "escape.ts"), 'export * from "lucide-react"; const other = import("lucide-react");');
  const bypass = check();
  assert.equal(bypass.status, 1);
  assert.equal(bypass.stderr.match(/escape\.ts/g)?.length, 2);
  writeFileSync(queue, 'import { SendIcon } from "@/components/elpis-icons";');
  writeFileSync(join(root, "lib", "escape.ts"), "");
  assert.match(check().stderr, /retired import.*LoaderCircle/);
});

test("screens use the shared controls while their wrappers can import Base UI", t => {
  const { root, check } = importFixture(t);
  const kit = join(root, "components", "ui");
  mkdirSync(kit);
  writeFileSync(join(kit, "button.tsx"), 'import { Button as Primitive } from "@base-ui/react/button";');
  const page = join(root, "components", "review.tsx");
  writeFileSync(page, [
    'import { Button as BareButton } from "@base-ui/react/button";',
    'export { Switch as BareSwitch } from "@base-ui/react/switch";',
    'const input = import("@base-ui/react/input");',
  ].join("\n"));
  const primitives = check();
  assert.equal(primitives.status, 1);
  assert.match(primitives.stderr, /review\.tsx:1 .*components\/ui\/button/);
  assert.match(primitives.stderr, /review\.tsx:2 .*components\/ui\/switch/);
  assert.match(primitives.stderr, /review\.tsx:3 .*components\/ui\/input/);
  writeFileSync(page, [
    'import { Button } from "@/components/ui/button";',
    'import type { Switch } from "@base-ui/react/switch";',
    'export { type Input } from "@base-ui/react/input";',
    'import { Tabs } from "@base-ui/react/tabs";',
  ].join("\n"));
  const shared = check();
  assert.equal(shared.status, 0, shared.stderr);
});
