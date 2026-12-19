#!/usr/bin/env bash
set -euo pipefail
failed=0
node scripts/compact-instructions-runtime.test.cts "$1" corrections || failed=1
node scripts/goal-recovery-runtime.test.cts "$1" || failed=1
node scripts/history-settings-runtime.test.cts "$1" || failed=1
node scripts/terminal-input.test.cts "$1" --launcher || failed=1
node scripts/terminal-usage.test.cts "$1" || failed=1
for mode in --default-queue --remap-queue --disable-queue; do
  node scripts/terminal-input.test.cts "$1" --queue-shortcut "$mode" || failed=1
done
node scripts/terminal-input.test.cts "$1" --queue-recall || failed=1
node scripts/continuity-workflows-terminal.test.cts "$1" || failed=1
node scripts/terminal-steer-rewind.test.cts "$1" || failed=1
exit "$failed"
