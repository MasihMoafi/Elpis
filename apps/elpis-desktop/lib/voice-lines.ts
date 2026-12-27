export type VoiceLine = {
  role: "user" | "assistant";
  text: string;
  after: string | null;
  call: number;
  final: boolean;
};

export type VoicePacket = {
  type?: string;
  item?: { text?: unknown };
  turn?: { id?: unknown; role?: unknown; transcript?: unknown };
};

/** One speech stream per call. A final can correct the user's words after the reply has begun. */
export function voiceCaptions(call: number, anchor: () => string | null, publish: (line: VoiceLine, replace: boolean) => void) {
  const pending = new Map<VoiceLine["role"], VoiceLine>();
  const completed = new Set<string>();
  return (packet: VoicePacket) => {
    const final = packet.type === "turn.done";
    const role = final ? packet.turn?.role
      : packet.type === "input_transcript.added" ? "user"
      : packet.type === "output_transcript.added" ? "assistant" : null;
    if (role !== "user" && role !== "assistant") return;
    const value = final ? packet.turn?.transcript : packet.item?.text;
    if (typeof value !== "string") return;
    const id = packet.turn?.id;
    if (final && typeof id === "string" && id) {
      if (completed.has(id)) return;
      completed.add(id);
    }
    const previous = pending.get(role);
    const text = final ? (value.trim() ? value : previous?.text) : (previous?.text ?? "") + value;
    if (!text) return;
    const line: VoiceLine = { call, role, after: previous ? previous.after : anchor(), text, final };
    if (final) pending.delete(role);
    else pending.set(role, line);
    publish(line, !!previous);
  };
}
