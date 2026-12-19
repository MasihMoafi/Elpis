#!/usr/bin/env bash
# Run under xvfb-run with a 1440x1000 display. No installed engine or account needed.
set -euo pipefail
: "${DISPLAY:?run under xvfb-run}" "${XAUTHORITY:?run under xvfb-run}"
cd "$(dirname "$0")/.."
binary=${ELPIS_NATIVE_BIN:-$PWD/target/debug/elpis-native}
frames=$PWD/frames
mkdir -p "$frames"
umask 077
scratch=$(mktemp -d /tmp/elpis-startup.XXXXXXXX)
cd "$scratch"

cleanup() {
    local result=$?
    set +e
    if (( result )); then
        if [[ -s frame.png ]]; then cp frame.png "$frames/startup-failure.png"; fi
        cat screen requests profile/workspace.json app.log >&2
    fi
    if [[ -n ${pid:-} ]]; then
        kill -KILL -- "-$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null
        wait "$pid" 2>/dev/null
    fi
    rm -rf -- "$scratch"
}
trap cleanup EXIT
trap 'exit 1' INT TERM

mkdir home runtime project
export HOME="$scratch/home" XDG_RUNTIME_DIR="$scratch/runtime"
unset WAYLAND_DISPLAY
mkfifo release
cat >held-engine <<'ENGINE'
#!/bin/bash
set -eu
cd "${0%/*}"
IFS= read -r init
printf '%s\n' "$init" >requests
# Only the window driver can release this read, after observing the saved draft.
IFS= read -r _ <release
jq -ce --arg home "$CODEX_HOME" 'select(.method == "initialize") |
    {id, result:{userAgent:"elpis/0.1", codexHome:$home,
        platformFamily:"unix", platformOs:"linux"}}' <<<"$init"
while IFS= read -r message; do
    printf '%s\n' "$message" >>requests
done
ENGINE
chmod 700 held-engine

await() {
    local deadline=$((SECONDS + 15))
    until "$@"; do
        kill -0 "$pid"
        if (( SECONDS >= deadline )); then
            echo "Timed out waiting for $*" >&2
            exit 1
        fi
        sleep 0.1
    done
}

start_app() {
    setsid env -i PATH=/usr/bin:/bin LANG=C.UTF-8 HOME="$HOME" \
        DISPLAY="$DISPLAY" XAUTHORITY="$XAUTHORITY" XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR" \
        LIBGL_ALWAYS_SOFTWARE=1 "$binary" --profile "$scratch/profile" \
        --project "$scratch/project" --engine "$scratch/$1" >>app.log 2>&1 &
    pid=$!
    window=$(timeout 20 xdotool search --sync --onlyvisible --pid "$pid" --limit 1)
    timeout 5 xdotool windowfocus --sync "$window"
}

quit_app() {
    xdotool key ctrl+q
    timeout 10 tail --pid="$pid" -f /dev/null
    wait "$pid"
    if kill -0 -- "-$pid" 2>/dev/null; then
        echo 'A child process outlived the native window' >&2
        exit 1
    fi
    unset pid
}

visible() {
    timeout 5 import -window "$window" frame.png || return 1
    convert frame.png -colorspace Gray -resize 250% png:- |
        OMP_THREAD_LIMIT=1 tesseract stdin stdout --psm 11 >screen 2>/dev/null || return 1
    for phrase in "$@"; do
        grep -Fiqw -- "$phrase" screen || return 1
    done
}

saved() {
    [[ -s profile/workspace.json ]] && jq -e --arg draft "$1" '
        .demo == false and .selected == 0 and (.chats | length) == 1 and
        (.chats[0] | .draft == $draft and .busy == false and .pending == null
            and .thread == null and .messages == [])' profile/workspace.json >/dev/null
}

handshake_only() {
    jq -se 'map(.method) == ["initialize","initialized"]' requests >/dev/null
}

start_app held-engine
await test -s requests
await visible Connecting
xdotool type 'water the garden'
await saved 'water the garden'
# Enter during startup must neither dispatch nor queue a send on connection.
xdotool key Return
xdotool type ' tomorrow'
draft='water the garden tomorrow'
await saved "$draft"
await visible Connecting "$draft"
cp frame.png "$frames/startup-connecting.png"
echo 'Typed and saved a draft while initialize was blocked'
timeout 5 bash -c 'echo ready >release'
await handshake_only
await visible Connected "$draft"
cp frame.png "$frames/startup-connected.png"
quit_app
handshake_only
saved "$draft"
echo 'Connected with the draft intact and no send request'

start_app missing-engine
await visible 'Cannot open the engine' "$draft"
xdotool key ctrl+End
xdotool type ' morning'
await saved "$draft morning"
await visible 'Cannot open the engine' "$draft morning"
cp frame.png "$frames/startup-offline.png"
quit_app
saved "$draft morning"
echo 'Reopened and edited the saved draft with the engine unavailable'
