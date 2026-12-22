import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "@typescript/typescript6";

// The shared library-count rule cannot distinguish new artwork from an old library import.
const vendor = /^(?:lucide(?:-react)?|@phosphor-icons\/react|react-icons|@heroicons\/react|@tabler\/icons-react|@radix-ui\/react-icons|@mui\/icons-material)(?:\/|$)/;
const legacy = new Set<string>();
const file = readFileSync("scripts/legacy-lucide.txt", "utf8");
for (const row of file.trim().split(/\r?\n/)) {
  const [path, ...names] = row.split(/\s+/);
  for (const name of names) legacy.add(path + " " + name);
}

function check(path: string, text: string) {
  if (!/lucide|icons|heroicons/i.test(text)) return;
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  function visit(node: ts.Node) {
    if (!ts.isStringLiteralLike(node) || !vendor.test(node.text)) {
      ts.forEachChild(node, visit);
      return;
    }
    const parent = node.parent;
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
    } else if (ts.isExportDeclaration(parent) || ts.isExternalModuleReference(parent)
      || (ts.isCallExpression(parent) && (parent.expression.kind === ts.SyntaxKind.ImportKeyword
        || (ts.isIdentifier(parent.expression) && parent.expression.text === "require")))) {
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
