import { useCallback, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { api, type Thread } from "@/lib/api";
import { attachFiles, fitAttachments, isImageType, type Attachment } from "@/lib/attachments";
import { errorText } from "@/lib/error-text.mts";

type PendingFileRead = {
  draftKey: string;
  chatId: string;
  files: readonly File[];
  ready: ReturnType<typeof attachFiles>;
  retry: () => ReturnType<typeof attachFiles>;
};

export function useComposerAttachments({
  selectedRef,
  newDraftKey,
  shellMode,
  savedAttachments,
  saveAttachments,
  setError,
  setRuntimeNotices,
}: {
  selectedRef: RefObject<Thread | null>;
  newDraftKey: RefObject<string>;
  shellMode: boolean;
  savedAttachments: (id: string) => Attachment[];
  saveAttachments: (id: string, value: Attachment[]) => void;
  setError: (message: string) => void;
  setRuntimeNotices: Dispatch<SetStateAction<Record<string, string>>>;
}) {
  const [attachments, setAttachmentsState] = useState<Attachment[]>([]);
  const attachmentsRef = useRef<Attachment[]>([]);
  const [attaching, setAttaching] = useState(false);
  const readingFiles = useRef(false);
  // Clear can move the draft while a file is still being decoded. A recovery draft
  // has its own storage key, but any read errors belong to the visible chat.
  const pendingFileRead = useRef<PendingFileRead | null>(null);
  const sendAfterReading = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (attaching) return;
    const send = sendAfterReading.current;
    sendAfterReading.current = null;
    send?.();
  }, [attaching, attachments]);
  const [fileNotice, setFileNotice] = useState("");
  const setAttachments = useCallback((value: Attachment[]) => {
    attachmentsRef.current = value;
    setAttachmentsState(value);
  }, []);
  const restoreAttachments = useCallback(
    (id: string) => {
      sendAfterReading.current = null;
      try {
        setAttachments(savedAttachments(id));
        savedAttachments(`recovery-${id}`);
      } catch {
        setAttachments([]);
        setError("Saved attachments could not be restored. Add the files again before sending.");
      }
      setFileNotice("");
    },
    [savedAttachments, setAttachments, setError],
  );
  function pendingImages(owner: string) {
    const read = pendingFileRead.current;
    return read?.draftKey === owner && read.files.every(file => isImageType(file.type)) ? read : null;
  }
  function hasPendingImages(owner: string) {
    return pendingImages(owner) !== null;
  }
  function finishRead() {
    pendingFileRead.current = null;
    readingFiles.current = false;
    setAttaching(false);
  }
  function claimPendingImages(owner: string) {
    const read = pendingImages(owner);
    if (!read) return null;
    // The submitted message now owns these files, including retries. Its completion
    // must never append them to a newer draft or finish another paste.
    sendAfterReading.current = null;
    finishRead();
    return { files: read.files, ready: read.ready, retry: read.retry };
  }
  async function addFiles(files: File[]) {
    if (!files.length) return;
    if (shellMode) {
      setFileNotice(
        "Bash mode is on, so nothing was added. Press Backspace in the empty message box to return to chat, then try again.",
      );
      return;
    }
    if (readingFiles.current) {
      setFileNotice("Wait for the current files to finish reading.");
      return;
    }
    const owner = selectedRef.current?.id || newDraftKey.current;
    const current = attachmentsRef.current;
    const retry = () => attachFiles(current, files, body => api("/attachments/extract", body));
    const destination = { draftKey: owner, chatId: owner, files, ready: retry(), retry };
    pendingFileRead.current = destination;
    readingFiles.current = true;
    setAttaching(true);
    setFileNotice("");
    try {
      const read = await destination.ready;
      if (pendingFileRead.current !== destination) return;
      const { draftKey } = destination;
      const fit = fitAttachments(savedAttachments(draftKey), read.added); // the list may have changed while the files were read
      if (read.added.length) {
        saveAttachments(draftKey, fit.kept);
        if ((selectedRef.current?.id || newDraftKey.current) === draftKey) setAttachments(fit.kept);
      }
      if (read.problems.length || fit.problems.length) throw Error([...read.problems, ...fit.problems].join("\n"));
    } catch (cause) {
      if (pendingFileRead.current !== destination) return;
      sendAfterReading.current = null;
      const message = errorText(cause);
      if ((selectedRef.current?.id || newDraftKey.current) === destination.chatId) setFileNotice(message);
      else setRuntimeNotices(previous => ({ ...previous, [destination.chatId]: message }));
    } finally {
      if (pendingFileRead.current === destination) finishRead();
    }
  }
  return {
    attachments,
    attachmentsRef,
    attaching,
    setAttaching,
    readingFiles,
    pendingFileRead,
    hasPendingImages,
    claimPendingImages,
    sendAfterReading,
    fileNotice,
    setFileNotice,
    setAttachments,
    restoreAttachments,
    addFiles,
  };
}
