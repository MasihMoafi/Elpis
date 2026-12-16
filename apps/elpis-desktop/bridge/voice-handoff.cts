/**
 * The voice engine sends speech to the agent in a <realtime_delegation> envelope (realtime_delegation.rs).
 * Hide envelope-only messages from the chat, prompt list and export. Keep typed messages that mention the tag.
 */
function voiceHandoff(
  item: { type?: string; content?: Array<string | { type?: string; text?: string }> } | null | undefined,
) {
  if (item?.type !== "userMessage" || !Array.isArray(item.content) || item.content.length !== 1) return false;
  const part = item.content[0],
    text = typeof part !== "string" && part?.type === "text" && typeof part.text === "string" ? part.text.trim() : "";
  return text.startsWith("<realtime_delegation>") && text.endsWith("</realtime_delegation>");
}

export declare const isVoiceHandoff: typeof voiceHandoff;
module.exports = { isVoiceHandoff: voiceHandoff };
