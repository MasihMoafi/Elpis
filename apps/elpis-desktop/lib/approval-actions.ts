import type { RefObject } from "react";
import { api, type Approval } from "@/lib/api";
import { errorText } from "@/lib/error-text.mts";
import { approvalDraftKey, type useApprovalDrafts, type useSubmitOnce } from "@/lib/use-drafts";
import type { useRuntimeState } from "@/lib/use-runtime-state";

type Inputs = {
  approvals: ReturnType<typeof useApprovalDrafts>;
  submissions: ReturnType<typeof useSubmitOnce>;
  runtime: ReturnType<typeof useRuntimeState>;
  request: RefObject<number>;
  restoreComposerFocus: (origin: Element | null) => void;
  setError: (message: string) => void;
  insteadRecoveries: { current: Record<string, string> };
  failures: { current: Record<string, string> };
};

export function createApprovalActions({
  approvals,
  submissions,
  runtime,
  request,
  restoreComposerFocus,
  setError,
  insteadRecoveries,
  failures,
}: Inputs) {
  const { answersFor, draftAnswer, clearApprovalDraft } = approvals;
  const { pending: pendingDrafts, submit: submitDraft } = submissions;
  const { setApprovals } = runtime;
  /** Answers a request; `instead` is "Deny, and tell Elpis what to do instead" (body: { text }). */
  /** An approval card's answers, sending and drafts: the same wherever the card is shown. */
  const approvalCardProps = (approval: Approval) => {
    const key = approvalDraftKey(approval);
    return {
      approval,
      answer: (id: string, body: unknown) => answer(approval, id, body, key),
      deny: (id: string, text: string) => answer(approval, id, { text }, key, true, text),
      busy: !!pendingDrafts[key],
      answers: answersFor(approval),
      ...(insteadRecoveries.current[key] ? { insteadRecovery: insteadRecoveries.current[key] } : {}),
      ...(failures.current[key] ? { failure: failures.current[key] } : {}),
      onAnswerChange: (id: string, value: string[]) => {
        delete failures.current[key];
        draftAnswer(approval, id, value);
      },
    };
  };
  async function answer(approval: Approval, id: string, body: unknown, key: string, instead = false, insteadText = "") {
    const originalFocus = document.activeElement,
      originalRequest = request.current;
    const at = runtime.approvals.findIndex(item => item.id === id);
    delete failures.current[key];
    setApprovals(prev => {
      const current = prev.findIndex(item => item.id === id);
      return current < 0 ? prev : [...prev.slice(0, current), ...prev.slice(current + 1)];
    });
    try {
      await submitDraft(key, () => api(`/approvals/${encodeURIComponent(id)}${instead ? "/instead" : ""}`, body));
      delete insteadRecoveries.current[key];
      clearApprovalDraft(id);
      if (request.current === originalRequest) restoreComposerFocus(originalFocus);
    } catch (error) {
      setApprovals(prev => {
        if (prev.some(item => item.id === id)) return prev;
        const next = [...prev];
        next.splice(Math.min(at < 0 ? next.length : at, next.length), 0, approval);
        return next;
      });
      if (insteadText) insteadRecoveries.current[key] = insteadText;
      const message = errorText(error);
      failures.current[key] = message;
      setError(`Could not answer the request: ${message}`);
    }
  }
  return { approvalCardProps };
}
