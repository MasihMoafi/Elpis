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

Chat supports text and declines requests for approval. Attachments, account setup, full bidirectional editing and the rest of the desktop remain outside this first version.

## Build and check

From this directory on a Linux build worker, use `cargo build --locked` and `cargo test --locked`. The window paints before starting the engine. A single background writer combines edits that arrive during a save. Sending waits for a successful save while Stop remains available. The [native workflow](../../.github/workflows/elpis-native.yml) drives the compiled window on a private display, then connects it to both engines with a scripted loopback provider. It limits the stripped release window to 12 MiB. This excludes the separate engine, browser and drawing plugin. The checks use synthetic data.
