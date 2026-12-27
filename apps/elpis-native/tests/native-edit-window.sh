#!/usr/bin/env bash
# Drive the real preview against a private app-server peer under xvfb-run.
set -euo pipefail
: "${DISPLAY:?run under xvfb-run}" "${XAUTHORITY:?run under xvfb-run}"
cd "$(dirname "$0")/.."
mkdir -p frames
umask 077
scratch=$(mktemp -d)
profile=$scratch/profile
note=$profile/project/note.txt

cleanup() {
    local result=$?
    set +e
    if (( result )); then
        if [[ -s $scratch/frame.png ]]; then cp "$scratch/frame.png" frames/edit-failure.png; fi
        cat "$scratch"/{screen,app.log} "$profile"/{requests,peer.log,workspace.json} >&2
    fi
    if [[ -n ${pid:-} ]]; then
        kill -KILL -- "-$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null
        wait "$pid" 2>/dev/null
    fi
    rm -rf -- "$scratch"
}
trap cleanup EXIT
trap 'exit 1' INT TERM
mkdir -p "$scratch"/{runtime,home} "$profile/project"
install -m 700 tests/edit-provider.py "$profile/peer"
mkfifo "$profile/release"
printf 'The garden is quiet\n' >"$note"
original=$(stat -c '%i %z' "$note")

unchanged() {
    cmp -s "$note" <(printf 'The garden is quiet\n')
    [[ $(stat -c '%i %z' "$note") == "$original" ]]
}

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
    setsid env -i PATH=/usr/bin:/bin LANG=C.UTF-8 HOME="$scratch/home" \
        DISPLAY="$DISPLAY" XAUTHORITY="$XAUTHORITY" XDG_RUNTIME_DIR="$scratch/runtime" \
        LIBGL_ALWAYS_SOFTWARE=1 "${ELPIS_NATIVE_BIN:-target/debug/elpis-native}" \
        --profile "$profile" --project "$profile/project" --engine "$profile/peer" \
        >>"$scratch/app.log" 2>&1 &
    pid=$!
    window=$(timeout 20 xdotool search --sync --onlyvisible --pid "$pid" --limit 1)
    timeout 5 xdotool windowfocus --sync "$window"
}

quit_app() {
    xdotool key ctrl+q
    timeout 10 tail --pid="$pid" -f /dev/null
    wait "$pid"
    ! kill -0 -- "-$pid" 2>/dev/null || exit 1
    unset pid
}

visible() {
    timeout 5 import -window "$window" "$scratch/frame.png" || return 1
    convert "$scratch/frame.png" -colorspace Gray -resize 250% png:- |
        OMP_THREAD_LIMIT=1 tesseract stdin stdout --psm 11 >"$scratch/screen" 2>/dev/null || return 1
    for phrase in "$@"; do
        grep -Fiqw -- "$phrase" "$scratch/screen" || return 1
    done
}

saved() {
    [[ -s $profile/workspace.json ]] && jq -e --arg draft "$1" '
        (.chats | length) == 1 and (.chats[.selected] |
        .busy == false and .draft == $draft and .pending == null and .thread == "saved-chat")
    ' "$profile/workspace.json" >/dev/null
}

start_app
await visible Connected
xdotool type --delay 35 'edit the note'
xdotool key Return
await grep -Fq '"method": "turn/start"' "$profile/requests"
unchanged
xdotool key Escape
await visible Stopping
cp "$scratch/frame.png" frames/edit-stopping.png
timeout 5 bash -c 'echo release >"$1"' _ "$profile/release"
await visible 'Reply stopped' 'disconnected'
await saved ''
unchanged
xdotool type --delay 35 'read the note'
await saved 'read the note'
quit_app

start_app
await visible 'Reply stopped' 'read the note'
cp "$scratch/frame.png" frames/edit-recovered.png
unchanged
xdotool key Return
await visible 'The garden is quiet'
await saved ''
cp "$scratch/frame.png" frames/edit-completed.png
quit_app
unchanged
jq -se '
    [.[].method] == ["initialize","initialized","thread/start","turn/start",null,"turn/interrupt",
                    "initialize","initialized","thread/resume",null,"turn/start"] and
    [.[] | select(.method == "turn/start") | .params.input[0].text] ==
        ["edit the note","read the note"]
' "$profile/requests" >/dev/null
echo 'Stopped before the first reply. Both approvals declined. File unchanged. Next prompt delivered once.'
