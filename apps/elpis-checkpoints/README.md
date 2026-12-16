# Standalone desktop trial

The existing checkpoint viewer is separate from the chat. The trial leaves the installed desktop and its profile in place. The default `elpis-chat` window uses two sample conversations and a simulated streaming reply. Enter sends, Shift+Enter inserts a newline, Escape stops a reply and Ctrl+1 or Ctrl+2 switches conversations.

## Modes

- `elpis-chat --fixture trial.json --profile scratch.json` uses an isolated, disposable sample profile. Use a fresh path. This mode does not contact a model.
- `elpis-chat --engine chat-engine.mts` runs the Node adapter from this checkout against an existing Elpis connection. It requests temporary read-only conversations when you send a message. Provider usage may be billed. Closing the window ends the session. No live profile import, history restore or automatic resubmission is implemented.
- `elpis-checkpoints --drawing-roundtrip` reads a plain scene or a Markdown Drawing section from standard input. Optional arguments select an element identifier and a replacement x coordinate. The probe writes to standard output only. Compressed scenes are unsupported.

## Decision criteria

Run the native-checkpoints workflow on a remote Linux worker. It exercises the visible chat and its draft recovery, checks the engine adapter against a fake connection, and compares the sample workload in both windows. Inspect the screenshots and comparison.json together. Report memory including and excluding the Electron test launcher. Startup includes different initialization work. The native binary is a debug build and the Electron application includes features missing from the trial.

Use this comparison to decide whether to test a more complete chat. It cannot establish how many agents fit on a laptop. Before switching desktops, repeat with optimized builds, equivalent history and features, long transcripts, input latency, interrupted edits, accessibility, Persian text, real permissions and recovery checks. Record integration and maintenance effort separately. Keep Electron if performance gains disappear at feature parity.
