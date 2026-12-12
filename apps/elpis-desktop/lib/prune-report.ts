import { parseDiff } from "./diff.ts";

export type ReportTool = { title: string; summary: string; original: string; compact: string | null; diff: string | null };
export type PruneReport = { title: string; summary: string; tools: ReportTool[] };

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const fold = (title: string, text: string) => `<details><summary>${escape(title)}</summary><pre>${escape(text)}</pre></details>`;

/** An offline document. Tool output and titles are text, even when they contain markup. */
export function pruneReportHtml(report: PruneReport): string {
  const tools = report.tools.map(tool => {
    const lines = parseDiff(tool.diff ?? "").filter(line => line.kind === "add" || line.kind === "del" || line.kind === "ctx");
    const changes = lines.map(line => `<span class="${line.kind}">${line.kind === "del" ? "−" : "+"} ${escape(line.text)}</span>`).join("\n");
    const comparison = changes
      ? `<details><summary>What changed</summary><p>− removed · + admitted or retained</p><pre>${changes}</pre></details>`
      : "";
    const admitted = tool.compact === null ? "" : fold("Admitted output", tool.compact);
    return `<section><h2>${escape(tool.title)}</h2><p>${escape(tool.summary)}</p>${comparison}${fold("Original output", tool.original)}${admitted}</section>`;
  }).join("");
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(report.title)} · Smart Prune</title><style>
:root{font:100%/1.55 system-ui;color-scheme:light dark}
body{margin:auto;max-width:58rem;padding:2rem 1rem;overflow-wrap:anywhere}
section{border-top:1px solid GrayText;margin-top:1.5rem}
summary{cursor:pointer;font-weight:600;padding:.5rem 0}
pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#19232e;color:#f6f7fa;border-radius:.5rem;padding:1rem}
.del{color:#ffaaa8}.add,.ctx{color:#9ce6b8}summary:focus-visible{outline:2px solid Highlight}
</style><main><p>Elpis · Smart Prune</p><h1>${escape(report.title)}</h1><p>${escape(report.summary)}</p>${tools}</main></html>`;
}

export function savePruneReport(report: PruneReport) {
  const url = URL.createObjectURL(new Blob([pruneReportHtml(report)], { type: "text/html;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = (report.title.replace(/[^\p{L}\p{N} _-]+/gu, "").trim().slice(0, 64) || "Smart Prune") + " — Smart Prune.html";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
