# Elpis agent rules

Elpis is a continuity layer for coding agents. It keeps the goal,
admitted context, tool and permission boundary, and evidence of what
changed visible when the provider, model or local runtime changes.

## Engineering principles

Apply these rules across the desktop app, terminal, bridge and engine.
For each change, identify what the user should see, which component owns
that behavior and how to prove it. Use the same criteria in code review.

### Optimistic UI

Show the expected result as soon as the user acts. Save the change in the
background. A spinner alone acknowledges input but leaves the user waiting
for the result.

Use this pattern when the result is predictable, success is likely and
Elpis can reverse the visible change without losing work. Otherwise show
what started and wait for confirmation before claiming success.

| Action | Show on input | Wait for confirmation before |
| --- | --- | --- |
| Rename, pin or archive a chat | Change the title, position or list membership | Treating the change as saved |
| Import chats | Subtract the batch and hide an exhausted source | Reporting imported chats or opening their history |
| Send a message | Show the user's message once and retain the draft for retry | Marking it delivered or showing a reply |
| Change provider or permissions | Show the selected value as pending | Routing requests or granting access |
| Stop a turn or permanently delete data | Show the request in progress after any required confirmation | Reporting that the turn stopped or the data is gone |

Keep the last confirmed state separate from pending changes. Apply each
change once, even if an event and a response both report it. Keep typing
and navigation available. Block only conflicting actions.

On refusal, reverse only the failed change. Restore the item's position
and the user's input. Explain the failure and offer a retry. On partial
success, keep confirmed work. If the reply is lost, check what took effect
before retrying. An older response must never undo a newer choice.

Test the timing, not just the final screen. Hold the response, perform the
real action and assert the visible result **before** releasing the response.
Then check success, refusal and retry. Where requests can overlap, finish
them in reverse order. See the [import](apps/elpis-desktop/tests/import-chats.test.cts)
and [sidebar](apps/elpis-desktop/tests/desktop-small-fixes.test.cts) tests.

### Design and change code

- Start with the user's task. Compare existing interactions before adding
  controls. For a new interaction with no precedent, compare small working
  alternatives using the same task.
- Trace callers, data owners and other views of the same state. Ask what
  design would fit if the new requirement had existed from the start.
  Remove obsolete paths before adding another layer.
- Choose data structures for the operations they support. Represent mutually
  exclusive states with variants. Parse external data at the boundary and
  derive types from the owning schema. Keep state transitions independent
  of transport and rendering.
- Give independent writers separate state. When they must share a target,
  enforce ordering in code. Make retries safe after a crash by checking the
  current state and applying only the missing changes.
- Keep one owner for each decision. Migrate internal callers and remove the
  old interface together. Preserve public compatibility and stored data.

### Diagnose and verify

- Reproduce the failure and trace it to the first wrong decision. If two
  fixes fail the same check, state and test their shared assumption first.
- Work in small, verifiable steps. For migrations, name the final behavior,
  the checks at each step and any temporary breakage. Keep intermediate
  changes reversible. Ask before irreversible actions or changes in scope.
- Automate repeated work and turn recurring mistakes into types, checks or
  regression tests. Test observable behavior, not private helper calls.
- Keep input and the first usable frame independent of optional services
  and old chat contents. Start helpers on demand. Use completion events
  when available. Bound caches and queues at their owner. A preview must
  lead back to the full result. Never silently discard accepted work.
- Compare the same completed work in alternating runs. Verify outputs and
  recovery, then report the bottleneck, median and range. Distinguish time
  to first input from completion, executable bytes from resident memory,
  and one process from the whole tree. Explain growth against the base.
  See the [desktop comparison](apps/elpis-desktop/scripts/profile-memory.mts)
  and [saved chat replay](scripts/profile-bridge-history.mts).
- Summarize long logs and keep evidence private. Record the revision,
  checked behavior, evidence location and unverified cases for the next agent.

## Thesis

Users should be able to change provider, model or runtime without losing
the working agreement that makes an agent useful. The provider owns the
model; Elpis owns the durable, inspectable working boundary.

## Non-goals

- Diverging from shared Codex terminal behavior without a stated reason.
- Inventing desktop conventions that conflict with ordinary chat desktop
  apps without a stated reason.
- Claiming production readiness from unit tests, source inspection or a
  narrow smoke test.
- Integrating with or depending on CloudRoom.

## Start here

- Product and architecture guide: `docs/GUIDE.md`.
- Terminal requirements: `docs/TUI_SPEC.md`.
- Desktop requirements: `apps/elpis-desktop/SPEC.md`.
- Desktop testing contract: `apps/elpis-desktop/TESTING.md`.
- Contribution commands: `CONTRIBUTING.md`.
- Filesystem, network and release boundaries: `docs/SHIPPING_RULES.md`.
- If `.agents/AGENTS.local.md` exists, read it before acting. It is
  maintainer-local, untracked and must never be committed.

## Rules

- Start public branches from the reviewed main-line base named by the
  task; do not infer it from an old checkout or branch name.
- This repository is public. Never commit credentials, private chats,
  personal paths, account data, session logs or machine-specific state.
- Keep changes small and evidence-driven. A user-visible behavior claim
  needs the real surface: the desktop window for desktop behavior or the
  terminal UI for terminal behavior, using an isolated profile.
- Never restart, quit, reinstall or overwrite the maintainer's running
  app. Verification uses a disposable profile, home, runtime and display.
- Do not run local release or heavyweight Rust/Desktop builds unless the
  task explicitly calls for one. Use targeted checks locally and the
  GitHub build matrix for heavy artifacts.
- Preserve provider choice, durable context, permission visibility,
  recovery behavior and the user's existing data. Migration or cleanup
  must be reversible and evidenced.
- Reuse existing engine, bridge and renderer paths. Do not add parallel
  state stores or bypass the permission/approval boundary.
- Test first where behavior can silently do nothing: show the failure,
  then the pass, with positive and negative cases.
