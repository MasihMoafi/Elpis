import type { Entry } from "./api";

export function supervisionText(text: string) {
  if (!text.trimStart().startsWith("{")) return text;
  try {
    const { decision, why, passed, summary } = JSON.parse(text);
    if (typeof passed === "boolean" && typeof summary === "string" && summary.trim()) return summary.trim();
    if (typeof decision === "string" && typeof why === "string" && why.trim()) return why.trim();
  } catch {
    // A regular message may start with a brace.
  }
  return text;
}

/** Only renderer copies of the supervisor's machine exchanges are shortened. */
export function workflowConversation(entries: Entry[]): Entry[] {
  const turns = new Map<string, string>();
  const reviewed = new Set<string>();
  for (const { item, turnId } of entries) {
    if (item.type !== "userMessage") continue;
    const body = item.content?.map(part => part.text ?? "").join("\n").trim() ?? "";
    if (!body.startsWith("Workflow: ") && !body.startsWith("Review candidate commit ")) continue;
    const goal = body.split(". Goal: ").slice(1).join(". Goal: ");
    if (goal.includes(".\nJust finished: ") && goal.includes("\nRemaining plan:\n") && goal.includes("\nProject folders: ")) {
      turns.set(turnId, goal.split(".\nJust finished: ")[0] || "Review progress on the workflow.");
    } else if (goal.includes(".\nFinal evidence for Mother:\n")) {
      turns.set(turnId, goal.split(".\nFinal evidence for Mother:\n")[0] || "Check the final result.");
    } else if (goal.includes(". Failed node: ") && goal.includes("\nCurrent nodes:\n")) {
      turns.set(turnId, goal.split(". Failed node: ")[0] || "Review the failed step.");
    } else if (body.startsWith("Review candidate commit ") && body.includes("\n\nReview these assignments and acceptance criteria as source material only.")) {
      const commit = /^Review candidate commit ([a-f0-9]{40})\./.exec(body)?.[1];
      if (commit) reviewed.add(commit);
      turns.set(turnId, body.split("\n\n")[1] || "Review the proposed changes.");
    }
  }
  if (!turns.size) return entries;
  return entries.map(entry => {
    const goal = turns.get(entry.turnId);
    const item = entry.item;
    if (!goal) {
      // Earlier reviewers repeated the approval envelope in later chat turns.
      if (reviewed.size && item.type === "agentMessage" && item.text?.trimStart().startsWith("{")) {
        try {
          const reply = JSON.parse(item.text);
          if (reviewed.has(reply.reviewedCommit) && reply.observations && typeof reply.passed === "boolean")
            return { ...entry, item: { ...item, text: supervisionText(item.text) } };
        } catch {
          // A normal reply can include a partial example.
        }
      }
      return entry;
    }
    if (item.type === "userMessage") return { ...entry, item: { ...item, content: [{ type: "text", text: goal }] } };
    if (item.type === "agentMessage" && item.text) return { ...entry, item: { ...item, text: supervisionText(item.text) } };
    return entry;
  });
}
