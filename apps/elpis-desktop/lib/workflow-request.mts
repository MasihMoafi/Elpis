/** A request to draw the work belongs to the canvas. A requested file stays a deliverable. */
export function boardRequest(goal: string) {
  if (/\b(?:markdown|mermaid|plantuml|graphviz|png|svg|pdf)\b|\.(?:md|dot|mmd|json|html|txt)\b/i.test(goal)) return false;
  if (/\bledger\b/i.test(goal) && /\b(?:draw|show|lay out)\s+(?:(?:a|the|my|our|fresh|new|ledger)\s+){0,3}plan\b/i.test(goal))
    return true;
  return /\b(?:draw|design|plan|create|build|make|generate|map|show|plot|prepare|lay out)\b.{0,90}\b(?:workflow|graph|roadmap|flowchart|dependency map|board)\b/is.test(goal);
}

export function wantsLedgerBoard(goal: string) {
  return boardRequest(goal) && /\bledger\b/i.test(goal) &&
    /\b(?:items?|remaining|unfinished|open|pending|tasks?|finish(?:ing)?|complete|backlog|from (?:the |my |our )?ledger)\b/i.test(goal);
}
