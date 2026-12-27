import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "@typescript/typescript6";

// The shared library-count rule cannot distinguish new artwork from an old library import.
const vendor = /^(?:lucide(?:-react)?|@phosphor-icons\/react|react-icons|@heroicons\/react|@tabler\/icons-react|@radix-ui\/react-icons|@mui\/icons-material)(?:\/|$)/;
// These Base UI primitives have desktop wrappers that own focus, shape and disabled states.
const control = /^@base-ui\/react\/(alert-dialog|button|checkbox|combobox|input|popover|select|slider|switch|tooltip)(?:\/|$)/;
const legacy = new Set<string>();
const file = readFileSync("scripts/legacy-lucide.txt", "utf8");
for (const row of file.trim().split(/\r?\n/)) {
  const [path, ...names] = row.split(/\s+/);
  for (const name of names) legacy.add(path + " " + name);
}

function check(path: string, text: string) {
  if (!/lucide|icons|heroicons|@base-ui\/react/i.test(text)) return;
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  function visit(node: ts.Node) {
    if (!ts.isStringLiteralLike(node)) {
      ts.forEachChild(node, visit);
      return;
    }
    const parent = node.parent;
    const indirect = ts.isExportDeclaration(parent) || ts.isExternalModuleReference(parent)
      || (ts.isCallExpression(parent) && (parent.expression.kind === ts.SyntaxKind.ImportKeyword
        || (ts.isIdentifier(parent.expression) && parent.expression.text === "require")));
    if (!ts.isImportDeclaration(parent) && !indirect) return;
    const primitive = control.exec(node.text)?.[1];
    if (primitive && !path.startsWith("components/ui/")) {
      if (ts.isImportDeclaration(parent)) {
        const clause = parent.importClause;
        const names = clause?.namedBindings;
        if (clause?.isTypeOnly || (!clause?.name && names && ts.isNamedImports(names) && names.elements.every(item => item.isTypeOnly))) return;
      }
      if (ts.isExportDeclaration(parent)) {
        const names = parent.exportClause;
        if (parent.isTypeOnly || (names && ts.isNamedExports(names) && names.elements.every(item => item.isTypeOnly))) return;
      }
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
      console.error(`${path}:${line} — use @/components/ui/${primitive} for shared desktop control states. See DESIGN.md.`);
      process.exitCode = 1;
      return;
    }
    if (!vendor.test(node.text)) return;
    const reject = (name: string) => {
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
      console.error(`${path}:${line} — ${name} needs an original icon from @/components/elpis-icons. See DESIGN.md.`);
      process.exitCode = 1;
    };
    if (ts.isImportDeclaration(parent)) {
      const clause = parent.importClause;
      const bindings = clause?.namedBindings;
      if (node.text !== "lucide-react" || clause?.name || !bindings || !ts.isNamedImports(bindings)) {
        reject(node.text);
        return;
      }
      for (const item of bindings.elements) {
        const name = (item.propertyName ?? item.name).text;
        if (!legacy.delete(path + " " + name)) reject(name);
      }
    } else {
      reject(node.text);
    }
  }
  visit(source);
}

for (const dir of ["app", "components", "lib"]) {
  for (const filename of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
    if (!/\.[cm]?[jt]sx?$/.test(filename)) continue;
    const path = join(dir, filename).replaceAll("\\", "/");
    check(path, readFileSync(path, "utf8"));
  }
}
for (const unused of legacy) {
  console.error(`Remove retired import from scripts/legacy-lucide.txt — ${unused}`);
  process.exitCode = 1;
}
