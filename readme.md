<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="website/assets/technical/elpis-wordmark-burning-dark.svg">
    <img src="website/assets/technical/elpis-wordmark-burning-light.svg" alt="Elpis" width="300">
  </picture>
</h1>

<p align="center"><b>Choose what each coding agent sees, where it can write and who checks its work.</b></p>

<p align="center">Elpis is an open-source fork of OpenAI Codex for Linux. Its desktop and terminal apps share one Rust engine and a local conversation history. Switch models, trace a change back to the chat that produced it and retry just the work that failed review.</p>

<p align="center"><a href="#quick-start">Install</a> · <a href="https://elpis.masihmoafi.com/#context">Try the Context Ledger</a> · <a href="docs/GUIDE.md">Technical guide</a> · <a href="CONTRIBUTING.md">Contribute</a> · <a href="LICENSE">License</a></p>

<p align="center"><a href="#map-at-scale">Map</a> · <a href="#project-ledger">Ledger</a> · <a href="#codebase">Codebase</a> · <a href="#trajectory">Trajectory</a></p>

## From a task list to a reviewed change

On the desktop, ask the coordinator, **Mother**, to draw your open **Ledger** tasks. On the **Board**, edit the plan before anyone starts. In this example two checks can run side by side, and the final review waits for both.

[![Four tasks on the Board with parallel checks before the final review](website/assets/technical/plan-shown.png)](website/assets/technical/plan-tour.webm)

[Watch the plan take shape · 19 seconds](website/assets/technical/plan-tour.webm) · [Find a worker among 18 chats · 26 seconds](website/assets/technical/map-guide.webm)

Open the **Map** to jump from a worker to its conversation. If a check fails, send that step back to its writer and checker. The other completed steps keep their results.

> **Download or preview?** [v0.5.4](https://github.com/MasihMoafi/Elpis/releases/tag/v0.5.4) is the published Linux build. The recordings use sample data from the development version on `main`. See [what changed since the release](https://github.com/MasihMoafi/Elpis/compare/v0.5.4...main).

## Quick start

On Linux x86_64, [review the installer](scripts/install.sh) or run this command to install both apps from the latest published release. The installer also sets up local document search.

```bash
curl -fsSL https://raw.githubusercontent.com/MasihMoafi/Elpis/main/scripts/install.sh | bash
```

Open `elpis-app` on the desktop or `elpis` in a terminal. Sign in with ChatGPT, use your [Claude Code](https://code.claude.com) installation or configure a provider. Both apps use `~/.elpis-next` by default. Set `ELPIS_HOME` to choose another folder.

**Try it before signing in.** In the [interactive Context Ledger](https://elpis.masihmoafi.com/#context), deselect **Project AGENTS.md**. The sample estimate for the next request drops from about 5,400 tokens to 3,500. Select it again to restore the file. Earlier messages stay intact.

<details>
<summary>Other ways to install</summary>

Choose a package from the [v0.5.4 release](https://github.com/MasihMoafi/Elpis/releases/tag/v0.5.4). Each package has a matching SHA-256 checksum.

- **Ubuntu 24.04 or Debian 13 and later** — `sudo apt install ./elpis_0.5.4_amd64.deb ./elpis-desktop_0.5.4_amd64.deb`
- **Fedora, Arch and Omarchy** — Run `chmod +x Elpis-0.5.4-x86_64.AppImage`, then `./Elpis-0.5.4-x86_64.AppImage`. Add `elpis` to open the terminal app.
- **Arch or Omarchy with a native package** — `git clone https://github.com/MasihMoafi/Elpis && cd Elpis/packaging/aur/elpis-bin && makepkg -si`
- **Terminal only** — `curl -fsSL https://raw.githubusercontent.com/MasihMoafi/Elpis/v0.5.4/scripts/install-elpis.sh | bash`
- **Terminal with npm** — `npm install -g elpis-cli`, then `elpis`. The first run downloads and verifies the binary.

</details>

## Core features

A release guide is ready for review. Someone checked the links. Did anyone actually run the examples?

### Ledger

Open **Check links** and select **Trace this path**. The line leads to **Review the guide**. You can also see the other prerequisite, **Run examples**, and inspect the evidence each task needs before you sign off.

![Trace a prerequisite from the project checklist to the release review](docs/assets/core-features/release-ledger.gif)

### Workflows

Open **Workflows → Board** and choose **Draw from Ledger**. The link check and example check can run side by side. The review waits for both. Select **Check links** and edit the assignment before you run the graph.

![Draw the plan, inspect the two parallel checks and edit an assignment](docs/assets/core-features/board.gif)

### Map

The examples failed. In **Workflows → Map**, search for **examples** and open **Run examples**. The first example passed. The second stopped because it couldn’t find `sample.csv`. You can give that worker the missing file without rerunning the link check.

![Find the Run examples worker and open the failed command](docs/assets/core-features/team-map.gif)

### Observability in a review

Open **Observability → Trajectory** and select “How do I fix it?” In the sample run, **Timing** shows 2.8 seconds. **Usage** separates the 10,160 input tokens for the request from the 27,800 across the session.

![Inspect a follow-up request and compare timing and token use](docs/assets/core-features/trajectory.gif)

In **Codebase**, select a week to see which files changed most. Open **Churn** and sort by **Size** to distinguish a large file from a small one that keeps getting rewritten.

![Compare two weeks of repository activity and sort the files by size](docs/assets/core-features/observability.gif)

The [recordings](https://github.com/MasihMoafi/Elpis/actions/runs/52056649409) use sample data. They show how to follow a decision from the task list to the work behind it.

### What changed when we used this approach

An early Elpis memory test reported zero for several helpers because it rounded each process before adding them. A reviewer caught the error. The revised check counts each executable and adds the memory before rounding. That makes a missing helper visible instead of counting it as a saving.

In a [controlled Linux comparison](https://github.com/MasihMoafi/Elpis/actions/runs/52054685812), the same twelve browser and scheduling helpers used about **416 MiB with Node.js** and **4.8 MiB with Rust**. With five chats loaded, the whole application used **370 MiB less memory**.

| Desktop state | Node.js helpers | Rust helpers |
| --- | ---: | ---: |
| Five shell chats loaded | 1,146 MiB | 776 MiB |
| One shell chat loaded | 898 MiB | 755 MiB |
| Idle after the chats settled | 707 MiB | 638 MiB |

Each figure is the median of three runs. The totals cover the desktop, engine, bridge and helpers, with shared memory divided among the processes using it. The comparison measures the transport change. The review caught a counting error before we relied on those numbers.

## Map at scale

A single conversation can branch into hundreds of agents. This overview comes from one saved Elpis Map. Read down each strip, then continue at the top of the next. The lines show how the work branched across the history of the project. The cards were not all running at once.

![Eight consecutive sections of a tall Elpis Map, showing the main conversation branching into agents and smaller teams](website/assets/technical/map-overview.png)

**Find one worker.** In **Workflows → Map**, choose a team or search for a task. Open a card to read that conversation. Turn on **Show all chats** to include independent conversations. The [26-second walkthrough](website/assets/technical/map-guide.webm) uses sample names so you can follow a single branch.

[![A sample release team, from the coordinator to the worker responsible for each check](website/assets/technical/team-map-poster.png)](website/assets/technical/map-guide.webm)

## Project Ledger

**What’s blocking the release guide?** Open **Ledger**, select **Check links** and choose **Trace this path**. The highlighted line leads to the review. The examples still need checking, so that second prerequisite stays visible too.

![Ledger highlights the link check and the tasks it unlocks while keeping the other prerequisite visible](website/assets/technical/ledger-path.png)

[See the checklist and task evidence](website/assets/technical/ledger-checklist.png) · [See the same checks on the Board](#from-a-task-list-to-a-reviewed-change)

## Observability

### Codebase

**Which files deserve a closer look?** Add a local Git repository and select a week. The top chart counts lines added and removed. The table below counts the lines in each folder today. Here, the Map test file accounts for the most edits, while the library folder holds the most code.

![Codebase showing changes by week, the most edited files and the current size of each folder](website/assets/technical/codebase-changes.png)

Open **Worktrees** to inspect other checkouts or **Duplicates** to find repeated files. [How Codebase calculates the indicators](docs/specs/codebase-dashboard.md#reading-the-indicators)

### Trajectory

**What went into the answer?** Pick the chat, select the third request on its timeline and open **Usage**. Compare the input and output for that question with the total for the conversation. **Timing** shows where the request spent its time.

![The selected request in a three-turn conversation with request and session token counts side by side with the timeline](website/assets/technical/trajectory-usage.png)

The Ledger, Codebase and Trajectory screenshots use a sample project in the desktop app. The code is a subset of Elpis, and a stand-in provider supplied the replies. The token counts illustrate the display and do not estimate the cost of a live run.

## What’s new on main

- **Correct one follow-up.** Edit or rewind at the message that changed the request, even when several follow-ups arrived during the same turn. Collapse the chat box to read more of the answer. Stop stays within reach while the agent works.
- **See who is working together.** The Map can include standalone chats. Agents can distinguish their parent, children, siblings and independent peers when routing a message. Open the conversation to inspect the handoff.
- **Talk and type in the same chat.** Both sides of a voice call appear beside typed messages. Live speech stays visible until you reload or close the window. Read Aloud is separate and keeps playing when you switch chats.
- **Bring your tools and history.** Find project skills with `/` or `$`, search enabled plugin skills and import saved conversations from Codex, Claude Code or fx. The fx import brings in saved text only.

## How a team shares a repository

In a Git project, Elpis gives each writer a separate worktree. Two writers scheduled in parallel must have disjoint folders. Elpis checks changed paths and fails a step that writes outside its assigned scope. Outside Git, folder assignments are instructions only.

Each writer has a checker. A checker reads the work and writes its findings in its own check folder. Mother reviews the combined change and evidence before the project can advance. [Work graph rules](docs/WORK_GRAPHS.md)

<details>
<summary>Example · three independent answers and a checked tally</summary>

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

## What travels with a chat

Use GPT, Claude, Gemini or OpenRouter with a supported account or key. Elpis keeps the [conversation](docs/sessions.md), [context choices](docs/context.md) and tool permissions in the workspace. The Context Ledger shows the estimated cost of instructions, selected files and memories for the next request. Excluding a file from that request leaves filesystem permissions unchanged.

<img src="website/assets/technical/context-ledger.webp" alt="Terminal Context Ledger showing individual instruction files and token estimates" width="460">

**Matilda** can stay pinned beside your work. In **Love Spot**, paste a screenshot, draw around the part you mean and read her reply on the same board. Use **Workflows → Scheduled** to run a recurring prompt or workflow while Elpis is open or in the tray.

<details>
<summary>See Love Spot, the terminal agent tree and desktop themes</summary>

![Matilda replies on the drawing board](website/assets/technical/lovespot.gif)

![The terminal groups helpers under the chat that started them](website/assets/technical/tui-agent-command-center.webp)

![One conversation in six desktop themes](website/assets/technical/themes.gif)

</details>

## Evidence and limits

Elpis is in alpha on Linux x86_64. Smart Prune and reasoning expiry are experimental. See [production checks](docs/specs/production.md), [Codebase checks](docs/specs/codebase-dashboard.md) and the [desktop build results](https://github.com/MasihMoafi/Elpis/actions/workflows/elpis-desktop.yml?query=branch%3Amain).

- In the workflow trial, a Voting team (three answering agents and one tally agent, each with its own check) finished on GPT-6 Luna and on Claude Haiku 5.5 in 74 to 100 seconds. The test is [`tests/canvas-live.runtime.mts`](apps/elpis-desktop/tests/canvas-live.runtime.mts).
- [Release checks](https://github.com/MasihMoafi/Elpis/actions/workflows/embedded-elpis-linux.yml) cover the Rust engine, runtime behavior and clean offline installs. They do not measure code quality.

<details>
<summary>Smart Prune · what was measured and how the original result is preserved</summary>

### Where the context went

In one recorded coding task, tool results accounted for about 658,000 raw candidate tokens (96.3%). Most of the material the pruner could discard came from those results. A single search returned 18,930 characters, even though only a few matches mattered for the next step. The percentage describes **incoming material in that run**. It does not measure how much can be removed safely.

![Historical run: tool output dominates incoming context; the chart follows it through 42 pruning passes and shows what was retained](website/assets/technical/sankey_context_flow.svg)

![Original screenshot: repeated tool calls gathering redundant context during a coding task](website/assets/technical/showcase-of-how-much-tool-calls.png)

The chart records an older automatic pruning configuration. Current Smart Prune acts on fresh tool results before they enter history. [See the original search result beside its shortened version.](website/technical.md#historical-pruning-example)

![Terminal demo of shortening a long search result before it enters the conversation](website/assets/technical/elpis-demo.gif)

The [turn loop](codex-rs/core/src/session/turn.rs) calls [Smart Prune](codex-rs/core/src/session/smart_prune.rs) after tools finish and before writing results into history.

1. A finished tool output waits in a pending list. Nothing enters history yet.
2. Deterministic filters skip outputs under 1,024 estimated tokens, non-text items, runtime failures, and hook feedback. Error and policy text stays exact.
3. Eligible outputs go to a separate optimizer call (`gpt-5.6-luna` by default), which must return a strict JSON decision (`compact` or `unchanged`) for every call ID.
4. A missing, duplicate, or malformed call ID rejects the batch, returns the raw outputs, and turns Smart Prune off for the rest of that turn. A valid summary is accepted only if it saves at least 256 tokens and at least 20 percent.
5. Before admission, `codex-rs/core/src/session/smart_prune_audit.rs` writes the exact original and compact text to a private pending directory, fsyncs the record, and publishes it with an atomic rename under `logs/smart-prune/admissions`.
6. Only then is the shorter output appended after the existing history. Earlier turns keep their original text, which allows providers to reuse a cached prefix.

</details>

## Credits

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
