#!/usr/bin/env bash
# No user account, existing display, or live session bus is used by this check.
set -euo pipefail
cd "$(dirname "$0")/../codex-rs"
test_binary=$(cargo test --profile dev-small --locked -p codex-keyring-store --test linux_session \
  --no-run --message-format=json | jq -r 'select(.target.name=="linux_session" and .executable != null) | .executable')
test -x "$test_binary"
fixture=$(mktemp -d)
trap 'gio trash -- "$fixture"' EXIT
touch "$fixture/.isolated"
mkdir -m 700 "$fixture/run"
env -i HOME="$fixture" XDG_RUNTIME_DIR="$fixture/run" ELPIS_KEYRING_FIXTURE="$fixture" \
  PATH=/usr/bin:/bin LANG=C.UTF-8 dbus-run-session -- bash -ec '
    printf "%s" "throwaway fixture" | gnome-keyring-daemon --unlock --components=secrets >/dev/null
    for phase in write reopen locked; do
      echo "Checking private Secret Service: $phase"
      ELPIS_KEYRING_CASE="$phase" timeout 15 "$1" --ignored --exact private_session
    done
  ' bash "$test_binary"
