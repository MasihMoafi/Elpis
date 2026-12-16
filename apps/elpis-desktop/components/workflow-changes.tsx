import { Disclosure, DisclosureSummary } from "@/components/ui/disclosure-summary";

export type WorkflowReview = {
  status: string;
  source?: string;
  path?: string;
  stat?: string;
  diff?: string;
  diffTruncated?: boolean;
  error?: string;
};

export function WorkflowChanges({ review, pending }: { review: WorkflowReview; pending: boolean }) {
  const merged = review.status === "merged";
  const reviewing = pending || review.status === "reviewing";
  if (!merged && !reviewing && review.status !== "ready") return null;
  let status = "Changes are separate from the project. The Mother agent must approve them before they can be applied.";
  if (merged) status = "Changes applied to the project.";
  else if (reviewing) status = "The Mother agent is reviewing the changes.";
  else if (review.error?.trim()) status = "Changes were not applied. Check the review issue before trying again.";
  return (
    <div className="min-w-0 space-y-2 rounded-md border border-border p-3">
      <p role="status">{status}</p>
      {review.source && <p className="text-muted-foreground break-all">{review.source}</p>}
      <Disclosure>
        <DisclosureSummary>View changes</DisclosureSummary>
        {!merged && review.path && <p className="break-all">Working folder · {review.path}</p>}
        {review.stat && <pre className="overflow-auto text-xs">{review.stat}</pre>}
        {review.diffTruncated && <p>Only part of the diff is shown.</p>}
        {review.diff ? (
          <pre className="max-h-72 overflow-auto text-xs" dir="ltr">{review.diff}</pre>
        ) : (
          <p>No text diff was saved.</p>
        )}
      </Disclosure>
    </div>
  );
}
