<div align="center">

## Never lose a thread again.

**You run an agent inside Elpis, and it becomes Elpis.**

**Elpis is an open-source fork of OpenAI's Codex CLI that keeps the proven execution foundation while adding explicit context control, durable continuity, auditable pruning, and provider-neutral ownership around the model loop.**

[![Linux verification](https://img.shields.io/github/actions/workflow/status/MasihMoafi/Elpis/embedded-elpis-linux.yml?branch=main&label=verification&style=flat-square)](https://github.com/MasihMoafi/Elpis/actions/workflows/embedded-elpis-linux.yml)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue?style=flat-square)](LICENSE)
[![Telemetry](https://img.shields.io/badge/telemetry-off%20by%20default-brightgreen?style=flat-square)](#privacy-and-ownership)

[Install](#quickstart) • [Features](#core-features) • [Evaluation](#evaluation-status) • [Docs](#documentation)

</div>

![Elpis interactive terminal demo](docs/assets/demo.gif)

![Elpis context audit — selective pruning and evidence trail](docs/assets/evidence.gif)

Concept walkthrough of the admission flow — Smart Prune scanning a completed tool
result before the main model sees it (illustrated with fixture data, not a captured session):

![Elpis concept walkthrough — launch, Context Ledger, and Smart Prune admission, illustrated](docs/assets/elpis-scroll-demo.gif)

<details><summary>Historical terminal captures · September 9</summary>

![Elpis startup, Elpising, streaming text, and Context Ledger animations — development widget captures](docs/assets/elpis-context-motion-20260909.gif)

![Context breakdown in dark mode, with distinct category colors and visible free capacity](docs/assets/elpis-context-dark-20260909.png)

![The same context breakdown in light mode](docs/assets/elpis-context-light-20260909.png)

![Elpis Context Ledger with matching category colors and the Quiet Rail composer](docs/assets/elpis-context-ledger-20260909.png)

**September 9 development preview · local visual updates to UI commit `40838f83`.** Native Rust widget captures
with illustrative session data: matching context colors, visible unused capacity, readable Elpising motion, startup
dissolve, and coalescing responses. These changes are newer than the September 5
`v0.2.0` release; the screenshots are not a promise that the release contains them.

</details>

## Contents

- [Quickstart](#quickstart)
- [What is Elpis](#what-is-elpis)
- [Elpis vs. Codex](#elpis-vs-codex)
- [Why Elpis](#why-elpis)
- [Core Features](#core-features)
  - [Context engineering](#context-engineering)
  - [Context Ledger and observability](#context-ledger-and-observability)
  - [Live session dashboard](#live-session-dashboard)
  - [Sessions and continuity](#sessions-and-continuity)
  - [Memory](#memory)
  - [Deterministic work graphs](#deterministic-work-graphs)
  - [Bring your own provider](#bring-your-own-provider)
  - [Integrations and tools](#integrations-and-tools)
  - [Privacy and ownership](#privacy-and-ownership)
- [Evaluation status](#evaluation-status)
  - [RQ1: Context Reduction & Operating Hygiene](#rq1-context-reduction--operating-hygiene)
  - [RQ2 & RQ3: Target Retention & Task Quality](#rq2--rq3-target-retention--task-quality)
  - [RQ4: Pruning Overhead & Token Economics](#rq4-pruning-overhead--token-economics)
  - [RQ5: Forensic Auditability](#rq5-forensic-auditability)
- [Documentation](#documentation)
- [License](#license)

## Quickstart

Linux x86_64. Download from the [v0.5.5 release](https://github.com/MasihMoafi/Elpis/releases/tag/v0.5.5):

- **Ubuntu 24.04 or Debian 13 and later** — `sudo apt install ./elpis_0.5.5_amd64.deb ./elpis-desktop_0.5.5_amd64.deb`, then `elpis-app`.
- **Fedora, Arch and Omarchy** — Run `chmod +x Elpis-0.5.5-x86_64.AppImage`, then `./Elpis-0.5.5-x86_64.AppImage`. Add `elpis` to open the terminal app.
- **Arch, Omarchy (native package):** `git clone https://github.com/MasihMoafi/Elpis && cd Elpis/packaging/aur/elpis-bin && makepkg -si`.
- **Terminal app only:** `curl -fsSL https://raw.githubusercontent.com/MasihMoafi/Elpis/v0.5.5/scripts/install-elpis.sh | ELPIS_RELEASE_VERSION=v0.5.5 bash` (read it first).

Both apps share one engine and one state folder. Sign in with ChatGPT or Claude, or set up a provider. Claude models run through your own [Claude Code](https://code.claude.com) install.

State lives in `~/.elpis-next`, or the directory selected by `ELPIS_HOME`; inherited
`CODEX_HOME` is ignored. The v0.3.0 database is incompatible with this foundation
and is preserved rather than automatically migrated. See the
[current release README](https://github.com/MasihMoafi/Elpis) for upgrades and rollback.

## What is Elpis

Elpis is a provider-neutral coding-agent environment. The selected model or runtime performs
inference; Elpis owns the surrounding working state: context admission, continuity, memory,
permissions, tools, evidence, and the terminal interface.

It starts from OpenAI's Apache-2.0 Codex CLI and preserves its execution foundation — terminal
UI, patches, permissions, sandboxing, sessions, and tool lifecycle — while adding a continuity-
first control layer around it. Change the provider without throwing away the project context.
Nothing about the project has to be explained twice.

Different paths. Same roots. One shared project.

## Elpis vs. Codex

Elpis keeps OpenAI Codex's Rust turn loop, tool execution, patch handling, sessions, and OS sandbox. The controls below are the Elpis layer around that foundation.

| Capability | Upstream Codex | Elpis |
| --- | --- | --- |
| Context admission | Loads instruction context automatically, without a per-item admission view in the terminal. | **Context Ledger** (`admission.toml`) shows every instruction file, memory, and chosen file with its token estimate and lets you include or exclude each row. |
| Large tool outputs | Keeps raw outputs in history until truncation or compaction rewrites the conversation. | **Smart Prune** (experimental) can shorten a new tool result without changing the earlier prompt prefix. It records the original before using a shorter version. A failed attempt keeps the original. |
| Multi-agent orchestration | Has helper agents, but no deterministic folder-scoped dependency graph. | **Work graphs** check dependencies and write scopes before starting tasks. Writers can run in separate Git worktrees when you choose isolation. |
| Model providers | Centers on OpenAI-compatible local use. | GPT, Claude, Gemini, and OpenRouter share one thread state through Elpis's provider adapters. |
| Apps and observability | A terminal-first local interface. | One Rust engine backs the terminal app and the Linux desktop app, with a per-request timeline of tokens, tool calls, and cache hits. |

### How Smart Prune works inside the turn loop

In [Elpis 0.5.5](https://github.com/MasihMoafi/Elpis/blob/v0.5.5/codex-rs/core/src/session/turn.rs#L3398-L3408), `drain_in_flight` collects completed tool results. With Smart Prune enabled, `optimize_pending_outputs` sees the results before `record_step_items` writes them to history.

1. Finished tool outputs enter a temporary pending list before touching conversation history.
2. Deterministic gates skip non-text items, outputs under 1,024 estimated tokens, runtime failures, and post-tool hook feedback. Batches stay under 24,000 estimated tokens.
3. Eligible outputs go to a separate optimizer call (`gpt-5.6-luna` by default, with a 180-second inactivity timeout) under a strict JSON schema requiring `compact` or `unchanged` for every call ID.
4. Validation is all-or-nothing: a missing, duplicate, or invalid call ID rejects the batch, returns the raw outputs, and disables Smart Prune for the rest of that turn. A `compact` decision is accepted only when it saves at least 256 tokens and at least 20 percent.
5. Before admission, `codex-rs/core/src/session/smart_prune_audit.rs` writes the exact original and compacted output into a private `.pending-*` directory, fsyncs the record, publishes it with an atomic rename under `logs/smart-prune/admissions`, and attaches a SHA-256 source pointer.
6. Elpis appends the result without rewriting earlier messages. Shortening a new tool result preserves the existing prompt prefix. A [cache hit](https://developers.openai.com/api/docs/guides/prompt-caching/) depends on the provider finding a matching entry.

## The desktop app

The Electron desktop app and the terminal share a Rust engine and a state folder, `~/.elpis-next`.

Chat with GPT, Claude and Gemini models; use your ChatGPT or Claude subscription or an API key, and switch models without losing the thread. Use Context to inspect the files and instructions included with a message. The project Ledger lives in the sidebar. Import chats from Claude Code, Codex and fx (saved text only).

Choose a light or dark palette in Settings → Appearance.

![One Elpis desktop chat in six themes: Elpis dark and light, Midnight dark, Paper light, Plum dark and Midnight light](docs/assets/themes.gif)

### Workflows

In Workflows → Board, choose a project and enter “Draw a plan for the open Ledger tasks.” Elpis draws a card for each open item and connects prerequisites. Drawing a plan starts no workers. Check the planned folders and the completion rules on each card. A report-only task writes findings without changing the project files.

[Watch the 19-second Board recording](https://elpis.masihmoafi.com/#demo)

![The Board shows two parallel checks and a final review](docs/assets/plan-shown.png)

Open Map, search the team for a task and select its card to read that worker’s conversation. Return through Workflows. Mother keeps her reviews with the run. A rejected change can go back to its writer and checker before you review and apply the result.

[Find a worker’s chat in the Map](https://elpis.masihmoafi.com/#team-map)

### Love Spot

Open Drawing in the side panel to sketch beside a chat, or use Love Spot for the full board. Switching views keeps the drawing and the draft.

Settings → Voice selects the voice for Read Aloud and Matilda. With a supported ChatGPT voice, Matilda can start speaking before the reply finishes. The reader can reuse the connection for up to a minute between replies in the same chat. Switching chats leaves the active passage playing.

![Love Spot: Matilda answers on the drawing board](docs/assets/lovespot.gif)

## Why Elpis

Long sessions fill up with transcripts, file reads, searches, command output, and dead ends.
The useful state gets buried in the story of how the agent reached it, while every request pays
for more context.

![Agents using excessive tool calls and tokens to gather redundant context](docs/assets/showcase-of-how-much-tool-calls.png)

Elpis separates the active working set from durable evidence. The next request receives a small,
inspectable context; the exact record stays on disk and can be retrieved when it is needed.

Three paired configured historical runs with automatic pruning enabled under the superseded
high-frequency setup used one byte-identical prompt, the same model, and the same source commit
on both arms. In those runs, peak context per request fell **47–65%**; median context stabilized
at **26.6–27.1%**. Codex peaked above 90% of the window in each run, while Elpis stayed safely
bounded in the green zone.

Elpis never modifies a model's own output or a request already in flight. Pruning rewrites only
harness-supplied tool output, using a separate model instance sequenced against the main agent.

## Core Features

### Context engineering

Elpis makes admitted instructions, chosen files and saved memory inspectable.
Saving information and choosing to include it in the next request are separate
controls. Durable evidence remains available outside the working context.

![Elpis Context Architecture](docs/assets/elpis-context-control.svg)

Historical architecture illustration. Current defaults and controls are described below.

| Control | What it does | When |
| --- | --- | --- |
| Optional RTK filtering | An external shell-output filter; not installed automatically. | Before eligible output reaches the model |
| Deterministic safety cap | Bounds exceptionally large tool results, inherited from Codex. | Before the agent sees them |
| Experimental Smart Prune | Can shorten eligible fresh tool output; a failed attempt passes the original through. | Once, before its first main-model admission |

Smart Prune is off by default. Already-sent history stays stable. Native `/compact`
summarizes conversation history independently; it does not run Ace first.
The legacy `/force-prune` command is not ported to the current foundation.

![Ace Pruning and Context Lifecycle](docs/assets/diagram_ace_lifecycle.svg)

This diagram describes the retired automatic threshold-triggered configuration,
not current Smart Prune behavior.

#### Historical pruning example

The following artifact comes from the retired configuration.


![Task 1 Context Flow and Pruning Lifecycle](docs/assets/sankey_context_flow.svg)

From a configured historical run with automatic pruning enabled under the superseded
high-frequency setup (42 passes shown here; not current default behavior). One real pass from
disk. A search command whose raw output ran to 18,930 characters — close to 5,000 tokens
carried across requests:

**Before** — what the model was carrying:

```text
Script completed · Wall time 0.1 seconds · Output:

tui/src/external_agent_config_migration.rs:800:   item_type: …ItemType::AgentsMd,
tui/src/external_agent_config_migration_flow.rs:75: …ItemType::AgentsMd
tui/src/theme_picker.rs:283:  fn theme_picker_subtitle(home: …) -> String
tui/src/theme_picker.rs:392:     subtitle: Some(theme_picker_subtitle(
tui/src/theme_picker.rs:605:     let subtitle = theme_picker_subtitle(…, Some(200));
tui/src/theme_picker.rs:617:     let subtitle = theme_picker_subtitle(…, Some(140));
tui/src/app_event.rs:152:        OpenAgentPicker,
… roughly two hundred more lines of the same shape …
```

**After** — what the model carries on the next request:

```text
[Ace pruned 231 lines of ripgrep output (18,930 chars → 248 chars).
Findings:
- Found ItemType::AgentsMd in external_agent_config_migration.rs:800
- Found theme_picker_subtitle definitions in theme_picker.rs:283,392,605,617
- Full raw output preserved in rollout evidence: rollout://sess-01j8/tool-14.log]
```

### Context Ledger and observability

The **Context Ledger** (`Tab`; during an active turn, `Alt+C` always toggles it) lists admitted goals, rules,
memory, and other portable sources with their byte sizes and capped character-derived estimates. Toggling a row
writes `admission.toml`, which controls what the next turn receives.

[Try the example](https://elpis.masihmoafi.com/#context). Choose **Show instruction files**, then turn off **Project AGENTS.md**.
Check which files stay included and how the estimated token count changes. The example sends no prompt.

In a live conversation, [excluding a source](https://github.com/MasihMoafi/Elpis/blob/v0.5.5/docs/context.md#1-admission-requirements)
can change an earlier instruction section in the next request. That can reduce cache reuse.
Excluding a file leaves its access permissions alone. It cannot retract anything already sent.

[See the six-turn test](https://github.com/MasihMoafi/Elpis/blob/v0.5.5/scripts/continuity-admission-runtime.test.cts#L384-L466). It puts a different marker in each source and captures requests at a local mock provider. After the project instructions are excluded, their marker disappears from the next request. The earlier user and developer messages are still there.

Development rules are ordinary Markdown Ledger rows, not skills: newly discovered rules start included and an
explicit exclusion persists. A nonempty configured development-rule root list replaces the managed fallback; an
empty list uses it. Elpis leaves ordinary and bundled skills off by product default, while deliberate user
configuration can enable a selected skill. Enabled
skills expose compact metadata and keep their bodies lazy; `/skills` shows available candidates and their origins,
but mentions and the model-visible list contain enabled skills only. The Ledger has no skills-catalog token row;
its per-source estimates are not tokenizer measurements.

[<img src="docs/assets/elpis-context-ledger-20261013.png" alt="Elpis Context Ledger showing admitted memory and instructions, context categories, Smart Prune and subagent controls" width="480" height="600">](docs/assets/elpis-context-ledger-20261013.png)

Context Ledger in the terminal app · 3 November 2026 · after one turn. Subagent
delegation is on; Smart Prune is experimental and off by default. Category shares and source sizes are estimates; the measured request
total is separate. Open the original image to inspect it at full size.

In v0.2.0, Ledger and `/context` share category colors and a full-window scale.
They distinguish active context usage from locally estimated request categories:
user and agent messages, reasoning, tool calls/results, instructions, developer
messages, and tool definitions. Category estimates are not provider-billed counts.
Available backtrack checkpoints and local evidence links remain inspectable.


Earlier category-view capture; this image is retained to explain `/context`, not the September 9 appearance.

### Live session dashboard

`/dashboard` opens the local session dashboard. Its seven views cover models,
agents, activity, context, token usage, experimental Smart Prune and API keys.
Agent hierarchy and model choices remain visible alongside the working session.

Recorded usage may be incomplete; unavailable subscription prices are shown explicitly.

### Sessions and continuity

Two chats in the same repository can have different goals. Elpis keeps each chat’s generated goal and checkpoint in [its own folder](https://github.com/MasihMoafi/Elpis/blob/v0.5.5/docs/sessions.md#3-portable-checkpoint-layout).

#### Resume and handoff

To continue the same conversation, resume the original thread. To hand work to a fresh thread, use `/add` to include the checkpoint you want it to read. The checkpoint can carry decisions, changed files, evidence and the next step. The new thread does not automatically inherit the old transcript.

#### Multi-agent work

The [Map](https://elpis.masihmoafi.com/#team-map) shows who is working on each task. The work graph determines which tasks can start. For example, two reviews can run together, while a final report waits for both.

### Memory

Saving a fact and sending it to a model are separate choices.

#### Control over recall

When a workspace opts in to saving, the agent answering the main chat can use `save_memory`. Subagents do not get that tool. In the Context Ledger, turn on `MEMORY.md` to include up to 8,000 trimmed characters in the next request. Turn it off to keep the file on disk without including it.

See [memory and checkpoints](https://github.com/MasihMoafi/Elpis/blob/v0.5.5/docs/context.md#3-memory-and-checkpoints) for the workspace setting and the limits on each file.

### Deterministic work graphs

[Work graphs are on by default in 0.5.5](https://github.com/MasihMoafi/Elpis/blob/v0.5.5/codex-rs/features/src/lib.rs#L1954-L1960). Set `enable_fanout = false` under `[features]` to turn them off. Drawing a plan on the Board starts no workers.

![Elpis deterministic work graph](docs/assets/elpis-work-graph.svg)

Before dispatch, Elpis rejects dependency cycles and checks the folders each task can change. Every task that writes files needs a verifier in the same environment. A failed or blocked prerequisite stops the tasks that depend on it.

**In a shared workspace**, writers take turns even if they edit different folders. The graph runner leaves branch management to you.

**With [worktree isolation](https://github.com/MasihMoafi/Elpis/blob/v0.5.5/docs/WORK_GRAPHS.md#worktree-isolation)**, writers can run in parallel. Each gets a separate Git worktree and branch. After verification, Elpis can commit those changes and merge the results into your checked-out branch. The runner uses `--no-verify` for commits and disables commit signing. It does not push to a remote.

Elpis tries the merge in a scratch worktree first. If the merge conflicts or would overwrite an uncommitted change, [Elpis leaves your branch unchanged](https://github.com/MasihMoafi/Elpis/blob/v0.5.5/codex-rs/core/src/tools/handlers/work_graph_worktrees.rs#L390-L429). The run report lists any worktrees kept for review.

### Bring your own provider

Elpis keeps context, continuity, permissions and evidence around the selected model or runtime. Provider selection and authentication are separate decisions.

#### Choose a route

Use `/model` or the supported `--provider` launch option. The local gateway supports Anthropic, Gemini and OpenRouter routes alongside OpenAI. Configure credentials for the selected route; a key alone does not select it. Available models depend on that route and account.

The session dashboard exposes current model selections and recorded usage. It shows unavailable subscription prices explicitly rather than estimating a provider's internal cost.

A Claude Code subscription uses the official Claude runtime through a separate adapter path. It is distinct from direct Anthropic API access, which needs its own API credentials. Capabilities and authentication follow the selected path.

See the [current README](https://github.com/MasihMoafi/Elpis) and [provider contract](https://github.com/MasihMoafi/Elpis/blob/main/docs/providers.md) for installation and version-specific configuration.

### Integrations and tools

- [rag-mcp](https://github.com/MasihMoafi/rag-mcp) searches a local index of your documents.
- [WhisperType](https://github.com/MasihMoafi/WhisperType#recordings-and-privacy) sends your recording to Codex or OpenRouter for transcription and keeps an audio copy on your computer.

### Privacy and ownership

Telemetry is off by default and no analytics are uploaded unless you explicitly configure an
exporter. Bring your own provider keys. Durable Elpis state is local files and SQLite that you
can inspect, edit, export, or delete.

## Evaluation status

Current automated checks cover specific runtime, installer and continuity paths;
they do not establish general coding-quality gains. The inherited whole Codex suite
is not claimed green. Historical research below describes earlier configurations.


**Evidence reviewed September 9, 2026.** RQ1, RQ2, and RQ5 below describe historical
evaluations. RQ4 includes the newer frozen-build cost study: 61 accepted pairs in
17 batches. Neither study benchmarks the latest UI binary. See the
[content and evidence audit](docs/evals/public-content-audit-20260909.md).

The historical evaluation reports three paired, byte-identical configured workloads
on `gpt-5.6-luna` (258,400 token context window), using a superseded high-frequency
pruning setup. These runs share a workload and do not establish general task quality.

### RQ1: Context Reduction & Operating Hygiene

Across those configured historical runs, Elpis maintained working sets within safe operational thresholds.

#### Peak Context Utilization

In those configured historical runs, Codex expanded into the critical danger zone (>90% window) in every run, forcing 3 emergency compactions. Elpis maintained peak window utilization at **32.5–49.5%**, achieving a **47–65% reduction in peak context footprint**:

![Peak Context Window Utilization (Elpis vs. Codex)](docs/assets/elpis_empirical_evaluation_bars.svg)

#### Input Token Distribution & Interquartile Stability

In those configured historical runs, Codex suffered wide distribution variance as transcripts accumulated, while Elpis tightly stabilized median token input at **68.8k–69.6k tokens (26.6%–27.0% of the window)**:

![Input Tokens per Model Call (Interquartile Range & Median across 3 Runs)](docs/assets/elpis-token-distribution-boxplots.svg)

#### Trajectory Dynamics across Context Health Bands

When normalized across the recorded request lifecycle (0% to 100% completion), the historical Codex trace grows toward emergency rollover. The Elpis trace shown here uses automatic pruning under the superseded high-frequency setup; it is not current default behavior:

![Normalized Task-Progress View (0%–100% Sequence Overlay)](docs/assets/elpis-normalized-overlay-highcontrast.svg)

#### Operating Zone Breakdown

Across those configured historical requests, Elpis spent over 95% of its operating lifespan inside the safe and healthy bands, with zero requests entering the critical danger zone:

![Context operating zones by run](docs/assets/elpis-operating-zones.svg)

### RQ2 & RQ3: Target Retention & Task Quality

- **RQ2 (Information Retention)**: In benchmark audits testing recall of key file paths, schemas, and error signatures after pruning, **100% of tested targets (6/6)** were retained intact in active context.
- **RQ3 (Task Performance)**: **Not established.** The executed runs are incomplete and unreplicated, so they do not support a comparative correctness claim in either direction. No per-arm score is reported, and there is no evidence that pruning improves task completion or output quality.

### RQ4: Pruning Overhead & Token Economics

The [September 9 cost study](docs/evals/rq3/COST_EFFICIENCY_RESULTS.md) measures
fresh-output admission on frozen binary `d58e8c9b8861`, using synthetic fixtures.
Costs include **main-agent and optimizer usage**, priced at recorded September 8
rates; they are estimates, not invoices. Cache-hit fractions were observed, not controlled.

| Requests per session | Optimizer effort | Accepted pairs | Estimated cost change vs. off |
| --- | --- | --- | --- |
| 3 | Max | 8 | +162.5% |
| 3 | Medium | 5 | +41.4% |
| 3 | Low | 8 | +54.5% |
| 3 | None | 8 | +24.8% |
| 11 | Low | 8 | −3.0% |
| 35 | Low | 8 across two batches | −9.8% |
| 35 | None | 8 | −20.9% |

![Current study: cost and token changes by optimizer effort on short sessions](docs/assets/elpis-current-effort-20260909.svg)

![Current study: cost and token changes by request horizon](docs/assets/elpis-current-horizon-20260909.svg)

Longer runs can amortize optimizer cost; short runs cost more in these fixtures.
The two Low/35 batches are a descriptive aggregation, not a pooled significance claim.
A separate None-effort multi-file probe failed exact citation fidelity. Timeouts,
stalls, format misses, and exclusions remain in the full report. These results do
**not** establish real-repository task quality or universal savings.
The [chart data and provenance](docs/assets/current-evidence-20260909.json) are
regenerated from the recorded metrics by `python3 scripts/refresh-public-evidence.py`.

**Historical overhead, retained for comparison:**

An older configuration ran the optimizer frequently. Each optimization added a model call. Rewriting earlier messages can also reduce cache reuse. In those runs, the optimizer spent 730,810 tokens to reclaim 605,377 context tokens (0.83 reclaimed per token spent). These figures describe that configuration.

![What Pruning Spent to Hold That Window (41-Pass Breakdown)](docs/assets/elpis-what-pruning-spent.svg)

### RQ5: Forensic Auditability

The historical configuration recorded pruning events on disk under `~/.elpis/logs/pruning/`. In full forensic reconstruction evaluations, **7 of 9 properties** were completely recoverable from disk, 2 partial, and 0 absent.

| Research Question | Empirical Finding |
| --- | --- |
| **RQ1 — Context Efficiency** | Historical superseded high-frequency setup: peak reduction of 47–65%; median context stabilized at 26.6–27.0% of the 258k window. |
| **RQ2 — Information Retention** | 6/6 tested post-prune targets preserved intact (100% retention). |
| **RQ3 — Task Performance** | Not established. The available runs do not support a comparative correctness claim. |
| **RQ4 — Pruning Economics** | Frozen synthetic study: short sessions cost more; longer sessions can cost less. Quality and general savings remain unproven. |
| **RQ5 — Forensic Auditability** | Historical audit: 7/9 properties fully recoverable, 2 partial, 0 absent properties. |

### Current UI verification

The other implementation agent's September 9 report records **127 focused passing tests** covering motion,
startup, streaming, the ledger, and status; native frame exports and an installed
PTY smoke check also passed according to that report. This content audit did not
independently rerun those UI checks. This is scoped regression evidence, **not a clean full-suite
claim**: pre-existing suite failures remain. The cost/pruning calculators passed 18
tests, and all 17 cost batches reproduced from the archived records without a discrepancy.
See the [audit](docs/evals/public-content-audit-20260909.md) for the separate build identities,
test scope, chart provenance, and public-content checks.

## Documentation

- [Context and pruning](docs/context.md) — admission, lifetimes, pressure pruning, and audit records
- [Sessions and continuity](docs/sessions.md) — exact resume, lean continuation, `GOAL.md`, and `ES.md`
- [Deterministic work graphs](docs/WORK_GRAPHS.md) — plan validation, write scopes, concurrency, and evidence gates
- [Providers](docs/providers.md) — provider adapters, BYOK, and protocol limitations
- [Evals & benchmarks](docs/evals/) — source data, procedures, scorers, and results
- [Technical guide](docs/GUIDE.md) — product thesis, requirements, and architecture
- [Research paper](https://github.com/MasihMoafi/Elpis/blob/v0.2.0/paper/paper.md) — technical preprint draft, not a completed comparative-results paper

## License

Apache-2.0.

The execution foundation — terminal UI, patches, permissions, sandboxing, and sessions — derives
from OpenAI's Apache-2.0 Codex CLI. Elpis extends that foundation with context admission and
pruning, continuity checkpoints, auditable evidence, and provider control. Codex-derived source
retains its upstream notices under `codex-rs/`.
