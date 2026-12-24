<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="website/assets/technical/elpis-wordmark-burning-dark.svg">
    <img src="website/assets/technical/elpis-wordmark-burning-light.svg" alt="Elpis" width="300">
  </picture>
</h1>

<p align="center"><b>Plan a coding task, see who owns each step and review the result before it lands.</b></p>
<p align="center"><i>You put an agent into an Elpis, and it becomes Elpis. Be Elpis, my friend.</i></p>

<p align="center">Elpis is an open-source AI coding agent harness for Linux built on OpenAI Codex. Run a team in the Electron desktop app or the Rust terminal. Choose which files go into a prompt, give each agent a folder to work in and review the changes together.</p>

<p align="center">Alpha · v0.5.5 · Linux x86_64 · in daily use by its author</p>

<p align="center"><a href="https://github.com/MasihMoafi/Elpis/releases">Releases</a> · <a href="https://elpis.masihmoafi.com">Website</a> · <a href="docs/GUIDE.md">Technical guide</a> · <a href="CONTRIBUTING.md">Contributing</a> · <a href="LICENSE">License</a></p>

## Demo

[![Elpis Map showing the voice, workflow and context teams in a sample release review](website/assets/technical/team-map-poster.png)](https://elpis.masihmoafi.com/#team-map)

[Try the Context Ledger in your browser](https://elpis.masihmoafi.com/#context). Click **Project AGENTS.md**. The instructions for the next request drop from about 5,400 tokens to 3,500. The current conversation stays the same. Click again to put the file back.

**Desktop recordings with sample data** · [Draw and edit a plan · 19 seconds](https://elpis.masihmoafi.com/#demo) · [Find a worker’s chat · 26 seconds](https://elpis.masihmoafi.com/#team-map)

### New in 0.5.5

- Draw the open Ledger tasks on the Board. Edit a step, inspect its dependencies and choose when to start. Follow the review back to the original conversation.
- Pick up a chat after a disconnect with the unsent draft intact. Context edits survive a lost save confirmation.
- Keep listening when you switch chats. Matilda can reuse the ChatGPT voice connection between replies in the same conversation.

[Full release notes](https://github.com/MasihMoafi/Elpis/releases/tag/v0.5.5)

<details>
<summary>Terminal demo</summary>

<p align="center"><img src="website/assets/technical/elpis-demo.gif" alt="The terminal shortens a long search result before sending it to the model."></p>

</details>

## Quick start

This command installs both apps, the desktop app and the terminal app, on Linux x86_64:

```bash
curl -fsSL https://raw.githubusercontent.com/MasihMoafi/Elpis/main/scripts/install.sh | bash
```

Then run `elpis-app` for the desktop app or `elpis` for the terminal app. Sign in with ChatGPT or Claude, or set up a provider. Claude models run through your own [Claude Code](https://code.claude.com) install. Open Context to see which instructions and files will go into the first message.

<details>
<summary>Other ways to install</summary>

Choose a package from the [v0.5.5 release](https://github.com/MasihMoafi/Elpis/releases/tag/v0.5.5). Each package has a matching SHA-256 checksum.

- **Ubuntu 24.04 or Debian 13 and later** — `sudo apt install ./elpis_0.5.5_amd64.deb ./elpis-desktop_0.5.5_amd64.deb`
- **Fedora, Arch and Omarchy** — Run `chmod +x Elpis-0.5.5-x86_64.AppImage`, then `./Elpis-0.5.5-x86_64.AppImage`. Add `elpis` to open the terminal app.
- **Arch, Omarchy (native package):** `git clone https://github.com/MasihMoafi/Elpis && cd Elpis/packaging/aur/elpis-bin && makepkg -si`
- **Terminal app only:** `curl -fsSL https://raw.githubusercontent.com/MasihMoafi/Elpis/v0.5.5/scripts/install-elpis.sh | bash`
- **Terminal app with npm:** `npm install -g elpis-cli`, then `elpis`. The first run downloads the v0.5.5 release and checks its SHA-256.

Both apps share one engine and one state folder, `~/.elpis-next`.
</details>

## The problem

Without Elpis, a coding agent loads every instruction file it finds and keeps the whole conversation until the window fills. You cannot see what it was told, and you cannot take it back. Several agents on one task make it worse: they write over each other's files, nobody checks the work, and you merge the result by hand.

Elpis treats both as one problem: the context an agent works in. With Elpis, two rules apply:

- **You choose what each agent sees.** The Context Ledger lists every instruction file, chosen file and memory with its token cost, and you include or exclude each one.
- **Each agent owns what it writes.** In a workflow every agent has its own folder, a second agent checks its work, and the Mother agent reviews the combined result before anything reaches your project.

### Where the context went

In one recorded coding task, tool results accounted for about 658,000 raw candidate tokens (96.3%). Most of the material the pruner could discard came from those results: a single search returned 18,930 characters, even though only a few matches mattered for the next step. The percentage describes **incoming material in that run**, not the share of every conversation that is safe to remove.

![Historical run: tool output dominates incoming context; the chart follows it through 42 pruning passes and shows what was retained](website/assets/technical/sankey_context_flow.svg)

![Original screenshot: repeated tool calls gathering redundant context during a coding task](website/assets/technical/showcase-of-how-much-tool-calls.png)

The chart records an older automatic pruning configuration. Current Smart Prune acts on fresh tool results before they enter history. [See the original search result beside its shortened version.](website/technical.md#historical-pruning-example)

## How it works

Elpis keeps Codex's Rust engine, its tools and its sandbox, and adds its controls around the chosen model:

- **Context Ledger.** It shows every instruction file, file and memory an agent receives, with its token cost. You include or exclude each one.
  <img src="website/assets/technical/context-ledger.webp" alt="The Context Ledger in the Elpis terminal app: each instruction file with its token cost and an INCLUDED mark" width="420">
- **Workflows.** Describe the job to Mother or ask her to draw the open tasks from your project Ledger. Edit the Board, check which steps can run together and open a worker’s conversation from the Map. A failed review can go back to that writer and checker without repeating the finished work.

  [![Four Ledger tasks on the Board. The two middle checks can run in parallel before the final review.](website/assets/technical/plan-shown.png)](https://elpis.masihmoafi.com/#demo)

- **Observability & Codebase Health.** Every request, tool call, token and cache hit sits on one Trajectory timeline (desktop Observability page and terminal `/dashboard`), alongside a **Codebase** dashboard for any Git project: size, churn, duplicates, worktrees, Clean Code metrics (DRY blocks, function length/args, commented-out code, naming), bounded linter checks (`ruff`, `biome`, `oxlint`, `eslint`), and agent-readiness history.
- **Read Aloud, Automations & Skills.** Hear replies with local Kokoro or supported API voices, schedule recurring prompts/workflows, and manage reusable `SKILL.md` skills and MCP servers directly in the desktop app.
- **One app for every model.** GPT, Claude, Gemini and OpenRouter, through your ChatGPT or Claude subscription or an API key. You can switch models without losing the thread, and import chats from Claude Code, Codex and fx (saved text only).
- **Two apps, one engine.** A desktop app with light and dark themes and a terminal app share sessions and state. In the terminal, the Agent command center shows each helper under its parent chat.

  ![The Agent command center in the Elpis terminal app, with example tasks: GPT and Claude helpers under their parent chat, each model in its own colour](website/assets/technical/tui-agent-command-center.webp)

- **Love Spot.** Draw beside a chat, paste a screenshot and mark the part you want Matilda to inspect.

  ![Love Spot: Matilda answers on the drawing board](website/assets/technical/lovespot.gif)

![One Elpis desktop chat in six themes: Elpis dark and light, Midnight dark, Paper light, Plum dark and Midnight light](website/assets/technical/themes.gif)

The desktop app is Electron with a Node bridge, which drives each agent over the Agent Client Protocol. No model weights are bundled. State lives in `~/.elpis-next`, or in the folder that `ELPIS_HOME` names.

**How a workflow orders its steps.** Elpis sorts the board with Kahn's algorithm. An agent starts when everything it waits for has passed, and the check of that work has passed too. Agents in one wave run side by side. Elpis refuses a loop before any agent starts, unless you choose the Recursive pattern and a round limit. The Voting team runs in four waves:

```mermaid
%% id: voting-waves
%% alt: The Voting team in four waves: the Mother agent starts three answering agents, each answer has its own check, a tally agent joins the checked answers, a check reviews the tally, and the Mother agent reviews and merges.
flowchart LR
  M([Mother agent]) --> A1[Answer 1] & A2[Answer 2] & A3[Answer 3]
  A1 --> C1{{Check 1}}
  A2 --> C2{{Check 2}}
  A3 --> C3{{Check 3}}
  C1 & C2 & C3 --> T[Tally]
  T --> CT{{Check tally}}
  CT --> R([Mother agent reviews and merges])
```

<img src="website/assets/technical/workflows-voting-dark.png" alt="A finished Voting workflow in the Elpis desktop app: the Mother agent starts three answering agents, each checked, and a tally agent joins their answers">

Details: [technical guide](docs/GUIDE.md#runtime-architecture), [context](docs/context.md), [sessions](docs/sessions.md).

## Current state

The state of each item, with its check and evidence: [production.md](docs/specs/production.md).

- **Verified:** the Voting workflow on two models, and the release checks of each terminal release (both under [Evidence](#evidence)).
- **Under acceptance:** Smart Prune and reasoning expiry are experimental. The codebase dashboard (size, churn, duplicates and agent readiness for any Git project open in Elpis) is built and installed but not yet in a release; its items are in [codebase-dashboard.md](docs/specs/codebase-dashboard.md).
- **Planned:** see [Next](#next).
- **Unsupported:** macOS and Windows builds. Not claimed: the whole inherited Codex test suite.

## What sets it apart

**Who may write what: ownership, as in Rust.** Rust lets many readers or one writer hold a value, never both, and checks this before the program runs. Elpis applies the same rule to agents:

| Rust | Elpis workflow |
| --- | --- |
| A value has one owner | Each agent owns `agents/<its name>` and the folders you give it. In a Git project it works in its own worktree, and a step that changed files outside its folders fails. |
| Shared borrows read, never write | A check follows every writer. It reads the writer's work and writes only `agents/<name>/check`. |
| No two mutable borrows at once | Two agents linked to work alongside may not share a folder. |
| The owner decides what lives | The Mother agent reviews the combined commit. It must pass it with evidence before Elpis fast-forwards your project. |

The tradeoff: outside a Git project the folders are instructions, not enforced.

**What Elpis builds on, and what it adds.** Elpis is a fork of [OpenAI's Codex](https://github.com/openai/codex) (Apache-2.0). Its engine, about 2.3 million lines in `codex-rs/`, carries Elpis's changes but stays close to upstream. Outside the engine the repository holds about 360,000 lines, 13% of its code: the desktop app with its bridge, the workflows, the tools, the website and the scripts. The Context Ledger and the other terminal additions live inside `codex-rs/`. Elpis keeps the attribution and notices of upstream Codex ([LICENSE](LICENSE)). The Observability page is a port of the Trajectory view from [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (MIT); thank you to its authors.

### Elpis vs. Codex

Upstream Codex gives Elpis its Rust turn loop, tool execution, patch handling, sessions, and OS sandbox. Elpis keeps that execution foundation and adds the controls below.

| Capability | Upstream Codex | Elpis |
| --- | --- | --- |
| Context admission | Loads instruction context automatically, without a per-item admission view in the terminal. | **Context Ledger** (`admission.toml`) shows instruction files, memories, and chosen files with token estimates, so you can include or exclude each item. |
| Large tool outputs | Keeps raw outputs in history until truncation or compaction rewrites the conversation. | **Smart Prune** (experimental) shortens eligible fresh tool outputs before first admission, leaves earlier turns unchanged so prompt caches stay valid, writes an fsynced audit first, and returns the exact original output on any error. |
| Multi-agent work | Has helper agents, but no deterministic folder-scoped dependency graph. | **Work graphs** validate the dependency graph, run dependency-ready agents in waves, isolate writers in worktrees and folder scopes, and keep checker evidence explicit. |
| Models and providers | Centers on OpenAI-compatible local use. | GPT, Claude, Gemini, and OpenRouter share one thread state through Elpis's provider adapters. |
| Interface and evidence | A terminal-first local interface. | One Rust engine backs the terminal app and the Linux desktop app, with a per-request Observability timeline of tokens, tool calls, and cache hits. |

**How Smart Prune works inside the loop.** `codex-rs/core/src/session/turn.rs` gathers finished tool outputs in `drain_in_flight`; admitted items are then written into history. Elpis inserts `optimize_pending_outputs` from `codex-rs/core/src/session/smart_prune.rs` between those steps:

1. A finished tool output waits in a pending list. Nothing enters history yet.
2. Deterministic filters skip outputs under 1,024 estimated tokens, non-text items, runtime failures, and hook feedback. Error and policy text stays exact.
3. Eligible outputs go to a separate optimizer call (`gpt-5.6-luna` by default), which must return a strict JSON decision (`compact` or `unchanged`) for every call ID.
4. A missing, duplicate, or malformed call ID rejects the batch, returns the raw outputs, and turns Smart Prune off for the rest of that turn. A valid summary is accepted only if it saves at least 256 tokens and at least 20 percent.
5. Before admission, `codex-rs/core/src/session/smart_prune_audit.rs` writes the exact original and compact text to a private pending directory, fsyncs the record, and publishes it with an atomic rename under `logs/smart-prune/admissions`.
6. Only then is the shorter output appended after the existing history. Earlier turns never change, so the provider prompt cache remains valid.

## Evidence

- **Workflows:** a Voting team (three answering agents and one tally agent, each with its own check) finished on GPT-6 Luna and on Claude Haiku 5.5 in 74 to 100 seconds. The test is [`tests/canvas-live.runtime.mts`](apps/elpis-desktop/tests/canvas-live.runtime.mts).
- **Releases:** [Release CI](https://github.com/MasihMoafi/Elpis/actions/workflows/embedded-elpis-linux.yml) gates each terminal release on Elpis's Rust checks, runtime evals with failing controls and clean offline installs. These checks do not prove that Elpis writes better code.

## Next

- **Matilda as the one agent you talk to.** She routes work to the right agents, sets up workflows, keeps schedules and reminds you, on the model of DeepSeek Harness's super agent.

[CONTRIBUTING.md](CONTRIBUTING.md) explains how to build, test and report a bug.

<!-- more-projects:start -->
## More projects

- [Rustidian](https://github.com/MasihMoafi/rustidian): a native Markdown editor for Obsidian vaults on Linux, with a [macOS preview](https://masihmoafi.com/projects/rustidian)
- [rag-mcp](https://github.com/MasihMoafi/rag-mcp): local hybrid search over your documents, as a CLI and MCP server
- [Skills](https://github.com/MasihMoafi/skills): SKILL.md workflows for coding agents
- [WhisperType](https://github.com/MasihMoafi/WhisperType): local voice input for developers
- [Read Aloud](https://github.com/MasihMoafi/read-aloud): select text, press Super+R, hear it in a local voice
- Love Spot: a shared drawing board where characters talk, draw and compete with you
- [SVG Studio](https://svg.masihmoafi.com): high-quality image vectorization
- [Pin](https://github.com/MasihMoafi/pin): an always-on-top priority note, saved as plain Markdown
- [Clocki](https://github.com/MasihMoafi/clocki): a floating desktop timer for tracking focus hours

All of them: [masihmoafi.com](https://masihmoafi.com/projects)
<!-- more-projects:end -->
