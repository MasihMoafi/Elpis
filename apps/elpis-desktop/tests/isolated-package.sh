#!/bin/bash
# This helper is for the disposable GitHub runner only.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true ]]
case "$1" in
  start)
    root=${ELPIS_E2E_HOME:-$(mktemp -d /tmp/e2e-XXXXXXXX)}
    [[ "$root" =~ ^/tmp/e2e-[[:alnum:]]{8}$ ]]
    mkdir -p -m700 "$root/run" "$root/elpis"
    if [[ -d ${4:-} ]]; then cp -a "$4/." "$root/elpis/"; fi
    if [[ -d ${ELPIS_E2E_CONFIG_SEED:-} ]]; then cp -a "$ELPIS_E2E_CONFIG_SEED" "$root/.config"; fi
    cd "$root"
    setsid env -i HOME="$root" PATH="$PATH" LANG=C.UTF-8 XDG_RUNTIME_DIR="$root/run" \
      ELPIS_HOME="$root/elpis" ELPIS_CONFIG_DIR="$root/elpis" CODEX_HOME="$root/elpis" CODEX_AUTH_HOME="$root/elpis" \
      ELPIS_ENGINE_BIN="$ELPIS_ENGINE_BIN" ELPIS_DESKTOP_PROFILE="${ELPIS_DESKTOP_PROFILE:-$root/.config/profile}" \
      xvfb-run -a -s '-screen 0 1600x1000x24' "$2/launch" --disable-gpu --no-sandbox --ozone-platform=x11 --password-store=basic \
      "--remote-debugging-port=$3" </dev/null >"$root/app.log" 2>&1 &
    for _ in {1..120}; do
      if curl -fs "http://127.0.0.1:$3/json/list" | grep -Eq '"url" *: *"http://127[.]0[.]0[.]1'; then
        echo "$root"
        exit 0
      fi
      sleep 0.25
    done
    tail -25 "$root/app.log" >&2
    "$0" stop "$root"
    exit 1 ;;
  stop)
    [[ "$2" =~ ^/tmp/e2e-[[:alnum:]]{8}$ ]]
    for signal in TERM KILL; do
      for file in /proc/[0-9]*/environ; do
        if grep -Fzxq "HOME=$2" "$file" 2>/dev/null; then
          pid=${file#/proc/}
          kill -"$signal" "${pid%/environ}" 2>/dev/null || true
        fi
      done
      sleep 0.3
    done ;;
esac
