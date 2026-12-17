export const transcriptionCatalog = (provider: string) =>
  `/models?provider=${encodeURIComponent(provider)}&outputModality=transcription`;

/** Match the model name, never the provider or marketing label. Custom IDs are saved separately. */
export function isWhisperModel({ model }: { model: string }) {
  return /^[^/]+\/(?:[\w.-]+[._-])?whisper(?:[._:-]|$)/i.test(model);
}
