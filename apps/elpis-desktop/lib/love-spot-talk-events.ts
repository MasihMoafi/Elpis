import { createSharedEventStream } from "./shared-event-stream.ts";

/** Each pinned conversation shares a stream only with views of that same profile. */
function talk(query = "") {
  const path = "/love-spot/talk";
  return {
    path: path + query,
    subscribe: createSharedEventStream(`/api${path}/events${query}`),
  };
}

export const pinnedTalk = { bb: talk(), outreach: talk("?profile=outreach") };
