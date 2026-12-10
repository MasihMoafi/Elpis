/** One plain-English current-activity line shared by the workflow board and the Traces projection. */
export const plainActivity = (value: string) => {
  const clean = value
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_#>]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return (clean.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? clean).slice(0, 120);
};

export const currentActivity = (task: { progress?: { text?: string; title?: string; at?: number }[] }) => {
  const recent = [...(task.progress ?? [])].reverse().find(item => item.text?.trim() || item.title?.trim());
  if (!recent) return "";
  const text = recent.text || recent.title || "",
    sentences = text
      .match(/.*?[.!?](?=\s|$)|.+$/g)
      ?.map(sentence => sentence.trim())
      .filter(Boolean) ?? [text];
  const active =
    sentences.find(sentence => /\b(?:I am|I['’]m|we are|we['’]re)\b/i.test(sentence)) ?? sentences[0] ?? "";
  const plain = plainActivity(active).replace(/^(?:I am|I['’]m|we are|we['’]re)\s+/i, "");
  return plain ? plain.charAt(0).toUpperCase() + plain.slice(1) : "";
};
