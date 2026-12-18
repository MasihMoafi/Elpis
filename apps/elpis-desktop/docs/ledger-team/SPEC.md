# Running a project from its Ledger

## Goal

After one deliberate start, Elpis should keep the authorized project moving even when its own desktop fails. The project owner sets priorities and decides exceptions. The coordinator should be able to answer what is running, what changed, what failed and who needs to act from the same records the runner uses.

The [desktop contract](../../SPEC.md#workflows) and [work graph contract](../../../../docs/WORK_GRAPHS.md) still apply. The following architecture is proposed. The acceptance gates describe delivery criteria, not claims about the installed app.

## Constraints

### Family rules

- Mother owns the goal, dynamic roles, dependency plan and verification. She cannot edit the deliverable. Use Arena to compare plans before dispatch. Record the selected plan, its most consequential failure case and why the alternative lost.
- Before work starts, bind each outcome to its user-visible examples, protected behavior, exclusions, evidence, permitted effects, resources and dependencies. A parent can narrow a child's authority. No worker can widen it. Require a concrete input from each prerequisite. Hold an ambiguous assignment and continue independent work.
- At most ten children may run concurrently under one Mother. Use fewer when work overlaps or completed work waits for review. Each mutable resource has one concurrent owner, even across worktrees. Shared inputs are versioned. Direct messages between children require an explicit exception from Mother for a particular need.
- Workers supply results and evidence. Mother personally verifies each outcome on the exact candidate. Required automated checks can block acceptance. A check step supplies evidence only. A worker's report, an empty change, a passing test count or a summary alone cannot establish that the intended behavior works. Approval and permission to deliver are distinct.
- Enforce known invalid states in types, static checks and the runner. Test observable outcomes where those checks cannot decide correctness. The existing runner remains the single authority for durable execution state across desktop clients.

### Execution

- **Authority.** In Workflows, show the selected project, authorized task revisions, models, write paths, retry and usage limits before Run. Preview, reconnect and opening history are inert. Stop revokes future launches. Recheck permissions before each effect. Never infer permission to spend, send, publish, merge or install from task text. Leave private review content out of the team view.
- **Plan.** For the coordinator, the [Ledger reader](../../lib/ledger-flow.ts) turns project records into scoped implementation work, review, release and waiting queues. Parents group work. A prerequisite needs a confirmed Installed or Live result. For a dependent, distinguish planning its future assignment from releasing it to run. Missing scope, decisions, cycles and incomplete evidence stay visible. Prioritize functionality, including usability, before polish.
- **Execution.** The [workflow runner](../../bridge/workflow-acp/create-run-api.mts) owns the durable journal. For each authorized task, derive a step key from canonical project, task identifier, hash of scope, acceptance criteria and prerequisite receipts, phase and attempt. Reserve the key and canonical write paths atomically before dispatch. Independent writers use isolated worktrees. A writer delivers a change and focused evidence. Code enforces boundaries, capacity, prerequisites and verification. The coordinator judges fitness, owns review and sends bounded repairs back to the writer. Use remote checks. No extra agents for read-only inspection.
- **Recovery.** Persist intent before launch and record worker, run, commit, evidence and result against the key. After restart reconcile persisted claims with the runner before retry. Reattach live jobs and reuse confirmed results. Investigate unknown effects without repeating them. After a confirmed failure, continue unrelated work and surface only decisions requiring the project owner.
- **Output.** The coordinator updates the same project Ledger conditional on unchanged revision. A writer result moves to Verify, passing checks to Tested. Only live or installation evidence closes delivery. Workflows shows real connections from tasks to attempts, chats, evidence and blocked successors. Rescan eligible work after a receipt, authorized change or recovery. New tasks outside the agreed scope wait for authorization.

## Acceptance criteria

The coordinator may close gates 1–5 after comparing a remote run and an isolated app interaction against each case. Record links to the exact run and receipt in Ledger. A failed gate stays open for repair and retest. The project owner owns new authority and final acceptance. The links below identify each verification surface until a run supplies proof.

1. **Selection — open.** Give the [planner](../../lib/ledger-flow.ts) two independent leaves, a shared path, a parent, an unknown scope and an unmet need. Prepare the team. Only authorized, disjoint leaves start. A cycle refuses the plan. Show why each remaining task waits.
2. **Dispatch — open.** Use the [Board](../../components/agents-canvas/ledger-board.ts) to start the same project from two windows, then disconnect one. Observe one writer per key, parallel independent writers and zero concurrent overlapping writes. Hold conflicting claims.
3. **Recovery — open.** Kill the desktop before and after the [runner](../../bridge/workflow-acp/create-run-api.mts) acknowledges launch. Reopen using a separate known-good build. Recover the same run or an explicit uncertain state. Stop and reconnect must launch nothing.
4. **Verification — open.** Fail a prerequisite check, change the scope during review, then submit an old success. The [graph](../../lib/canvas-plan-graph.ts) must reject stale evidence and keep descendants blocked. Unrelated work proceeds. A fresh, accepted installation unlocks the child exactly once.
5. **Visibility — open.** Compare the [Board](../../components/agents-canvas/canvas.tsx) with runner records during success, refusal and recovery. Each displayed active worker has a live assignment. Selecting evidence opens the matching run. Editing a saved request preserves existing drafts and starts no work.
6. **Adoption — open.** The project owner compares the same bounded repair under manual and autonomous coordination with the same permissions. Keep manual recovery available until all preceding gates pass and the owner accepts the result.

### Family pilot

All gates below are open. Mother owns the verdict. The runner must refuse invalid transitions. Attach observations to the matching [run record](../../bridge/workflow-acp/create-run-storage.mts), including task and plan revision, candidate, inputs, expected and actual behavior, actor and evidence location. The links identify the surfaces to exercise until real evidence exists.

7. **Plan before work.** Give the [Board](../../components/agents-canvas/board-prompt.tsx) one request. Inspect the plan before starting it. No writer has started. A missing observable outcome, a cycle or two proposed simultaneous owners of one resource blocks the unsafe launch. Show the precise reason and let Mother revise the plan within existing authority.
8. **Capacity and isolation.** Offer eleven independent assignments to the [runner](../../bridge/workflow-acp/create-execution.mts) with available capacity above ten. Observe at most ten active children. A freed slot admits a waiting eligible child once. A direct message without permission must not arrive. A permitted question cannot change the receiver's rights.
9. **Evidence before approval.** Submit only “looks good” to [Mother’s review](../../bridge/workflow-acp/create-review.mts). The candidate stays unaccepted. Repeat with a failing mandatory check and a positive verdict, then with proof from another revision. Neither may pass. With current evidence Mother checks the user's original action, a hard variation and a protected neighboring behavior. Rejection names the failing observation and returns a bounded repair to its owner.
10. **Real Board outcome.** Save a Translate workflow with a draft and an extra agent. Reopen it. Mother must see one prompt, recover the same request and graph under Board tools and reach History. Edit the request, attempt both keyboard and button launch and observe zero outdated starts. A deliberately broken candidate that merely hides the graph by deleting it must fail review. Inspect the integrated candidate after a repair.
11. **Compare delivery.** On matching starting revisions and permissions compare manual and family runs. Measure time through the last accepted behavior, review wait, owner attention, actual cost and regressions. Count each agreed outcome once. Blocked and refused outcomes remain in the denominator. The proposed two-hour target covers the frozen pilot only. Any missing mandatory behavior, duplicate effect or unauthorized spend fails the pilot. Only the project owner decides whether to expand it.

## Out of scope

A second scheduler, an always-on service started without permission, automatic publication, a new provider dependency and decorative animation. Launching a prepared batch alone does not satisfy this specification.

Whether workers can formally challenge the plan and when to introduce peer families remain undecided. The pilot grants neither new authority.
