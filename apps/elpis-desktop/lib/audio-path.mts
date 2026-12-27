/** Local audio references play inside Elpis. */
export function isAudioPath(value: unknown) {
  return typeof value === "string" && /\.(?:mp3|m4a|aac|flac|wav|wave|ogg|oga|opus|aif|aiff)$/i.test(value);
}

const AUDIO_MIME_TYPES: Record<string, string> = {
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  flac: "audio/flac",
  wav: "audio/wav",
  wave: "audio/wav",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/opus",
  aif: "audio/aiff",
  aiff: "audio/aiff",
};

export function audioMimeType(value: string) {
  const ext = value.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase() ?? "";
  return AUDIO_MIME_TYPES[ext] ?? "application/octet-stream";
}
