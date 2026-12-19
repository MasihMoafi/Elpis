# Elpis native chat for Linux

This standalone Rust preview opens a project in its own window. It runs alongside the regular desktop and uses a separate profile. It does not import your existing chats, engine settings or sign-in.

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
| Save drafts | Ctrl+S |
| Quit | Ctrl+Q |

## Connect an engine

Use an absolute path to the Elpis engine executable that supports `app-server --listen stdio://`. The client launches it with an isolated home. Configure a provider in the separate profile’s `engine/config.toml` before sending. A configured provider can charge for requests. The read-only permission limits file changes. It does not limit reads to the project directory.

```sh
elpis-native --engine /absolute/path/to/elpis --project /path/to/project \
  --profile "$HOME/.local/state/elpis-native/example"
```

The engine owns the transcript. The window saves chat titles, thread identifiers, selection, drafts and pending text in `workspace.json`. Only one window can write each profile. The window holds the first message until it saves the thread identifier. After an interrupted send, check history before sending a recovered draft. The client never resends one automatically.

This preview supports text chat. It does not grant tool approvals. Attachments, account setup, full bidirectional editing and the rest of the desktop remain outside this first version.

## Build and check

From this directory on a Linux build worker, use `cargo build --locked` and `cargo test --locked`. The [native workflow](../../.github/workflows/elpis-native.yml) drives the compiled window on a private display, then connects it to a released Elpis engine with a scripted loopback provider. The checks use synthetic data.
