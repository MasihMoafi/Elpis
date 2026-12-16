export type DictationSelection = { text: string; start: number; end: number };

/** Provider diagnostics can contain private text. Only return fixed messages. */
export function dictationErrorMessage(error: unknown): string {
  const detail = error instanceof Error ? error.message : error;
  const message = typeof detail === "string" ? detail : "";
  if (/^No speech was recognized/.test(message)) return "No speech was recognized. Try recording again.";
  if (/^The recording is empty/.test(message)) return "The recording is empty. Try recording again.";
  if (/^(Audio is too large|Record at most two minutes)/.test(message)) return "Record up to two minutes at a time.";
  if (/^(WhisperType|Audio processing) timed out/.test(message)) return "Transcription timed out. Try a shorter recording.";
  if (/^A recording is already being transcribed/.test(message)) return "Wait for the other recording to finish.";
  if (/^The transcription provider changed/.test(message)) return "Reload the chat before recording again.";
  if (/^Gemini is rate limiting requests/.test(message)) return "Too many requests. Try again shortly.";
  if (/^Gemini rejected the API key/.test(message)) return "Check your key in Settings → Models & accounts.";
  if (/^(Failed to fetch|Gemini could not be reached)/.test(message)) return "Check your connection and try again.";
  if (/^(WhisperType could not start|Set up WhisperType|Set the OpenRouter transcription model|Choose a transcription engine)/.test(message))
    return "Check dictation in Settings → Voice.";
  return "Couldn’t transcribe. Try again.";
}

export function insertTranscript(current: string, selection: DictationSelection, transcript: string) {
  if (!transcript) return { text: current, caret: current.length };
  const unchanged = current === selection.text;
  const start = unchanged ? selection.start : current.length;
  const end = unchanged ? selection.end : current.length;
  const before = current.slice(0, start);
  const after = current.slice(end);
  const insert = `${before && !/\s$/.test(before) ? " " : ""}${transcript}${after && !/^\s/.test(after) ? " " : ""}`;
  return { text: before + insert + after, caret: before.length + insert.length };
}
