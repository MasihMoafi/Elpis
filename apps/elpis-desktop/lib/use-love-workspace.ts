import { LOVE_SPOT_AUDIO } from "@/lib/love-spot-audio";
import { useLoveActivity } from "@/lib/use-love-activity";
import type { Thread } from "@/lib/api";
import type { View } from "@/lib/workspace-types";

export function useLoveWorkspace(
  view: View,
  ready: boolean,
  selected: Thread | null,
  pending: Record<string, string[]>,
  autoRead: (id: string, turn: string) => void,
) {
  const loveActivity = useLoveActivity(view === "loveSpot", ready, pending, autoRead);
  const selectedLoveChat = !!selected && loveActivity.isLoveChat(selected);
  const loveSpotAudioReason =
    selected && !LOVE_SPOT_AUDIO.available
      ? selectedLoveChat
        ? LOVE_SPOT_AUDIO.reason
        : !loveActivity.originsResolved
          ? LOVE_SPOT_AUDIO.pendingReason
          : undefined
      : undefined;
  return { loveActivity, selectedLoveChat, loveSpotAudioReason };
}
