// Labels appear outside the chat. A private kickoff may start with setup instructions or a local path.
function shortLabel(value?: string | null) {
  const text = value?.trim();
  if (!text || /[\r\n\\]|\/\S|\b(?:AGENTS|SKILL)\.md\b/iu.test(text)) return;
  const chars = Array.from(text.replace(/\s+/gu, " "));
  return chars.length <= 80 ? chars.join("") : chars.slice(0, 79).join("").replace(/\s+\S*$/u, "") + "…";
}

export function assignmentLabel(label: string | null | undefined, task: string, fallback: string) {
  const named = shortLabel(label);
  if (named) return named;
  // Older callers have no label field. Accept an assignment heading or a short standalone task,
  // never a first-line excerpt from a longer prompt.
  const heading = /^[ \t]*(?:task|assignment|title):[ \t]*(.+)$/im.exec(task)?.[1];
  return shortLabel(heading) ?? (task.trim().length <= 80 ? shortLabel(task) : undefined) ?? fallback;
}
