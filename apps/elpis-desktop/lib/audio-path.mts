/** Local audio references play through Matilda. */
export function isAudioPath(value: unknown) {
  return typeof value === "string" && /\.(?:mp3|m4a|aac|flac|wav|wave|ogg|oga|opus|aif|aiff)$/i.test(value);
}
