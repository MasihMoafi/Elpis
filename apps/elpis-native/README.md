# Elpis Native Preview for Linux

This standalone Rust preview opens a project in its own window. It runs alongside the regular desktop and uses a separate profile. It does not import your existing chats, engine settings or sign-in.

## Draw and browse

**Draw** opens the installed Rustidian Drawboard plugin inside the window. It saves one `board.excalidraw` per profile. Edits are checked before switching back to chat or closing the window. The board stays separate from the Rustidian vault. A missing plugin leaves chat available.

**Browser** starts Chromium or Google Chrome in a separate window with a temporary profile. Close those windows before quitting Elpis. Temporary data is removed on normal exit. A crash can leave a private directory behind. Web content and browser history are never sent to the agent by this launcher.

## Try it offline

Run `./preview` from this directory after the build. Use `./preview --light` for the light theme. To try a different project, choose a fresh profile and run the following command from that project directory.

```sh
elpis-native --demo --profile "$HOME/.local/state/elpis-native/other-demo"
```

The demo echoes each message in two parts without contacting a model. Start another chat while a reply is arriving. Return to the first chat and press Escape to stop it. Close and reopen with the same project and profile to recover drafts and history.

| Action | Key |
| --- | --- |
| New chat | Ctrl+N |
| Select one of the first nine chats | Ctrl+1 through Ctrl+9 |
| Send | Enter |
| Insert a line break | Shift+Enter |
| Stop the selected reply | Escape |
| Draw or return to chat | Ctrl+Shift+D |
| Open a temporary browser window | Ctrl+Shift+B |
| Save drafts | Ctrl+S |
| Quit | Ctrl+Q |

## Connect an engine

Use an absolute path to a Codex 0.179 or Elpis engine executable that supports `app-server --listen stdio://`. The client launches it with an isolated home. Configure a provider in the separate profile’s `engine/config.toml` before sending. A configured provider can charge for requests. The read-only permission limits file changes. It does not limit reads to the project directory.

```sh
elpis-native --engine /absolute/path/to/elpis --project /path/to/project \
  --profile "$HOME/.local/state/elpis-native/example"
```

The engine owns the transcript. Only the selected conversation loads at startup. Other histories load when selected. The window saves chat titles, thread identifiers, selection, drafts and pending text in `workspace.json`. Only one window can write each profile. The window holds the first message until it saves the thread identifier. After an interrupted send, check history before sending a recovered draft. The client never resends one automatically.

The standard engine client supports text and declines requests for approval. FX mode can ask for one paired inbox read or send at a time. Attachments, account setup, full bidirectional editing and the rest of the desktop remain outside this first version.

## Use FX for lightweight chat

The optional Linux preview runs one [FX](https://github.com/vercel-labs/fx) process via the Agent Client Protocol. Each chat has its own session. While one reply streams, another send waits its turn. You can switch chats, write drafts and press Escape to stop work. Open Map to start a pair of agent chats.

Place the release binary beside `fx-preview`, or set `ELPIS_NATIVE_BIN` to its absolute path. The launcher uses `fx` from your path. Set `ELPIS_FX_BIN` to choose another absolute executable. Run `./fx-preview --demo` to try the window offline. To sign in to a separate FX profile, run the following commands in a terminal.

```sh
./fx-preview --login
./fx-preview
```

The launcher puts FX sessions and drafts under `$XDG_STATE_HOME/elpis-native/fx` and opens the sibling `Workspace` directory. When unset, the state root is `~/.local/state`. This profile starts without your usual FX credentials. Sending a prompt can incur provider charges. The preview requests FX's ask mode and declines approval requests. Use a trusted project. The profile separates files and settings but provides no operating system sandbox.

For a different project choose a fresh profile and sign in with its `home` directory as `HOME`. Start the binary with `--fx /absolute/path/to/fx --project /path/to/project --profile /path/to/profile`. Chat history comes from FX when you select a saved conversation. Missing or incomplete history blocks sending in that chat. After an interruption, check the saved reply before sending a recovered draft again.

## Pair two FX chats

Open **Map** (Ctrl+Shift+M) and choose **New pair** (Ctrl+Shift+P). Elpis creates two empty chats under the selected one. It shares neither the parent’s conversation nor your other chats. Creating or inspecting a pair sends no prompts.

1. In the first chat, ask the agent to send its partner a question.
2. Open the second chat. Ask it to check its inbox and send back the answer.
3. Ask the first agent to read its inbox. In **Map**, select the connection to inspect what went each way. Open a card to return to that chat.

Messages wait in the inbox until the partner checks. They never start another turn automatically. A **Read** label means the other agent retrieved a note. Viewing the connection does not mark it read. If FX asks for permission, review the note or inbox request before choosing **Allow once**.

Creating the first pair upgrades the local workspace format. Older previews refuse to open paired workspaces to protect the links. Existing unpaired profiles remain compatible.

Pairing is limited to chats created together in this window. The regular desktop retains its separate Map, history and workflows. The preview stores the last 64 notes for each pair in its private local profile. At capacity it removes the oldest read note first and refuses new notes when all are unread. A note is limited to 4,096 bytes. Treat anything received from another agent as untrusted text.

## Build and check

From this directory on a Linux build worker, use `cargo build --locked` and `cargo test --locked`. The window paints before starting the engine. A single background writer combines edits that arrive during a save. Sending waits for a successful save while Stop remains available. The [native workflow](../../.github/workflows/elpis-native.yml) drives the compiled window on a private display, then connects it to both engines with a scripted loopback provider. It limits the stripped release window to 12 MiB. This excludes the separate engine, browser and drawing plugin. The checks use synthetic data.
