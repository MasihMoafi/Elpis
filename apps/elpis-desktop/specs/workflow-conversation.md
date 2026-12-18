# A conversation that stays with the workflow

## Goal

Start with a request, review Mother’s plan, follow her decisions and return to the same conversation after delivery. A change of reviewer must never strand a question or draft.

## Constraints

The run owns its original request, dependencies, attempts, decisions and delivery evidence. Each real thread owns its messages, draft and permissions. The desktop may remember a conversation identifier for a run. It must check membership before opening it. No duplicated transcript, new worker or resubmission when navigating.

## Acceptance criteria

1. Open a running or saved Board. Find the original request and the way to continue with Mother at the bottom. Editing a saved request creates a separate draft. The recorded request stays intact.
2. Open Mother from a card, History or the Board. Use the ordinary chat and composer. Choose the original chat, a previous review or a worker attempt. Back to workflow stays visible even at the end of a long thread and returns to the exact run.
3. Leave an unsent question in one review, open another and come back after reload. The first question is still there, separate from the second. A new review must not make an older chat unreachable. An unavailable or removed chat must never redirect a send.
4. Show each decision with its reason and link the work to its actual evidence. Keep internal routing messages out of normal conversation. Reopening or losing a connection must never run the graph.
5. Where the catalog offers Astra Persistent, use it for the Mother of a new Astra plan. Preserve saved choices. Mother waits for dependencies and independent checks, revises failed work and reviews the complete set of results before accepting delivery. A report, missing check or failed handoff cannot stand in for a delivered change.
6. A finished assignment does not establish that its changes reached the project. History, the Board and the conversation must agree when approval is missing. A declined review stays linked to its exact candidate.
7. When a Persistent review identifies one isolated writer with no dependent work beyond its checks, offer **Fix with Mother**. Reopen that writer and its checks in the same run. Retain the previous finding and every chat. Refuse stale or edited work. Only a fresh review of the revised files may apply them.
8. Before Mother checks the completed work, combine the latest writer revisions in an isolated folder. Give Mother that folder, its revision and the models that handled each assignment. Keep the candidate private until the check passes. If the combined files change during this check, withhold approval. A retry of the final check must reuse completed assignments.
9. After delivery, opening a previous review or worker attempt keeps its conversation and draft. If Elpis removed that chat’s temporary folder, use the delivered project for follow-ups. Keep active chats, existing folders, manual choices and permissions intact.

## Out of scope

No migration of old threads, changes to access rights or automatic approval of project edits. Reverting the desktop leaves the engine’s existing run and chat files readable.
