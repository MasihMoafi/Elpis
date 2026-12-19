#!/usr/bin/env bash
# Run from apps/elpis-native under xvfb-run with a 1440x1000 display.
set -euo pipefail
scratch=$(mktemp -d)
export XDG_STATE_HOME=$scratch/state
profile=$XDG_STATE_HOME/elpis-native/demo
workspace=$profile/workspace.json
export XAUTHORITY="${XAUTHORITY:-$HOME/.Xauthority}"
export HOME=$scratch XDG_RUNTIME_DIR=$scratch
unset WAYLAND_DISPLAY
mkdir -p frames

cleanup() {
    if [[ -n ${pid:-} ]]; then
        kill "$pid" 2>/dev/null || true
        wait "$pid" || true
    fi
    if [[ -d $profile ]]; then chmod 0700 "$profile"; fi
    rm -rf -- "$scratch"
}
trap cleanup EXIT

start_chat() {
    ./preview "$@" &
    pid=$!
    window=$(timeout 15s xdotool search --sync --onlyvisible --limit 1 --pid "$pid")
    xdotool windowfocus --sync "$window"
    # X11 can map a blank window before the first frame accepts input.
    for attempt in {1..50}; do
        timeout 5s import -window "$window" "$scratch/start.png"
        if (( $(identify -format %k "$scratch/start.png") > 16 )); then return; fi
        sleep 0.1
    done
    echo "No rendered chat window" >&2
    exit 1
}

quit_chat() {
    xdotool key ctrl+q
    timeout 6s tail --pid="$pid" -f /dev/null
    wait "$pid"
    unset pid
}

draft='سلام Elpis — پیش‌نویس امروز'
expect_saved() {
    for attempt in {1..80}; do
        kill -0 "$pid"
        if [[ -s $workspace ]] && jq -e --arg draft "$draft" "$1" "$workspace" >/dev/null; then
            return
        fi
        sleep 0.05
    done
    echo "Chat state never matched $1" >&2
    cat "$workspace" >&2
    exit 1
}

expect_composer() {
    local copied
    printf %s 'clipboard cleared' | xclip -selection clipboard
    xdotool key ctrl+a ctrl+c
    for attempt in {1..40}; do
        kill -0 "$pid"
        copied=$(timeout 2s xclip -selection clipboard -o)
        if [[ $copied == "$1" ]]; then return; fi
        sleep 0.05
    done
    echo "Composer copied '$copied' instead of '$1'" >&2
    exit 1
}

frame() {
    xdotool windowsize "$window" "$2" "$3"
    # Exercise both layouts with a conversation and a mixed-language draft.
    xdotool key ctrl+1
    expect_saved '.selected == 0 and .chats[0].messages[-1].text == "Local echo · after stop"'
    timeout 6s import -window "$window" "frames/$1.png"
    [[ $(identify -format '%wx%h' "frames/$1.png") == "${2}x${3}" ]]
    xdotool key ctrl+2
    expect_saved '.selected == 1 and .chats[1].draft == $draft'
    timeout 6s import -window "$window" "frames/$1-draft.png"
}

start_chat
xdotool type 'check delivery'
xdotool key --delay 1 shift+Return
expect_saved '.chats[0].draft == "check delivery\n"'
xdotool type 'second line'
xdotool key Return
expect_saved '.chats[0] | .draft == "" and .busy and
    .messages == [{role:"user", text:"check delivery\nsecond line"}]'
xdotool key ctrl+n
expect_saved '.selected == 1 and .chats[0].busy'
printf %s "$draft" | xclip -selection clipboard
xdotool key ctrl+v
expect_saved '.chats[1].draft == $draft and .chats[1].messages == [] and
    (.chats[0].busy | not) and
    .chats[0].messages[1] == {role:"assistant", text:"Local echo · check delivery\nsecond line"}'

xdotool key ctrl+1
expect_saved '.selected == 0'
xdotool type 'cancel this'
xdotool key Return
expect_saved '.chats[0] | .busy and .messages[2].text == "cancel this" and
    .messages[3] == {role:"assistant", text:"Local echo · "}'
xdotool key Escape
expect_saved '.chats[0] | (.busy | not) and .messages[-1].role == "system"'
# A later full echo passes the cancelled reply deadline and exposes stale chunks.
xdotool type 'after stop'
xdotool key Return
expect_saved '.chats[0] | (.busy | not) and (.messages | length) == 7 and
    .messages[3].text == "Local echo · " and .messages[4].text == "Reply stopped." and
    .messages[5] == {role:"user", text:"after stop"} and
    .messages[6] == {role:"assistant", text:"Local echo · after stop"}'

xdotool key ctrl+2
expect_saved '.selected == 1 and .chats[1].draft == $draft'
xdotool key ctrl+s
quit_chat
start_chat
expect_composer "$draft"
xdotool type 'x'
expect_saved '.chats[1].draft == "x"'
xdotool key ctrl+z
expect_saved '.chats[1].draft == $draft'
frame wide 1120 700
frame narrow 580 640

# Deny creation of the temporary save file while retaining the last good draft.
chmod 0500 "$profile"
if [[ -w $profile ]]; then
    echo "The save failure check requires an unprivileged user" >&2
    exit 1
fi
replacement='preserve this unsent draft'
xdotool key ctrl+a
xdotool type "$replacement"
expect_composer "$replacement"
xdotool key Return
expect_composer "$replacement"
xdotool key ctrl+q
expect_composer "$replacement"
expect_saved '.chats[1].draft == $draft and .chats[1].messages == []'
timeout 6s import -window "$window" frames/save-failed.png
chmod 0700 "$profile"
quit_chat
start_chat --light
expect_composer "$replacement"
draft=$replacement
expect_saved '.selected == 1 and (.chats[1] | .draft == $draft and .pending == null
    and .busy == false and all(.messages[]; .role == "system"))'
quit_chat

# Select an existing conversation and open a fresh one with the pointer.
start_chat --light
xdotool mousemove --window "$window" 90 148 click 1
expect_saved '.selected == 0'
timeout 6s import -window "$window" frames/light.png
xdotool type 'existing chat'
expect_saved '.chats[0].draft == "existing chat"'
xdotool mousemove --window "$window" 90 72 click 1
expect_saved '.selected == 2 and .chats[2].draft == "" and .chats[1].draft == $draft'
xdotool type 'new from mouse'
expect_saved '.chats[2].draft == "new from mouse"'
quit_chat
