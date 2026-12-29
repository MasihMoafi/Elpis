<div align="center">

<img src="apps/elpis-desktop/desktop/elpis-icon.png" width="76" height="76" alt="Elpis">

# Elpis

**Run coding agents in parallel. Read their messages in [Map](#map).**

[**Download for Linux**](https://github.com/MasihMoafi/Elpis/releases/tag/v0.5.5) · [**Quick start**](#quick-start)

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/core-features/map-reply.png">
  <img src="docs/assets/core-features/team-map.gif" width="800" alt="Ada asks Lin if both examples passed. Click their connection in Map to read Lin’s reply. The second example needs sample.csv.">
</picture>

**Ada** · Did both examples pass?<br>
**Lin** · The first passed. The second needs `sample.csv`.

[Project overview](https://elpis.masihmoafi.com) · [Context Ledger](https://elpis.masihmoafi.com/#context) · [Core features](#core-features) · [Compare with Codex](#elpis-vs-codex)

</div>

Elpis is an open-source fork of [OpenAI Codex](https://github.com/openai/codex). Its desktop and terminal share one Rust engine and a local chat history. Choose what goes into the next request, give each writer its own worktree and retry just the step that failed.

## Demo

**In the terminal**, follow a search from the first tool call to the final answer. Watch how much context remains after Elpis shortens a long result.

![Elpis runs a search and finishes the answer with 87% of the context window free](website/assets/technical/elpis-demo.gif)

**On the desktop**, the coordinator, Mother, turns a request into a team. Edit the plan, switch between the flat and isometric views, then watch each agent’s work go through review.

![Mother builds and runs an eight-agent code review in four waves](website/assets/technical/workflows-team.gif)

## Quick start

On Linux x86_64, [review the installer](scripts/install.sh), then install both apps and local document search.

```bash
curl -fsSL https://raw.githubusercontent.com/MasihMoafi/Elpis/main/scripts/install.sh | bash
```

Open `elpis-app` on the desktop or `elpis` in a terminal. Sign in with ChatGPT, connect your [Claude Code](https://code.claude.com) installation or configure a provider. Both apps use `~/.elpis-next` by default. Set `ELPIS_HOME` to choose another folder.

**Try it before signing in.** Open the [interactive Context Ledger](https://elpis.masihmoafi.com/#context) and turn off **Project AGENTS.md**. The estimate for the next request drops from about 5,400 tokens to 3,500. Turn it back on to restore the file.

<details>
<summary>Other ways to install</summary>

Choose a package from the [v0.5.5 release](https://github.com/MasihMoafi/Elpis/releases/tag/v0.5.5). Each package has a matching SHA-256 checksum.

- **Ubuntu 24.04 or Debian 13 and later** — `sudo apt install ./elpis_0.5.5_amd64.deb ./elpis-desktop_0.5.5_amd64.deb`
- **Fedora, Arch and Omarchy** — Run `chmod +x Elpis-0.5.5-x86_64.AppImage`, then `./Elpis-0.5.5-x86_64.AppImage`. Add `elpis` to open the terminal app.
- **Arch or Omarchy with a native package** — `git clone https://github.com/MasihMoafi/Elpis && cd Elpis/packaging/aur/elpis-bin && makepkg -si`
- **Terminal only** — `curl -fsSL https://raw.githubusercontent.com/MasihMoafi/Elpis/v0.5.5/scripts/install-elpis.sh | ELPIS_RELEASE_VERSION=v0.5.5 bash`
- **Terminal with npm** — `npm install -g elpis-cli`, then `elpis`. The first run downloads and verifies the binary.

</details>

## The problem

A release guide passes its link check. Does that mean someone ran the examples? When several agents work on one project, the last reply can hide which checks ran and which ones are still open.

Elpis gives you two controls over that work.

- **Choose what each agent sees.** Review instruction files, selected files and memories with their estimated token costs. Changing the next request leaves earlier messages and filesystem permissions intact.
- **Choose where each agent writes.** Assign folders to writers, give each writer an independent checker and review the combined change before it reaches your branch.

### Where the context went

In one recorded coding task, tool results accounted for about 658,000 raw candidate tokens (96.3%). Most of the material the pruner could discard came from those results. A single search returned 18,930 characters, even though only a few matches mattered for the next step. The percentage describes **incoming material in that run**. It does not measure how much can be removed safely.

![Historical run: tool output dominates incoming context; the chart follows it through 42 pruning passes and shows what was retained](website/assets/technical/sankey_context_flow.svg)

![Original screenshot: repeated tool calls gathering redundant context during a coding task](website/assets/technical/showcase-of-how-much-tool-calls.png)

The chart records an older automatic pruning configuration. Current Smart Prune acts on fresh tool results before they enter history. [See the original search result beside its shortened version.](website/technical.md#historical-pruning-example)

## How it works

### Core features

| What you want to know | Where to look |
| --- | --- |
| What will the model see next? | [Context Ledger](#context-ledger) |
| Which check is holding up the release? | [Project Ledger](#project-ledger) |
| Which steps can run together? | [Workflows](#workflows) |
| What did one agent tell another? | [Map](#map) |
| Which request took time or used tokens? | [Trajectory](#trajectory) |
| Which files keep changing? | [Codebase](#codebase) |

### Context Ledger

Open the Context Ledger with **Alt+C** in the terminal. Include or exclude individual items and see the estimate change before you send. [How context works](docs/context.md)

<p align="center"><img src="website/assets/technical/context-ledger.webp" width="460" alt="Instruction files, estimated token counts and inclusion choices in the terminal Context Ledger"></p>

### Project Ledger

In the sample release guide, select **Check links** and choose **Trace this path**. The line leads to **Review the guide**. Its other prerequisite, **Run examples**, is still open.

![Trace the link check to the review and inspect the outstanding example check](docs/assets/core-features/release-ledger.gif)

[Checklist and evidence](website/assets/technical/ledger-checklist.png) · [Dependency view](website/assets/technical/ledger-path.png)

### Workflows

Choose **Board → Draw from Ledger**. The two checks can run side by side. Review waits for both. Select a card to edit its assignment before anyone starts.

![Draw a plan from the Ledger and edit a task on the Board](docs/assets/core-features/board.gif)

[Watch the plan take shape · 19 seconds](website/assets/technical/plan-tour.webm) · [Inspect the finished plan](website/assets/technical/plan-shown.png)

### Map

Open **Workflows → Map**. Click the line between two agents to read the message they sent. Select **Newer message** to see the reply.

In the demo, Lin tells Ada that the second example needs `sample.csv`. Give Lin the file and retry just that step. The link check keeps its result.

To find one agent in a larger team, search by task and open its card. **Show all chats** includes independent conversations.

In this preview, thin lines show who assigned the work. Blue arrows mark chat messages. Violet arrows show what agents sent each other.

<div align="center">

<a href="website/assets/technical/map-team.png"><img src="website/assets/technical/map-team.png" width="25%" alt="The full sample Map with ten leads and twenty child agents."></a> <a href="website/assets/technical/map-tour.mp4"><picture><source media="(prefers-reduced-motion: reduce)" srcset="website/assets/technical/map-tour-poster.png"><img src="website/assets/technical/map-tour.webp" width="71%" alt="Scroll from Documentation to Release. Thin lines show team structure, blue arrows show chats and violet arrows show messages between agents."></picture></a>

[Open the full Map](website/assets/technical/map-team.png) · [Watch the tour](website/assets/technical/map-tour.mp4)

</div>

[Find an agent in 18 chats](website/assets/technical/map-guide.webm) · [Team view](website/assets/technical/team-map-poster.png)

<details>
<summary>Desktop preview · How two agents caught a private mailbox bug</summary>

Two agents exchanged 12 messages while investigating whether a third agent could join their private exchange by copying a name. **Sibling messages** shows the delivery times and each agent’s own work reports. The reports below are summaries and the times are illustrative. The message bodies stay encrypted.

![Five messages in one direction and seven in the other, beside reports of a pairing bug and its fix](docs/assets/core-features/sibling-review.png)

[See the second pair’s contrast check](docs/assets/core-features/sibling-contrast.png)

</details>

### Observability

#### Trajectory

Select **How do I fix it?** on the timeline. **Timing** shows 2.8 seconds. **Usage** separates the 10,160 input tokens for that request from the 27,800 across the chat.

![Inspect the time and token use for one request](docs/assets/core-features/trajectory.gif)

[Inspect the request in detail](website/assets/technical/trajectory-usage.png)

#### Codebase

Add a local Git repository and select a week. The chart shows additions and deletions. The folder table shows how much code is there today. In **Churn**, sort by **Size** to find small files with frequent edits.

![Compare weekly changes and sort files by size](docs/assets/core-features/observability.gif)

Open **Worktrees** to inspect other checkouts or **Duplicates** to find repeated files. [Weekly changes](website/assets/technical/codebase-changes.png) · [How the indicators work](docs/specs/codebase-dashboard.md#reading-the-indicators)

The walkthroughs use a sample project. A stand-in provider supplied the replies. The token counts illustrate the display.

### How a workflow orders its steps

Choose Sequential, Parallel, Recursive or Voting, or let Elpis schedule tasks in waves using Kahn’s algorithm. Each step waits for its prerequisites and their checks. A recursive workflow needs a round limit.

<details>
<summary>See the full workflow and a Voting team in four waves</summary>

![Mother designs a team, runs it and checks the work](website/assets/technical/workflows.gif)

Three agents answer independently. Each answer goes to a checker. A fourth agent tallies the checked answers, another checker verifies the tally, and Mother reviews the result.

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

</details>

### What travels with a chat

Use GPT, Claude, Gemini or OpenRouter through a supported account or key. You can switch models in the same [conversation](docs/sessions.md). The desktop uses Electron and a Node bridge. No model weights ship with the app.

![The terminal Agent command center groups helpers under their parent chat](website/assets/technical/tui-agent-command-center.webp)

**Love Spot** keeps Matilda beside your work. Paste a screenshot onto the drawing board, mark the part you mean and read her reply on the same board.

![Matilda replies on the drawing board](website/assets/technical/lovespot.gif)

![One desktop conversation in six Elpis themes](website/assets/technical/themes.gif)

## Current state

**[Elpis 0.5.5](https://github.com/MasihMoafi/Elpis/releases/tag/v0.5.5)** is an alpha release for Linux x86_64. The desktop and terminal installers have [passed clean-machine checks](https://github.com/MasihMoafi/Elpis/actions/runs/52251153983). There are no official macOS or Windows builds.

- **Follow-ups.** Edit or rewind an individual message. Fold the composer while reading and keep your draft.
- **Voice.** Talk and type in the same chat. The live transcript lasts until you close or reload the window. Read Aloud continues when you switch chats.
- **Skills and imports.** Find skills with `/` or `$`. Import conversations from Codex and Claude Code or saved text from fx.
- **Automations.** Use **Workflows → Scheduled** for recurring prompts and workflows while Elpis is open or in the tray.
- **Experimental features.** Smart Prune and reasoning expiry are still under evaluation. [Feature status](docs/specs/production.md) · [Codebase checks](docs/specs/codebase-dashboard.md)

## What sets it apart

### How a team shares a repository

Elpis applies Rust’s ownership rules to a workflow. Each writer gets its own worktree in a Git project.

| Rust | Elpis |
| --- | --- |
| A value has one owner | Each writer owns its assigned paths. Elpis fails a step that changes files outside that scope. |
| Readers can share a value | Checkers read the work and write findings in their own check folders. |
| Two writers cannot borrow the same value at once | Writers running in parallel must have disjoint folders. |
| The owner controls the result | Mother reviews the combined change and its evidence before the project advances. |

Outside Git, folder assignments are instructions only. [Work graph rules](docs/WORK_GRAPHS.md)

### Elpis vs. Codex

| From the Codex engine | What Elpis adds |
| --- | --- |
| Conversation history and instructions | A Context Ledger with individual choices and token estimates |
| Tool execution | Optional pruning of large results with a private record of the original |
| Agent delegation | Editable dependencies, separate worktrees and independent checks |
| Model requests | Provider switching and a timeline of calls, timing and token use |
| Terminal sessions | A Linux desktop that shares local history with the terminal |

<details>
<summary>How Smart Prune handles a tool result</summary>

The [turn loop](codex-rs/core/src/session/turn.rs) calls [Smart Prune](codex-rs/core/src/session/smart_prune.rs) after tools finish and before writing results into history.

1. A finished tool output waits in a pending list. Nothing enters history yet.
2. Deterministic filters skip outputs under 1,024 estimated tokens, non-text items, runtime failures, and hook feedback. Error and policy text stays exact.
3. Eligible outputs go to a separate optimizer call (`gpt-5.6-luna` by default), which must return a strict JSON decision (`compact` or `unchanged`) for every call ID.
4. A missing, duplicate, or malformed call ID rejects the batch, returns the raw outputs, and turns Smart Prune off for the rest of that turn. A valid summary is accepted only if it saves at least 256 tokens and at least 20 percent.
5. Before admission, `codex-rs/core/src/session/smart_prune_audit.rs` writes the exact original and compact text to a private pending directory, fsyncs the record, and publishes it with an atomic rename under `logs/smart-prune/admissions`.
6. Only then is the shorter output appended after the existing history. Earlier turns keep their original text, which allows providers to reuse a cached prefix.

</details>

## Evidence

### Memory with five chats

A [controlled Linux comparison](https://github.com/MasihMoafi/Elpis/actions/runs/52054685812) measured the same desktop with two implementations of its browser and scheduling helpers. With five chats loaded, the whole app used **370 MiB less memory**.

| Desktop state | Node.js helpers | Rust helpers |
| --- | ---: | ---: |
| Five shell chats loaded | 1,146 MiB | 776 MiB |
| One shell chat loaded | 898 MiB | 755 MiB |
| Idle after the chats settled | 707 MiB | 638 MiB |

Each value is the median of three runs. Totals include the desktop, engine, bridge and helpers, with shared memory divided among processes. The twelve helpers alone went from about 416 MiB to 4.8 MiB. A reviewer caught a rounding error in an earlier measurement. The revised check adds memory before rounding and checks that every expected process is present.

### Workflow and release checks

A [Voting workflow](apps/elpis-desktop/tests/canvas-live.runtime.mts) with three answers and a checked tally completed in 74 to 100 seconds on GPT-6 Luna and Claude Haiku 5.5. [Terminal checks](https://github.com/MasihMoafi/Elpis/actions/workflows/embedded-elpis-linux.yml) and [desktop checks](https://github.com/MasihMoafi/Elpis/actions/workflows/elpis-desktop.yml) cover runtime behavior and installation. They do not measure code quality.

## Next

The aim for Matilda is to let you hand off a request once, follow the work across projects and bring decisions back to one chat.

Follow the [open issues](https://github.com/MasihMoafi/Elpis/issues) or [contribute a change](CONTRIBUTING.md). The [technical guide](docs/GUIDE.md#runtime-architecture) covers the engine, desktop and provider interfaces.

### Credits

Elpis builds on [OpenAI Codex](https://github.com/openai/codex) under [Apache 2.0](LICENSE). Its Rust engine provides the turn loop, tools, patch handling and sandbox. The Electron desktop connects through a Node bridge. The Observability timeline adapts the Trajectory view from [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) under the MIT license. See [NOTICE](NOTICE).

*You put an agent into an Elpis, and it becomes Elpis. Be Elpis, my friend.*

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
