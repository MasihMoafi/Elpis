Elpis 0.5.5 lets you turn open Ledger tasks into an editable workflow. Draw the plan, inspect what each worker can change and decide when to run it.

[Edit a plan](https://github.com/MasihMoafi/Elpis/blob/v0.5.5/website/assets/technical/plan-tour.webm) · [Find a worker’s chat](https://github.com/MasihMoafi/Elpis/blob/v0.5.5/website/assets/technical/map-guide.webm) · [Installation guide](https://github.com/MasihMoafi/Elpis/tree/v0.5.5#quick-start)

## What changed

- **Board and Map.** Edit the plan before anyone starts. Open a worker’s conversation from the Map, follow Mother’s review and retry the affected steps when a check fails. Workflows keep the original request and the review history.
- **Follow-ups.** Correct an individual message or rewind to it. Fold the chat box while you read, keep your draft, and stop a running answer without reopening the box.
- **Voice chat.** Read both sides of the call alongside your typed messages. The live transcript lasts until the window closes or reloads.
- **Skills and imports.** Find project skills with `/` or `$`, search enabled plugin skills, and import saved text from fx.
- **Codebase.** Add a local repository from Observability to inspect churn, repeated code and worktrees.
- **Read Aloud.** Matilda can reuse a ChatGPT voice connection for her next reply in the same chat. Read Aloud keeps playing when you switch chats. Both readers wait less before prompting a silent voice to start.
- **Recovery.** Elpis reconnects to a live chat without resending the draft. After an interrupted settings save, it checks what was actually saved.
- **Long conversations.** Compaction keeps recent corrections and interruption notices with their turns. Reopening or forking a chat no longer stacks copies of the helper instructions.
- **Desktop.** Open large folders with fewer redraws. Resize Matilda’s chat and open a drawing beside your draft. Context links wrap and switches stay readable at different text sizes.

## Downloads for Linux x86_64

| If you want | Download |
| --- | --- |
| The desktop on Ubuntu or Debian | `elpis-desktop_0.5.5_amd64.deb` with its own engine |
| The terminal on Ubuntu or Debian | `elpis_0.5.5_amd64.deb` |
| One portable file for both apps | `Elpis-0.5.5-x86_64.AppImage` |
| The terminal through npm | Run `npm install -g elpis-cli`, then `elpis` |

For the AppImage, run `chmod +x Elpis-0.5.5-x86_64.AppImage`, then `./Elpis-0.5.5-x86_64.AppImage`. Add `elpis` to open the terminal. The `.zsync` file is update metadata.

The desktop packages support glibc 2.35 or later. The separate terminal Debian package requires glibc 2.39 and libssl3t64. Each executable and package has a matching `.sha256` file.
