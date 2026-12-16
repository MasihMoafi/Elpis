/** After a dollar: a number, then what shows it is an amount of money and not the start of a formula. */
const AMOUNT =
  /^\d[\d,]*(?:\.\d+)?(?:[kKmMbB]\b)?(?:$|\*\*|[.,;:!?)\]]+(?:\s|$)|\s+(?:\*\*|[^\s+\-=<>*/^\\×·])|\s*$|[-–]\$|\/[A-Za-z])/;

export function isCurrency(part: string, at: number) {
  // A compact fraction with its own closing dollar ($1/x$) is not a rate ($5/month).
  return AMOUNT.test(part.slice(at + 1, at + 40)) && !/^\d+(?:\.\d+)?\/[^\s$]+\$(?!\d)/.test(part.slice(at + 1));
}

/**
 * A dollar that is not the edge of a formula is written as money: `\$`. Two rules decide. A dollar followed by a
 * number and then a word, a bold mark, the end of the sentence or a range ("$5-$10") is an amount. Of the dollars
 * left, a formula opens at one followed by a character that is not a space, and closes at the next one that follows
 * such a character and is not itself followed by a digit (Pandoc's rule); a dollar with no partner is money too.
 * Without this, "about $0.34 … around $0.70" rendered as one italic formula with its words run together (11 Nov,
 * Masih's screenshot).
 */
function money(part: string): string {
  const single = (at: number) => part[at] === "$" && part[at - 1] !== "\\" && part[at - 1] !== "$" && part[at + 1] !== "$";
  const escaped = new Set<number>();
  const dollars: number[] = [];
  for (let at = 0; at < part.length; at++) {
    if (!single(at)) continue;
    if (isCurrency(part, at)) escaped.add(at);
    else dollars.push(at);
  }
  for (let i = 0; i < dollars.length; i++) {
    const open = dollars[i]!;
    const opens = /\S/.test(part[open + 1] ?? "");
    const close = opens
      ? dollars.slice(i + 1).findIndex(at => {
          // A formula stays inside its paragraph.
          if (part.slice(open, at).includes("\n\n")) return false;
          return /\S/.test(part[at - 1] ?? "") && !/\d/.test(part[at + 1] ?? "");
        })
      : -1;
    if (close < 0) escaped.add(open);
    else i += close + 1;
  }
  if (!escaped.size) return part;
  // replace offsets use the same UTF-16 indices as the scan, including after emoji.
  return part.replace(/\$/g, (char, at: number) => escaped.has(at) ? "\\$" : char);
}

// Let Markdown consume the quote prefix on each line. Moving the opening fence outside
// the quote would turn the remaining prefixes into greater-than signs inside the formula.
function bracketDisplay(match: string, math: string, offset: number, source: string): string {
  const line = source.slice(source.lastIndexOf("\n", offset - 1) + 1, offset);
  const quote = line.match(/^[ \t]*(?:>[ \t]*)+/)?.[0];
  if (!quote) return `\n$$\n${math.trim()}\n$$\n`;
  const open = line === quote ? "$$" : `\n${quote}$$`;
  const body = /^[ \t]*\r?\n/.test(math) ? math : `\n${quote}${math.trimStart()}`;
  const content = /\n[ \t]*(?:>[ \t]*)+$/.test(body) ? body : `${body.trimEnd()}\n${quote}`;
  const rest = source[offset + match.length];
  return open + content + "$$" + (rest && rest !== "\n" && rest !== "\r" ? `\n${quote}` : "");
}

/** Models write math as \( … \) and \[ … \] as often as $ … $ and $$ … $$; remark-math reads only dollars, so the
 * bracket forms become dollars everywhere except inside code, a line that is only $$ … $$ is a display formula, and
 * a dollar of an amount of money is no formula. */
export function dollarMath(text: string): string {
  if (!text.includes("\\(") && !text.includes("\\[") && !text.includes("$")) return text;
  let result = "";
  let start = 0;
  for (const range of codeRanges(text)) {
    result += prose(text.slice(start, range.start)) + text.slice(range.start, range.end);
    start = range.end;
  }
  return result + prose(text.slice(start));
}

/** A fenced block includes shorter runs of its marker and, while open, the rest of the message. */
export function* codeRanges(text: string) {
  const code = /^[ \t]*(?:>[ \t]*)*(`{3,}|~{3,})([^\n]*)|(?<!`)(`+)(?!`)[^\n]*?(?<!`)\3(?!`)/gm;
  let fence: string | undefined;
  let start = 0;
  for (const match of text.matchAll(code)) {
    const marker = match[1];
    if (fence) {
      if (!marker?.startsWith(fence) || match[2]?.trim()) continue;
      fence = undefined;
    } else {
      start = match.index;
      fence = marker;
      if (fence) continue;
    }
    yield { start, end: match.index + match[0].length };
  }
  if (fence) yield { start, end: text.length };
}

function prose(part: string): string {
  // Only original dollars can mean currency. Explicit \(1/x\) and \(2 x\)
  // would otherwise look like a price per unit or an amount followed by a word.
  return money(part)
    .replace(/^([ \t]*(?:>[ \t]*)*)\$\$([^\n]+?)\$\$[ \t]*$/gm, (_, prefix: string, math: string) =>
      `${prefix}$$\n${prefix}${math.trim()}\n${prefix}$$`)
    .replace(/\\\[([\s\S]+?)\\\]/g, bracketDisplay)
    .replace(/\\\(([\s\S]+?)\\\)/g, (_, math: string) => `$${math.trim()}$`);
}
