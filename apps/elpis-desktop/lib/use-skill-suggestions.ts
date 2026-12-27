import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { integrationMentions, type MentionItem } from "@/lib/mentions";

type Skills = NonNullable<Parameters<typeof integrationMentions>[0]["skills"]>;
type Snapshot = { cwd: string | undefined; items: MentionItem[]; status: string };
const changed = "elpis:skills-changed";

export function updateSkillSuggestions(cwd?: string | null, skills?: Skills) {
  window.dispatchEvent(new CustomEvent(changed, { detail: { cwd: cwd || undefined, skills } }));
}

// The project owns discovery, not the lifetime of a / or $ token. Do not clear
// results when the picker closes, or discard a read just because typing continued.
export function useSkillSuggestions(cwd: string | undefined, enabled: boolean, requested: boolean) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const retry = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let version = 0;
    const publish = (skills: Skills) => {
      if (!Array.isArray(skills.data)) throw new Error("Missing skill list");
      setSnapshot({ cwd, items: integrationMentions({ skills }), status: "" });
    };
    const load = () => {
      retry.current = null;
      const read = ++version;
      void api<Skills>(`/customize/skills/mentions${cwd ? `?cwd=${encodeURIComponent(cwd)}` : ""}`)
        .then(skills => { if (read === version) publish(skills); })
        .catch(() => {
          if (read !== version) return;
          retry.current = load;
          setSnapshot(previous => previous && previous.cwd === cwd && previous.items.length > 0
            ? previous : { cwd, items: [], status: "Skills could not be loaded." });
        });
    };
    const refresh = (event: Event) => {
      const { cwd: project, skills } = (event as CustomEvent<{ cwd?: string; skills?: Skills }>).detail;
      if (project === cwd && skills?.data) {
        version++;
        retry.current = null;
        publish(skills);
      } else load();
    };
    window.addEventListener(changed, refresh);
    load();
    return () => {
      version++;
      retry.current = null;
      window.removeEventListener(changed, refresh);
    };
  }, [cwd, enabled]);
  useEffect(() => {
    if (requested) retry.current?.();
  }, [requested]);
  return enabled && snapshot && snapshot.cwd === cwd ? snapshot : undefined;
}
