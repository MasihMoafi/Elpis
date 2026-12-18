# Check what reaches the model

The replay starts a real application server for each scenario. A loopback provider returns fixed replies and records the requests. Use a disposable remote worker with Node 24, a temporary home and external networking disabled during replay. The binary can be the standalone `codex-app-server` or the Elpis or Codex command that accepts `app-server`.

Run the engine cases with `node tests/compaction/replay.cts "$absolute_binary_path"`. The checks cover repeated compaction, interrupted turns, reopened and forked threads, oversized replies, current settings, role changes, failed summaries and goal recovery.

- `--desktop` sends the real desktop client's input and context from an in-memory connection to the server. It exercises reconnecting, forking, toggling delegation, and receiving or missing a compaction notification. Use the same locked desktop and bridge dependencies and generated resources as the Linux release workflow.
- `--trust` isolates a change from application instructions to untrusted context, followed by withdrawal. A quoted instruction must stay user text throughout.
- `--inventory` adds tab-separated rows for the scenario, phase, request index, item index, role or type, first matching request index, encoded bytes, text bytes, approximate text tokens and labels. First appearance matches role and text, or the encoded item when there is no text. Four bytes per token approximates text only. Tool definitions, images and encrypted content have no text estimate.
- `--observe` records a comparison against an older binary without applying the final assertions. A successful observation alone proves no fix.

The normal release checks run the engine and desktop cases without observation mode. The provider can prove which messages survive. It cannot evaluate an encrypted summary or predict a live model's response.
