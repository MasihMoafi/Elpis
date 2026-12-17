// Spoken shorthand is display-only. Keep each token bounded and never evaluate pasted text.
const group = String.raw`\([ \t]*[+\-]?(?:\d{1,20}|[a-z])(?:[ \t]*[+\-][ \t]*(?:\d{1,20}|[a-z])){0,6}[ \t]*\)`;
const value = String.raw`(?:\d{1,20}(?:\.\d{1,20})?|[a-z]|${group})`;
const root = String.raw`(?:sqrt|√)[ \t]*${value}`;
const atom = String.raw`(?:${root}|${value})`;
const power = String.raw`[ \t]*(?:\*\*|\^)[ \t]*-?${atom}`;
const term = String.raw`${atom}(?:${power})?`;
const formula = new RegExp(
  /(?<![\p{L}\p{N}_.\\$^/]|\*\*)/u.source +
  "(" + [
    // A mistyped second root is unambiguous in a root raised to a root.
    String.raw`${root}[ \t]*\*\*[ \t]*swqrt[ \t]*${value}`,
    String.raw`${term}[ \t]*\/[ \t]*${term}`,
    String.raw`${atom}${power}`,
    root,
    /[a-z][ \t]*(?:>=|<=)[ \t]*-?\d+(?:\.\d+)?/.source,
    /[a-z][ \t]*\*[ \t]*\([ \t]*[a-z][ \t]*[+\-][ \t]*(?:[a-z]|\d+)[ \t]*\)/.source,
  ].join("|") + ")" +
  /(?:[ \t]*=[ \t]*([a-z]|\d{1,20}))?(?:[ \t]*->[ \t]*([a-z]|\d{1,20}))?/.source +
  /(?![\p{L}\p{N}_]|\.\d|\*\*|\^|\/\w+\/)/u.source,
  "giu",
);

function texPower(raw: string) {
  const [base, exponent] = raw.trim().split(/[ \t]*(?:\*\*|\^)[ \t]*/);
  return texAtom(base!) + (exponent ? "^{" + texAtom(exponent) + "}" : "");
}

function texAtom(raw: string) {
  const match = /^(-?)(?:sw?qrt|√)[ \t]*(.+)$/i.exec(raw);
  if (!match) return raw;
  const argument = match[2]!;
  return match[1] + "\\sqrt{" + (argument.startsWith("(") ? argument.slice(1, -1) : argument) + "}";
}

export function* chatMath(text: string) {
  for (const match of text.matchAll(formula)) {
    const [raw, body, equals, arrow] = match;
    if (!body) continue;
    const slash = body.indexOf("/");
    // Leave dates, paths and everyday abbreviations alone.
    if (slash >= 0 && !/sqrt|√|\*\*|\^/i.test(raw)) continue;
    const tex = slash >= 0
      ? "\\frac{" + texPower(body.slice(0, slash)) + "}{" + texPower(body.slice(slash + 1)) + "}"
      : /[<>]=/.test(body) ? body.replace(">=", "\\ge ").replace("<=", "\\le ")
      : body.includes("*") && !body.includes("**") ? body.replace("*", "\\cdot ")
      : texPower(body);
    const source = tex + (equals ? " = " + equals : "") + (arrow ? " \\to " + arrow : "");
    yield { index: match.index, raw, source };
  }
}
