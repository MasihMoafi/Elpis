import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";

/** A command notice belongs to the chat and page that produced it. */
export function useCommandNotices(
  scope: string,
  slashNotice: string,
  setSlashNotice: Dispatch<SetStateAction<string>>,
  fastOn: boolean,
) {
  const commandNoticeOwner = useRef(scope),
    fastNoticeOwner = useRef<string | null>(null);
  commandNoticeOwner.current = scope;
  useEffect(() => {
    setSlashNotice("");
  }, [scope]);
  const fastSuccess =
    /^(?:.+ is (on)\. It uses plan limits faster\.|Fast is (off)\. Standard speed is selected\.)/.exec(slashNotice);
  const fastNoticeState = fastSuccess?.[1] ?? fastSuccess?.[2];
  const visibleSlashNotice =
    fastNoticeState && (fastNoticeOwner.current !== scope || (fastNoticeState === "on") !== fastOn) ? "" : slashNotice;
  return { commandNoticeOwner, fastNoticeOwner, fastSuccess, visibleSlashNotice };
}
