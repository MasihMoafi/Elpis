"use client";

import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Message, MessageContent } from "@/components/ui/message";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { AttachmentChips } from "@/components/attachment-chips";
import { useMatildaImages } from "@/components/use-matilda-images";
import { transferFiles, inlineMediaUrl } from "@/lib/attachments";
import { entryKey, rememberSubmittedMessages, submittedContent, withSubmittedMessages, type SubmittedMessage } from "@/lib/submitted-messages";
import { History } from "lucide-react";
import { Dictation } from "@/components/dictation";
import { insertTranscript } from "@/lib/dictation";
import { pinnedCharacterId } from "@/lib/use-love-chat-characters";
import { isSendKey, readPreferences, usePreferences } from "@/lib/preferences";
import { setMatildaMuted, useMatildaSpeech } from "@/lib/matilda-speech";
import { useReadAloud, useReadAloudPending } from "@/components/read-aloud";
import { NoticeSource, ZenDigest, ZenToggle } from "@/components/matilda-zen";
import { herReplies, miniVoice, shownReply, speakReplies, type MatildaProfile } from "@/components/matilda-mini-voice";
import { WorkingMark } from "@/components/working-mark";
import { AttachIcon, LoveSpotWorkingMark, SendIcon, SoundIcon, SoundOffIcon } from "@/components/elpis-icons";
import { GeneratedPicture, pictureUrl } from "@/components/matilda-generated-picture";
import { MarkdownText } from "@/components/markdown-text";
import { api, unreadable, type Entry, type Thread } from "@/lib/api";
import { acknowledgeNotices, alignMatildaSignal, MATILDA_CHANGED, MATILDA_CHAT_SHOWN, readNoticeIds, savedPersona } from "@/lib/matilda";
import { pinnedTalk } from "@/lib/love-spot-talk-events";
import { useCompactionNotice } from "@/lib/follow-ups";
import { FollowUpContext, usePinnedFollowUps } from "@/lib/pinned-follow-ups";
import { HEART_REACTION, talkHeartReaction } from "@/lib/heart-reactions";
import { BOARD_NOTES_HEADER, loveSpotContextIndices, pinnedPages } from "@/lib/love-spot-context.mts";
import { fileAttachment } from "@/lib/user-content";
import { Disclosure, DisclosureSummary } from "@/components/ui/disclosure-summary";
import { noticeOf } from "@/lib/workflow-notice";
import { isPortraitInstruction } from "@/bridge/matilda-face.cts";
import { followEnd, stillAtEnd } from "@/lib/scroll-intent";
import { LoadOnScroll } from "@/components/load-on-scroll";
import "@/components/matilda-mini-chat.css";
import { errorText, plainMessage } from "@/lib/error-text.mts";
import { selectedBoardPortrait } from "@/lib/theme-characters";
import { freshLoveSpotChat } from "@/lib/clear-conversation";
import { SlashMenu, useSlashMenu } from "@/components/slash-menu";

/** Earlier messages shown when the history icon opens them, and how many more each scroll to the top reveals (31 Oct: "when I
 * hover up load them"). */
const EARLIER_STEP = 6;
const notice = (entry: Entry) => entry.item.type === "agentMessage" && entry.item.id.startsWith("notice-");

type Conversation = {
  activeTurnId?: string | null;
  entries: Entry[];
  hasEarlier?: boolean;
  busy: boolean;
  error?: string;
  thread?: Partial<Pick<Thread, "id" | "model" | "modelProvider" | "cwd">> | null;
};
function received(value: Conversation, profile: MatildaProfile) {
  if (!Array.isArray(value.entries) || typeof value.busy !== "boolean") throw unreadable("Matilda conversation");
  // Board notes are added by the bridge. They must not prevent a recorded message
  // from matching the text and images the person actually sent.
  return {
    ...value,
    entries: value.entries.filter(entry => profile === "bb" || !notice(entry)).map(entry => {
      const { item } = entry;
      if (item.type !== "userMessage" || !Array.isArray(item.content)) return entry;
      const context = loveSpotContextIndices(item.content);
      const content = item.content.filter((part, index) => {
        if (context?.has(index) || isPortraitInstruction(part)) return false;
        // Some pin records carry just the tagged board notes without the painting instructions.
        return !(part.text?.startsWith(`File: Love Spot notes.txt\n${BOARD_NOTES_HEADER}`) && fileAttachment(part) === "Love Spot notes.txt");
      });
      return { ...entry, item: { ...item, content } };
    }),
  };
}

function currentPage() {
  const shell = document.querySelector<HTMLElement>(".app-shell[data-workspace]");
  const view = shell?.dataset.workspace;
  if (!view || !Object.hasOwn(pinnedPages, view)) return;
  if (view !== "observability") return view;
  const page = shell?.querySelector<HTMLElement>(".observability")?.dataset.observation;
  if (!page || !Object.hasOwn(pinnedPages, page)) return view;
  if (page !== "codebase") return page;
  const frame = shell?.querySelector<HTMLIFrameElement>('iframe[title="Codebase"]');
  const section = frame?.contentDocument?.querySelector<HTMLElement>(".codebase[data-report]:not([hidden])")?.dataset.report;
  return section && Object.hasOwn(pinnedPages, section) ? section : page;
}

/** Keep the conversation and unsent text in the companion, independent of popup mounting and the main chat. */
export function useMatildaMiniChat(open: boolean, profile: MatildaProfile = "bb", pinnedId?: string | null) {
  const talk = pinnedTalk[profile];
  const bb = profile === "bb";
  const draftKey = `elpis-matilda-mini-draft-${profile}`;
  const pictures = useMatildaImages();
  const [dictating, setDictating] = useState(false);
  const voice = useRef(miniVoice());
  const [draft, setDraft] = useState(() => {
    try { return window.sessionStorage.getItem(draftKey) ?? ""; }
    catch { return ""; }
  });
  useLayoutEffect(() => {
    try {
      if (draft) window.sessionStorage.setItem(draftKey, draft);
      else window.sessionStorage.removeItem(draftKey);
    } catch { /* The in-memory draft still survives closing the popup. */ }
  }, [draftKey, draft]);
  const [conversation, setConversation] = useState<Conversation>({ entries: [], busy: false });
  const currentId = (open && conversation.thread?.id) || pinnedId || undefined;
  const shared = usePinnedFollowUps(bb ? currentId : undefined, open ? conversation.activeTurnId : undefined, conversation.entries);
  const [error, setError] = useState(""),
    [posting, setPosting] = useState(false);
  const mounted = useRef(false),
    sending = useRef(false),
    latestRead = useRef(0);
  const streamedWhileSending = useRef<Conversation | null>(null);
  // Keep the opening snapshot separate from the display so a restored exchange never plays aloud again.
  const [earlier, setEarlier] = useState<Set<string> | null>(null),
    [shownEarlier, setShownEarlier] = useState(EARLIER_STEP);
  const [history, setHistory] = useState(false);
  const openRef = useRef(open);
  openRef.current = open;
  // What he sent and has not yet come back from the bridge: shown at once, as sent (13 Nov, Masih: "when I press enter in
  // the pinned chat for the first message it doesn't send the message right away"; the first send waits while Love Spot's
  // chat loads).
  const [outgoing, setOutgoing] = useState<SubmittedMessage[]>([]);
  // A follow-up can be accepted before its item is visible. Keep the same
  // bubble through that gap, including repeated messages in one turn.
  useEffect(() => {
    if (posting || !outgoing.length) return;
    setOutgoing(current => {
      const next = rememberSubmittedMessages(conversation.entries, current, profile);
      if (next.every(entry => entry.recorded)) return [];
      return next;
    });
  }, [conversation.entries, outgoing.length, posting, profile]);
  const submissions = useRef(Promise.resolve());
  const clearing = useRef(false);
  const [startingFresh, setStartingFresh] = useState(false);
  const [commandNotice, setCommandNotice] = useState("");
  const rememberEarlier = useCallback((result: Conversation, sentTurn?: string) => {
    const pending = sentTurn ?? (result.busy ? result.entries.at(-1)?.turnId : undefined);
    const seen = bb ? readNoticeIds() : undefined;
    setEarlier(current => current ?? new Set(result.entries
      .filter(entry => entry.turnId !== pending && (!notice(entry) || seen?.has(entry.item.id)))
      .map(entry => entry.turnId)));
  }, [bb]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      latestRead.current++;
    };
  }, []);
  const read = useCallback(
    async (signal?: AbortSignal) => {
      const request = ++latestRead.current;
      try {
        const result = received(await api<Conversation>(talk.path, undefined, signal), profile);
        if (mounted.current && request === latestRead.current) {
          if (openRef.current && !sending.current) rememberEarlier(result);
          setConversation(result);
          setError(result.error || "");
          return result;
        }
      } catch (cause) {
        if (!signal?.aborted && mounted.current && request === latestRead.current)
          setError(errorText(cause, bb ? "Matilda could not load. Try again." : "Outreach could not load. Try again."));
      }
    },
    [bb, profile, rememberEarlier, talk],
  );
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void read(controller.signal);
    const stop = talk.subscribe(
      event => {
        try {
          latestRead.current++;
          const result = received(JSON.parse(event.data), profile);
          const reaction = bb && talkHeartReaction(result);
          if (reaction) window.dispatchEvent(new CustomEvent(HEART_REACTION, { detail: reaction }));
          if (sending.current) streamedWhileSending.current = result;
          else rememberEarlier(result);
          setConversation(result);
          setError(result.error || "");
        } catch {
          if (!sending.current) void read(controller.signal);
        }
      },
      () => {
        if (!sending.current) void read(controller.signal);
      },
    );
    const changed = () => {
      if (!sending.current) void read(controller.signal);
    };
    if (bb) window.addEventListener(MATILDA_CHANGED, changed);
    return () => {
      stop();
      controller.abort();
      latestRead.current++;
      if (bb) window.removeEventListener(MATILDA_CHANGED, changed);
      setEarlier(null);
      setShownEarlier(EARLIER_STEP);
      setHistory(false);
    };
  }, [bb, open, profile, read, rememberEarlier, talk]);
  // Ask again every second while she replies. A failed or superseded read must not end the asking (28 Oct: her reply had
  // arrived, and the small chat still said "Matilda is replying…" minutes later).
  useEffect(() => {
    if (!open || !conversation.busy || posting) return;
    const controller = new AbortController(),
      timer = setInterval(() => void read(controller.signal), 1000);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [open, conversation.busy, posting, read]);
  const sendAfterReading = useRef<string | null>(null);
  async function startFresh() {
    if (!bb || clearing.current) return;
    // Completing a partial command from the menu must leave a retryable command on refusal.
    setDraft("/clear");
    sendAfterReading.current = null;
    const { thread, busy } = conversation;
    if (busy || sending.current || outgoing.length)
      return setCommandNotice("Matilda is replying. Try /clear when she finishes.");
    if (!thread?.id) return setCommandNotice("No conversation loaded. Reopen Matilda and try again.");
    if (pictures.pending.current || pictures.images.length)
      return setCommandNotice("Remove the attached images before starting a fresh chat.");
    clearing.current = true;
    setStartingFresh(true);
    setCommandNotice("");
    latestRead.current++;
    try {
      const { thread: next } = await freshLoveSpotChat({
        threadId: thread.id,
        ...(thread.model ? { model: thread.model } : {}),
        ...(thread.modelProvider ? { provider: thread.modelProvider } : {}),
        ...(thread.cwd ? { cwd: thread.cwd } : {}),
        persona: savedPersona(pinnedCharacterId(readPreferences())),
      });
      if (!mounted.current) return;
      latestRead.current++;
      setConversation({ entries: [], busy: false, thread: next });
      setEarlier(null);
      setShownEarlier(EARLIER_STEP);
      setHistory(false);
      setError("");
      setDraft(current => current === "/clear" ? "" : current);
      window.dispatchEvent(new Event(MATILDA_CHANGED));
    } catch (cause) {
      if (mounted.current) setCommandNotice(plainMessage(errorText(cause, "Matilda could not start a fresh chat.")));
    } finally {
      clearing.current = false;
      if (mounted.current) setStartingFresh(false);
    }
  }
  useEffect(() => {
    if (pictures.reading || sendAfterReading.current === null) return;
    const requested = sendAfterReading.current;
    sendAfterReading.current = null;
    if (!pictures.notice && draft === requested && pictures.images.length) send();
  });
  function send() {
    if (clearing.current) return;
    if (pictures.pending.current) {
      sendAfterReading.current = draft;
      return;
    }
    const sent = draft.trim();
    const attachments = pictures.images;
    if (!sent && !attachments.length) return;
    const id = crypto.randomUUID();
    const submission = {
      key: id, scope: profile, newTurn: true, content: submittedContent(sent, attachments),
      previousKeys: conversation.entries.map(entryKey),
    };
    const linked = shared.submit(submission);
    if (!linked) setOutgoing(current => [...current, submission]);
    pictures.setImages([]);
    pictures.setNotice("");
    setDraft("");
    // Wait only for the previous submission to acquire its turn, never for the reply.
    const character = bb ? pinnedCharacterId(readPreferences()) : undefined;
    const page = bb ? currentPage() : undefined;
    submissions.current = submissions.current.then(() => post(id, sent, attachments, character, page, linked));
  }

  async function post(id: string, sent: string, attachments: typeof pictures.images,
    character: string | undefined, page: string | undefined, linked: boolean) {
    sending.current = true;
    streamedWhileSending.current = null;
    setPosting(true);
    setError("");
    latestRead.current++;
    try {
      const response = received(
        await api<Conversation>(talk.path, {
          text: sent,
          ...(attachments.length ? { attachments } : {}),
          pinned: true,
          ...(page ? { appPage: page } : {}),
          ...(character ? { persona: savedPersona(character), portrait: await selectedBoardPortrait(character) } : {}),
        }),
        profile,
      );
      if (linked) shared.settle(id, true);
      if (!mounted.current) return;
      const responseTurn = response.entries.at(-1)?.turnId;
      const streamed = streamedWhileSending.current as Conversation | null;
      const result =
        responseTurn &&
        streamed?.entries.some(entry => entry.turnId === responseTurn && entry.item.type === "agentMessage")
          ? streamed
          : response;
      if (openRef.current) rememberEarlier(result, responseTurn);
      setConversation(result);
      setError(result.error || "");
      if (bb) window.dispatchEvent(new Event(MATILDA_CHANGED));
      // A scripted or cached model can complete before the POST snapshot catches its final entry and before the live
      // stream finishes connecting. Reconcile that finished turn briefly; slow turns stay on the live stream.
      const turnId = responseTurn;
      if (
        !result.busy &&
        turnId &&
        !result.entries.some(entry => entry.turnId === turnId && entry.item.type === "agentMessage")
      )
        void (async () => {
          for (const delay of [50, 75, 125, 250, 500]) {
            await new Promise(resolve => setTimeout(resolve, delay));
            if (!mounted.current) return;
            const current = await read();
            if (current?.entries.some(entry => entry.turnId === turnId && entry.item.type === "agentMessage")) return;
          }
        })();
    } catch (cause) {
      if (linked) shared.settle(id, false);
      if (mounted.current) {
        setError(errorText(cause, "Message not sent. Try again."));
        setOutgoing(current => current.filter(entry => entry.key !== id));
        pictures.setImages(current => [...attachments, ...current]);
        // Not sent: his words go back in the box, unless he has started another message.
        setDraft(current => (current.trim() ? current : sent));
      }
    } finally {
      sending.current = false;
      if (mounted.current) setPosting(false);
    }
  }
  return {
    profile,
    dictating,
    setDictating,
    voice,
    draft,
    pictures,
    outgoing: [...outgoing, ...shared.pending.map(sent => ({ ...sent, scope: profile }))],
    setDraft,
    conversation,
    error,
    posting,
    send,
    startFresh,
    startingFresh,
    commandNotice,
    setCommandNotice,
    retry: read,
    earlier,
    shownEarlier,
    showMoreEarlier: () => setShownEarlier(count => count + EARLIER_STEP),
    history,
    setHistory,
  };
}

function message(entry: Entry) {
  if (entry.item.type === "agentMessage") return typeof entry.item.text === "string" ? entry.item.text : "";
  if (entry.item.type !== "userMessage" || !Array.isArray(entry.item.content)) return "";
  return entry.item.content
    .filter(part => part && typeof part === "object" && part.type === "text" && !fileAttachment(part))
    .map(part => part.text)
    .join("\n");
}

function messageFiles(entry: Entry) {
  if (entry.item.type !== "userMessage" || !Array.isArray(entry.item.content)) return [];
  return entry.item.content.flatMap(part => {
    const name = fileAttachment(part);
    return name && part.text ? [{ name, text: part.text.slice(`File: ${name}\n`.length) }] : [];
  });
}

function messageImages(entry: Entry) {
  if (entry.item.type !== "userMessage" || !Array.isArray(entry.item.content)) return [];
  return entry.item.content.flatMap(part => {
    const url = part?.type === "image" && "url" in part && inlineMediaUrl(part.url, "image");
    return url ? [url] : [];
  });
}

function latestExchange(earlier: Entry[]) {
  const latest = earlier.findLast(entry => entry.item.type === "userMessage" || entry.item.type === "imageGeneration" ||
    (entry.item.type === "agentMessage" && !notice(entry) && (!entry.item.phase || entry.item.phase === "final_answer")));
  if (!latest) return [];
  const exchange = earlier.filter(entry => entry.turnId === latest.turnId);
  const prompt = exchange.findLast(entry => entry.item.type === "userMessage");
  const answer = exchange.findLast(entry => entry.item.type === "agentMessage" && !notice(entry) &&
    (!entry.item.phase || entry.item.phase === "final_answer"));
  return exchange.filter(entry => entry === prompt || entry === answer || entry.item.type === "imageGeneration");
}

export function MatildaMiniChat({ chat, onNavigate, pinned = false }: {
  pinned?: boolean;
  chat: ReturnType<typeof useMatildaMiniChat>;
  onNavigate?: () => void;
}) {
  // Her on/off is the board's; the pinned chat always works (Masih, 1 Nov: "disabling it shouldn't disrupt me from using the
  // pinned version").
  const bb = chat.profile === "bb";
  const name = bb ? "Matilda" : "Outreach";
  const compact = useContext(FollowUpContext)?.compact;
  const threadId = bb ? chat.conversation.thread?.id : undefined;
  const compactNotice = useCompactionNotice(threadId);
  const slash = useSlashMenu(
    bb ? chat.draft.trim() : "",
    [
      { name: "clear", description: "Start a fresh chat", run: () => void chat.startFresh() },
      { name: "compact", description: "Compact after this reply or set a one-time threshold with /compact 150k", args: true,
        run: args => {
          if (!threadId || !compact) return chat.setCommandNotice("Open an existing conversation before compacting.");
          if (chat.pictures.pending.current || chat.pictures.images.length)
            return chat.setCommandNotice("Remove attachments before compacting.");
          chat.setDraft("");
          chat.setCommandNotice("");
          compact(threadId, args, chat.setCommandNotice);
        },
      },
    ],
    null, undefined, "matilda-slash-menu",
  );
  const showMenu = !chat.commandNotice && !chat.startingFresh;
  const log = useRef<HTMLDivElement>(null),
    fromBottom = useRef<number | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [statusHost, setStatusHost] = useState<HTMLDivElement | null>(null);
  const { dictating, setDictating } = chat;
  useEffect(() => {
    if (!bb || !chat.earlier) return;
    const ids = chat.conversation.entries.filter(notice).map(entry => entry.item.id);
    acknowledgeNotices(ids);
  }, [bb, chat.conversation.entries, chat.earlier]);
  const field = useRef<HTMLTextAreaElement>(null),
    draft = useRef(chat.draft);
  draft.current = chat.draft;
  const speech = useReadAloud(),
    readerPending = useReadAloudPending(),
    speechRef = useRef(speech);
  speechRef.current = speech;
  const preferences = usePreferences();
  const voice = chat.voice;
  const sharedVoice = useMatildaSpeech();
  const voiceLoaded = useRef(false);
  const [voiceError, setVoiceError] = useState(""),
    toldUnavailable = useRef(false);
  const stopPlayback = useCallback(() => {
    const state = voice.current,
      active = speechRef.current?.active;
    if (state.live || (active && state.said.has(active))) speechRef.current?.stop();
    state.live = null;
  }, [voice]);
  const stopSpeech = useCallback(() => {
    stopPlayback();
    const state = voice.current;
    state.suppress = true;
    for (const id of state.said.keys()) state.stopped.add(id);
  }, [stopPlayback, voice]);
  const dictationBusy = useCallback(
    (busy: boolean) => {
      setDictating(busy);
      if (busy) stopSpeech();
    },
    [setDictating, stopSpeech],
  );
  // Closing the popup stops the player. Keep its spoken word counts so a
  // still-growing reply resumes without replaying the beginning.
  useEffect(() => () => {
    stopPlayback();
    voice.current.suppress = false;
  }, [stopPlayback, voice, speech?.revision]);
  useEffect(() => {
    // The initial muted value is a placeholder. Keep early words until the saved setting arrives.
    // Later pending changes are deliberate mute actions and must stop playback immediately.
    if (!sharedVoice.pending) voiceLoaded.current = true;
    if (!chat.earlier || !voiceLoaded.current || (readerPending && !sharedVoice.muted)) return;
    if (sharedVoice.muted && (voice.current.live || (speech?.active && voice.current.said.has(speech.active))))
      speech?.stop();
    const replies = herReplies(chat.conversation.entries.filter(entry => !notice(entry)), chat.earlier, chat.profile);
    const unavailable = speakReplies(voice.current, replies, {
      busy: chat.conversation.busy,
      enabled: !sharedVoice.muted,
      warm: () => {
        if (chat.conversation.thread?.id) speech?.warm(chat.conversation.thread.id);
      },
      open: id => speech?.live(id, chat.conversation.thread?.id) ?? null,
    });
    // Said once per opening, not after every reply while the voice stays unavailable.
    if (unavailable && !toldUnavailable.current) {
      toldUnavailable.current = true;
      setVoiceError("The selected read aloud source is unavailable. Check Models & accounts.");
    }
  }, [chat.conversation, chat.earlier, chat.profile, sharedVoice.muted, sharedVoice.pending, readerPending, speech, voice]);
  useEffect(() => {
    if (speech?.error && voice.current.said.has(speech.error.id)) setVoiceError(speech.error.message);
  }, [speech?.error, voice]);
  useEffect(() => {
    if (voiceError) {
      const timer = setTimeout(() => setVoiceError(""), 6000);
      return () => clearTimeout(timer);
    }
  }, [voiceError]);
  const [past, setPast] = useState<{ id: string; page: number; entries: Entry[]; more: boolean }>();
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState("");
  const saved = past?.id === threadId ? past : undefined;
  const morePages = !!threadId && (saved?.more ?? !!chat.conversation.hasEarlier);
  async function readEarlier() {
    if (!threadId || !morePages || reading) return;
    setReading(true);
    setReadError("");
    try {
      const index = saved?.page ?? 0;
      const path = "/love-spot/talk/earlier?thread=" + encodeURIComponent(threadId) + "&page=" + index;
      const result = received({ ...await api<Conversation>(path), busy: false }, chat.profile);
      const older = [...result.entries, ...(saved?.entries ?? [])];
      setPast({ id: threadId, page: index + 1, entries: older, more: !!result.hasEarlier });
      reveal();
    } catch (cause) {
      setReadError(errorText(cause, "Earlier messages could not load."));
    } finally { setReading(false); }
  }
  // Revealing earlier messages keeps what he is reading where it is.
  const reveal = () => {
    if (log.current) fromBottom.current = log.current.scrollHeight - log.current.scrollTop;
    chat.showMoreEarlier();
  };
  useLayoutEffect(() => {
    if (log.current && fromBottom.current !== null)
      log.current.scrollTop = log.current.scrollHeight - fromBottom.current;
    fromBottom.current = null;
  }, [chat.shownEarlier]);
  const visibleMessage = (entry: Entry) => {
    if (entry.item.type === "imageGeneration") return !!pictureUrl(threadId, entry);
    if (entry.item.type === "agentMessage") return shownReply(message(entry)).trim();
    return entry.item.type === "userMessage" && !noticeOf(entry.item) &&
      (entry.item.content?.some(part => part.type === "text" && part.text?.trim()) || messageImages(entry).length);
  };
  const unique = (list: Entry[], seen: Set<string>) => list.filter(entry => {
    const key = entryKey(entry);
    if (!visibleMessage(entry) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const seen = new Set<string>();
  const said = unique(chat.conversation.entries, seen);
  const before = chat.history && saved ? unique(saved.entries, seen) : [];
  const fresh: Entry[] = [];
  for (const entry of said) (chat.earlier && !chat.earlier.has(entry.turnId) ? fresh : before).push(entry);
  // His message shows as sent at once; once the bridge has it, its own entry takes its place.
  const current = withSubmittedMessages(fresh, chat.outgoing, chat.profile);
  const restored = chat.earlier && !current.length ? latestExchange(before) : [];
  const [fillCount, setFillCount] = useState<number | null>(0);
  const recent = before.slice(before.findLastIndex(notice) + 1);
  const limit = Math.max(restored.length, fillCount ?? 0);
  const visible = chat.history
    ? before.filter((entry, index) => index >= before.length - Math.max(chat.shownEarlier, limit) || restored.includes(entry))
    : limit > restored.length ? recent.slice(-limit) : restored;
  const entries = [...visible, ...current];
  // Keep the bubble mounted through the temporary, accepted and recorded IDs.
  const bubbleKeys = useRef(new Map<string, string>());
  const bubbleKey = (entry: Entry) => entry.clientKey ?? bubbleKeys.current.get(entryKey(entry)) ?? entryKey(entry);
  useLayoutEffect(() => {
    bubbleKeys.current = new Map(entries.map(entry => [entryKey(entry), bubbleKey(entry)]));
  });
  const visibleTurns = JSON.stringify(entries.filter(entry =>
    entry.item.type === "agentMessage" && !notice(entry) && (!entry.item.phase || entry.item.phase === "final_answer"),
  ).map(entry => entry.turnId));
  useEffect(() => {
    if (!threadId || chat.conversation.busy) return;
    const turns: string[] = JSON.parse(visibleTurns);
    const detail = turns.map(turnId => ({ threadId, turnId }));
    window.dispatchEvent(new CustomEvent(MATILDA_CHAT_SHOWN, { detail }));
    return () => { window.dispatchEvent(new CustomEvent(MATILDA_CHAT_SHOWN, { detail: [] })); };
  }, [threadId, visibleTurns, chat.conversation.busy]);
  const moreEarlier = chat.history && (before.length > visible.length || morePages);
  // The newest message is in view whenever one arrives, grows or the earlier ones open (29 Oct: they opened at the oldest,
  // her answers below the fold); asking again while she replies changes nothing, so it never moves what he scrolled to.
  const last = entries.at(-1),
    newest = last ? `${last.turnId}:${last.item.id}:${message(last).length}` : "";
  useLayoutEffect(() => {
    if (log.current) followEnd(log.current);
  }, [newest, chat.history, limit]);
  const hasMessages = entries.length > 0;
  useLayoutEffect(() => {
    const list = log.current;
    if (!list) return;
    const fill = () => {
      if (chat.history || fillCount === null || !chat.earlier || !list.clientHeight) return;
      if (limit < recent.length && list.scrollHeight <= list.clientHeight) setFillCount(limit + 1);
    };
    fill();
    const resize = new ResizeObserver(() => {
      stillAtEnd(list, true);
      fill();
    });
    resize.observe(list);
    return () => resize.disconnect();
  }, [hasMessages, chat.history, chat.earlier, fillCount, limit, recent.length, newest]);
  return (
    <div className="matilda-mini-chat" data-profile={chat.profile} role="dialog" aria-label={`Small chat with ${name}`}>
      <div className="matilda-mini-bar">
        {bb && onNavigate && <ZenToggle />}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={`Speak ${name}'s replies`}
          title={`Speak ${name}'s replies`}
          aria-pressed={!sharedVoice.muted}
          disabled={sharedVoice.pending}
          onClick={() => {
            setVoiceError("");
            void setMatildaMuted(!sharedVoice.muted);
          }}
        >
          {!sharedVoice.muted ? <SoundIcon size={14} /> : <SoundOffIcon size={14} />}
        </Button>
        {(before.length > restored.length || morePages || !!saved?.entries.length || chat.history) && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={chat.history ? "Hide earlier messages" : "Show earlier messages"}
            title={chat.history ? "Hide earlier messages" : "Show earlier messages"}
            aria-pressed={chat.history}
            onClick={() => {
              if (chat.history) setFillCount(null);
              setReadError("");
              chat.setHistory(open => !open);
            }}
          >
            <History size={14} />
          </Button>
        )}
      </div>
      {bb && onNavigate && <ZenDigest close={onNavigate} />}
      {(hasMessages || moreEarlier) && (
        <div
          ref={log}
          onScroll={event => stillAtEnd(event.currentTarget, true)}
          className="matilda-mini-messages"
          role="log"
          aria-label={`${name} conversation`}
          aria-live="polite"
          aria-relevant="additions text"
        >
          {moreEarlier && <LoadOnScroll key={chat.shownEarlier} label="Loading earlier messages" loading={reading} paused={!!readError}
            onLoad={before.length > visible.length ? reveal : readEarlier} />}
          {entries.map(entry => (
            <Message
              align={entry.item.type === "userMessage" ? "end" : "start"}
              key={bubbleKey(entry)}
              className={entry.item.type === "userMessage" ? "matilda-mini-message" : "matilda-mini-message message agent matilda-message"}
              data-speaker={entry.item.type === "userMessage" ? "you" : "matilda"}
            >
              <MessageContent>
                <NoticeSource
                  source={bb && notice(entry) && typeof entry.item.noticeSource === "string" ? entry.item.noticeSource : undefined}
                  close={onNavigate}
                >
                  <Bubble variant={entry.item.type === "userMessage" ? "secondary" : "outline"}>
                    <BubbleContent>
                      <span className="sr-only">{entry.item.type === "userMessage" ? "You" : name}: </span>
                      {entry.item.type === "imageGeneration" && (
                        <GeneratedPicture src={pictureUrl(threadId, entry)} onLoad={() => {
                          if (log.current) stillAtEnd(log.current, true);
                        }} />
                      )}
                      {messageImages(entry).map((src, index) => (
                        <img key={index} src={src} alt="Sent image" className="max-h-28 max-w-full object-contain" />
                      ))}
                      {messageFiles(entry).map(({ name, text }, index) => (
                        <Disclosure key={index}>
                          <DisclosureSummary className="cursor-pointer wrap-anywhere">{name}</DisclosureSummary>
                          <pre className="max-h-28 overflow-auto whitespace-pre-wrap break-words text-start" dir="auto">{text}</pre>
                        </Disclosure>
                      ))}
                      <MarkdownText
                        reply={entry.item.type === "agentMessage"}
                        text={entry.item.type === "agentMessage" ? shownReply(message(entry)) : message(entry)}
                        allowImages={false}
                      />
                    </BubbleContent>
                  </Bubble>
                </NoticeSource>
              </MessageContent>
            </Message>
          ))}
        </div>
      )}
      {(chat.posting || chat.conversation.busy) && (
        <p className="matilda-mini-status" role="status">
          {bb && (pinned
            ? <span ref={alignMatildaSignal} className="matilda-signal" aria-hidden="true"><LoveSpotWorkingMark /></span>
            : <WorkingMark threadId={threadId} />)}
          <span className={bb ? "sr-only" : undefined}>{name} is replying…</span>
        </p>
      )}
      {chat.history && readError && (
        <div className="matilda-mini-error" role="alert">
          <span>{readError}</span>
          <Button variant="ghost" size="xs" onClick={() => void readEarlier()}>Retry</Button>
        </div>
      )}
      {chat.error && (
        <div className="matilda-mini-error" role="alert">
          <span>{chat.error}</span>
          <Button variant="ghost" size="xs" onClick={() => void chat.retry()}>
            Retry
          </Button>
        </div>
      )}
      {(voiceError || sharedVoice.error) && (
        <p className="matilda-mini-error" aria-live="polite">
          {voiceError || sharedVoice.error}
        </p>
      )}
      {chat.pictures.notice && <p className="matilda-mini-error" role="alert">{chat.pictures.notice}</p>}
      {!chat.commandNotice && compactNotice && <p className="matilda-mini-status" role="status">{compactNotice}</p>}
      {chat.commandNotice && <p className="matilda-mini-status" role="alert">{chat.commandNotice}</p>}
      {chat.startingFresh && <p className="matilda-mini-status" role="status">Starting a fresh chat…</p>}
      <form
        onDragOver={event => {
          if (event.dataTransfer.types.includes("Files")) event.preventDefault();
        }}
        onDrop={event => {
          const files = transferFiles(event.dataTransfer);
          if (!files.length) return;
          event.preventDefault();
          event.stopPropagation();
          void chat.pictures.add(files);
        }}
        aria-label={`Message ${name}`}
        className="matilda-mini-composer"
        onSubmit={event => {
          event.preventDefault();
          if (dictating || chat.startingFresh || slash.submit()) return;
          stopSpeech();
          voice.current.suppress = false;
          void chat.send();
        }}
      >
        {showMenu && <SlashMenu menu={slash} />}
        <AttachmentChips
          attachments={chat.pictures.images}
          onRemove={id => chat.pictures.setImages(current => current.filter(image => image.id !== id))}
        />
        <Input
          className="hidden"
          aria-label="Choose images"
          ref={picker}
          type="file"
          multiple
          accept="image/png,image/jpeg,image/webp,image/gif"
          onChange={event => {
            void chat.pictures.add(Array.from(event.target.files ?? []));
            event.target.value = "";
            field.current?.focus();
          }}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Attach images"
          title="Attach images"
          disabled={chat.pictures.reading}
          onClick={() => picker.current?.click()}
        >
          <AttachIcon size={16} />
        </Button>
        <Textarea
          onPaste={event => {
            const files = transferFiles(event.clipboardData);
            if (!files.length) return;
            event.preventDefault();
            event.stopPropagation();
            void chat.pictures.add(files);
          }}
          ref={field}
          {...(showMenu ? slash.inputProps : {})}
          aria-label={`Message ${name}`}
          dir="auto"
          placeholder="Message…"
          rows={1}
          autoFocus
          value={chat.draft}
          onChange={event => {
            stopSpeech();
            chat.setCommandNotice("");
            chat.setDraft(event.target.value);
          }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || dictating) return;
            if (chat.startingFresh || (slash.open && chat.draft.trim() === "/" && event.key === "Enter")) {
              if (isSendKey(event, preferences)) event.preventDefault();
              return;
            }
            if (showMenu && slash.onKeyDown(event)) return;
            if (isSendKey(event, preferences)) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
        />
        <Dictation
          provider={chat.conversation.thread?.modelProvider || "openai"}
          disabled={chat.posting}
          statusHost={statusHost}
          onBusy={dictationBusy}
          selection={() => ({
            text: draft.current,
            start: field.current?.selectionStart ?? draft.current.length,
            end: field.current?.selectionEnd ?? draft.current.length,
          })}
          onTranscript={(selection, transcript) => {
            const result = insertTranscript(draft.current, selection, transcript);
            chat.setDraft(result.text);
            requestAnimationFrame(() => {
              field.current?.focus();
              field.current?.setSelectionRange(result.caret, result.caret);
            });
          }}
        />
        <Button
          type="submit"
          variant="cutPrimary"
          size="icon-sm"
          className="send-button"
          aria-label={`Send to ${name}`}
          title={`Send to ${name}`}
          disabled={dictating || chat.startingFresh || (!chat.draft.trim() && !chat.pictures.images.length && !chat.pictures.reading)}
        >
          <SendIcon size={18} />
        </Button>
        <div className="composer-audio-status" ref={setStatusHost} />
      </form>
    </div>
  );
}
