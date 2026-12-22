/** Send a short opening phrase before walking a long reply. Preserve every
 * character, including the space separating the opening from its continuation. */
export function* speechPassages(value: string): Generator<string, void> {
  if (value.length > 280) {
    const opening = value.slice(0, 144);
    const sentence = /[.!?؟。！]["'”’)]*\s+/u.exec(opening);
    const boundary = sentence ? sentence.index + sentence[0].length : opening.search(/\s+\S*$/u);
    if (boundary > 0 && opening.slice(0, boundary).trim()) {
      yield value.slice(0, boundary);
      value = value.slice(boundary);
    }
  }
  // The engine estimates ceil(UTF-8 bytes / 4). Stay below 900 tokens without splitting a scalar.
  let chunk = "",
    bytes = 0,
    boundary = 0;
  for (const scalar of value) {
    const size = Buffer.byteLength(scalar, "utf8");
    if (bytes + size > 3596) {
      const end = boundary > chunk.length / 2 ? boundary : chunk.length;
      yield chunk.slice(0, end);
      chunk = chunk.slice(end);
      bytes = Buffer.byteLength(chunk, "utf8");
      boundary = 0;
    }
    chunk += scalar;
    bytes += size;
    if (/\s/u.test(scalar)) boundary = chunk.length;
  }
  if (chunk) yield chunk;
}

export function speechChunks(value: string) {
  return [...speechPassages(value)];
}
