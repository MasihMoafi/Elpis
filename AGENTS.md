# Elpis agent rules

Elpis is a continuity layer for coding agents. It keeps the goal,
admitted context, tool and permission boundary, and evidence of what
changed visible when the provider, model or local runtime changes.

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
