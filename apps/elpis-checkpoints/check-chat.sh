#!/usr/bin/env bash
# Run under xvfb-run with trial.json containing the two synthetic chats.
set -euo pipefail
cd "$(dirname "$0")"
scratch=$(mktemp -d)
profile=$scratch/scratch.json
export XAUTHORITY="${XAUTHORITY:-$HOME/.Xauthority}"
export HOME=$scratch XDG_RUNTIME_DIR=$scratch WINIT_UNIX_BACKEND=x11

stop_chat() {
    if [[ -n ${pid:-} ]]; then
        kill "$pid" 2>/dev/null || true
        wait "$pid" || true
        unset pid
    fi
}
trap 'stop_chat; rm -rf -- "$scratch"' EXIT

start_chat() {
    target/debug/elpis-chat --fixture trial.json --profile "$profile" &
    pid=$!
    window=$(timeout 15s xdotool search --sync --onlyvisible --pid "$pid" | head -1)
    xdotool windowfocus --sync "$window"
    sleep 1
}

expect_saved() {
    local condition="map({key: .id, value: .}) | from_entries | ($1)"
    for attempt in {1..40}; do
        kill -0 "$pid"
        if [[ -s $profile ]] && jq -e "$condition" "$profile" >/dev/null; then
            return
        fi
        sleep 0.1
    done
    echo "Chat state never matched $1" >&2
    cat "$profile" >&2
    exit 1
}

start_chat
xdotool type 'check delivery'
xdotool key Return
expect_saved '.a.busy and .a.draft == "" and .a.messages[-1] == {role:"user", text:"check delivery"}'
xdotool key ctrl+2
sleep 0.2
xdotool type 'keep this'
expect_saved '.b.draft == "keep this" and (.a.busy | not) and
    .a.messages[-1].role == "assistant" and (.a.messages[-1].text | contains("check delivery")) and
    ([.b.messages[].text | contains("check delivery")] | any | not)'

xdotool key ctrl+1
sleep 0.2
xdotool type 'cancel this'
xdotool key Return
expect_saved '.a.busy and .a.messages[-1].text == "cancel this"'
xdotool key Escape
expect_saved '(.a.busy | not) and .b.draft == "keep this"'
# Allow the fixture's reply deadline to pass before checking for late delivery.
sleep 2
expect_saved '(.a.busy | not) and ([.a.messages[] | select(.role == "assistant")
    | .text | contains("cancel this")] | any | not)'
timeout 6s import -window "$window" chat.png

stop_chat
start_chat
xdotool key ctrl+2
sleep 0.2
xdotool key End
xdotool type ' draft'
expect_saved '.b.draft == "keep this draft" and .a.draft == ""'
