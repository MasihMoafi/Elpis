# Elpis Technical Guide

A user approves a proposal, narrows its scope, then switches models halfway through the work. What can the next model do? Which decision still applies? Where can the user see what actually changed?

Those questions define the architecture. Elpis controls what goes into each request, which actions may run and what evidence survives. A model can propose a plan or summarize a result. The application must still enforce the user's permissions and preserve the record behind that result.

## Runtime Architecture

Follow one request through the system.

| Step | Responsibility | Where to look |
| --- | --- | --- |
| 1. Receive | The desktop bridge or terminal sends a request for a particular thread. The interface shows the selected runtime, provider and model. | [Desktop bridge](../apps/elpis-desktop/bridge/server-threads.mts) · [Terminal](../codex-rs/tui/src/chatwidget.rs) |
| 2. Assemble | The session combines active history with the instructions, files and memory admitted for this workspace. | [Admission](../codex-rs/core/src/elpis_admission.rs) · [History](../codex-rs/core/src/context_manager/history.rs) |
| 3. Run | The chosen runtime runs the model loop. A provider adapter translates the request when the provider uses a different protocol. | [Turn loop](../codex-rs/core/src/session/turn.rs) · [Provider routes](providers.md#1-routes) |
| 4. Authorize | Before a tool runs, the runtime applies the current permission policy and any limits imposed by the execution environment. | [Permission baseline](#permission-baseline) · [Security](SECURITY.md) |
| 5. Record | The session records events and checkpoints. The interface uses those records to show commands, changes, failures and verification. | [Session](../codex-rs/core/src/session/mod.rs) · [Replay](../codex-rs/core/src/session/rollout_reconstruction.rs) |

A tool result can start another pass through the loop. A user can change permissions during that loop. Checking only at the start of the turn would let later actions run under stale permissions.

## Session Semantics

Three records answer different questions.

| Question | Record | What changes it |
| --- | --- | --- |
| What happened? | The session transcript, command results and workspace artifacts | New actions and observations |
| What can the model see now? | The active request | Admission changes, new messages and compaction |
| What should travel to a fresh thread? | The admitted goal, checkpoint and durable memory | Explicit edits and configured saving rules |

A provider thread identifier helps resume a conversation on that provider. A [portable checkpoint](sessions.md#3-portable-checkpoint-layout) lets another runtime continue without that identifier. [Exact resume and lean continuation](sessions.md#1-two-continuation-modes) have different costs and preserve different evidence.

### A decision across compaction

An assistant proposes changing both clients. The user says “Approved,” then adds “Terminal only.” The first reply means little without the proposal. Dropping the correction makes the approval look broader than it was.

The [retention policy](context.md#what-survives-compaction) governs which original passages accompany the summary. Elpis rebuilds the active request from those passages, the summary and current context. An old permission mentioned in that history cannot authorize a tool call. For a disputed result, follow the evidence back to the transcript or artifact.

### State Layout

[Runtime home](../readme.md#how-it-works) · [Memory and checkpoints](context.md#3-memory-and-checkpoints) · [Context Ledger](context.md#4-context-ledger-and-admission)

### Deferred Decisions

Whether Elpis should ever switch automatically from exact resume to lean continuation remains open. Today the user chooses the mode.

## Providers

Runtime selection determines who runs the loop. Provider selection determines where inference runs. Authentication identifies the account that can use that route. Changing one must leave the other choices visible and preserve the workspace's continuity records.

See [provider routes and limitations](providers.md) for native connections, the local translation gateway and subscription bridges.

### Authentication Boundary

Checking an account through the app server must leave threads, turns and tools idle. The [status check](../scripts/codex-auth-status-smoke.sh) exercises that boundary. Compatible OpenAI routes may share the contained login and refresh implementation. Keep bearer tokens out of interface events, logs and secondary credential stores.

### Permission Baseline

| Mode | Allowed without a prompt | Requires approval |
| --- | --- | --- |
| Read Only | Read workspace files | Edits or internet access |
| Default | Read and edit workspace files and run commands within the workspace | Internet access or work outside the workspace |
| Full Access | Commands, filesystem access and internet access | No Elpis approval prompts |

A confirmed permission change governs later tool dispatches in the active turn. Switching Claude or Gemini (Antigravity) out of Full Access stops the active turn, so its provider process cannot keep bypass permissions. The next message uses the selected mode. For attached environments, the restrictions of the environment's owner stay authoritative.

## UI Identity

The terminal and desktop expose the same working agreement. Users need to see the active model, workspace, admitted context and permission mode where they direct the work. The interface should link a reported result to the action that produced it.

## Requirements

### Confirmed Requirements

The identifiers below connect the architecture to the [terminal](TUI_SPEC.md) and [desktop](../apps/elpis-desktop/SPEC.md) contracts. [Current acceptance](../ES.md) and [open requests](../REQUESTS.md) are tracked separately.

| Requirement | Contract |
| --- | --- |
| R1 | [Runtime ownership](#runtime-architecture) and [provider choice](#providers) |
| R2 | [Permission enforcement](#permission-baseline) and [visible evidence](#acceptance) |
| R3 | [Context admission](context.md#1-admission-requirements) and [what survives compaction](context.md#what-survives-compaction) |
| R4 | [Session continuity](sessions.md) |
| R5 and R6 | [Memory, creator rules and project instructions](context.md#3-memory-and-checkpoints) |
| R8 | Workspace semantic search uses a user-registered Model Context Protocol server. Dictation uses an external tool. Keep their machine learning dependencies outside Elpis. See [desktop dictation](../apps/elpis-desktop/README.md). |
| R11 | Keep native Anthropic access and the [Claude subscription bridge](../tools/elpis-claude/acp-bridge.mts) separately selectable. The standalone `elpis claude` proxy has its own [account switcher](../tools/elpis-claude/claude-accounts.mts). |
| R12 | [Work graph scheduling and verification](WORK_GRAPHS.md) |

### Product Scope Decisions

Preserve shared Codex terminal behavior and interaction quality. Document approved departures. New slash commands require an explicit product decision.

### Acceptance

Follow one task through a compaction or provider change. Can the user identify which runtime acted, which instructions survived, what changed and where to inspect the verification? Repeat with a revoked permission and a failed command. The interface must distinguish a proposal, an attempted action and a verified result.

## Source Map

Check upstream behavior against its committed source. An upstream capability becomes an Elpis feature only when it fits Elpis's contracts and passes its Elpis acceptance check.

### Codex: Execution and Interface Reference

The source is [openai/codex](https://github.com/openai/codex). The contained tree includes the app server, protocol, terminal and core runtime.

Codex is the contained foundation for thread/turn semantics, streaming, file changes, commands, approvals, sandboxing, sessions, and TUI ergonomics. At runtime, Elpis never loads code from the donor clone and never requires it.

Keep the upstream boundary easy to audit.

- Pin an unmodified upstream Codex release.
- Carry Elpis as copied Elpis-owned modules and crates, plus a few small, marked seams in upstream files.
- Switch unwanted upstream surfaces off by configuration, proven by a network-capture eval, instead of deleting them.
- Absorb a new release by rebasing the Elpis commits onto a new vendor commit.

See [provider routes](providers.md#1-routes) for protocol translation.

### Codex Import Provenance

See [codex-rs/ELPIS_UPSTREAM.md](../codex-rs/ELPIS_UPSTREAM.md).

### Preserve-First Behaviors

Preserve these seams and their tests when changing the foundation. Paths are relative to `codex-rs/`.

| Behavior | Principal Codex source |
| --- | --- |
| Permission types and profiles | `protocol/src/protocol.rs`, `protocol/src/models.rs`, `utils/approval-presets/` |
| Patch safety and writable-root checks | `core/src/safety.rs`, `core/src/tools/handlers/apply_patch.rs`, `apply-patch/` |
| Shell lifecycle and running processes | `core/src/tools/handlers/unified_exec.rs`, `core/src/tools/runtimes/unified_exec/`, `exec/` |
| Sandbox enforcement | `core/src/tools/sandboxing.rs`, `sandboxing/`, `linux-sandbox/`, `execpolicy/` |
| Command event rendering | `tui/src/chatwidget/command_lifecycle.rs`, `exec_cell/`, `exec_state.rs` |
| File/patch event rendering | `tui/src/chatwidget/tool_lifecycle.rs`, `history_cell/patches.rs`, `diff_render.rs` |
| Approval interface | `tui/src/chatwidget/permissions_menu.rs`, `permission_popups.rs`, `bottom_pane/approval_overlay.rs` |
| Event routing and replay | `tui/src/chatwidget/protocol.rs`, `replay.rs`, app-server protocol item types |
| Session/thread storage | `rollout/`, `thread-store/`, `state/` |
| OpenAI login and refresh | `login/` and its narrow auth dependencies |
| Provider definitions | `model-provider/`, `model-provider-info/`, `core/src/client.rs` |

### Stable Task Boundaries

Action rendering, permissions, and mouse selection and copy (terminal-native selection, copy-faithful raw scrollback) each own their files in the table above. Keep their colocated tests and snapshots. `chatwidget.rs` and `chatwidget/protocol.rs` are shared seams, not areas for general cleanup.

## Engineering Rules

Derive protocol shapes from the contained version. Name the actual isolation mechanism when describing a sandbox. Cover each change with focused behavior checks and distinguish implemented behavior from design proposals.

## Verification

Verify in proportion to the change, and establish behaviour, not just compilation.

- Agent workflow, delegation, acceptance and worker discipline: the local `AGENTS.md`.
- Terminal build and test commands: [CONTRIBUTING.md](../CONTRIBUTING.md#building-the-terminal-app); local build limits, formatting and the `verify-elpis` selector: [LOCAL_BUILD_RULES.md](LOCAL_BUILD_RULES.md).
- Release, machine-boundary, clean-install and release verification: [SHIPPING_RULES.md](SHIPPING_RULES.md).
- Security policy: [SECURITY.md](SECURITY.md).
- CI Rust formatting, focused tests, release build, executable identity, and artifact verification: [`.github/workflows/embedded-elpis-linux.yml`](../.github/workflows/embedded-elpis-linux.yml).
