#!/usr/bin/env bash
# Run in a disposable Xvfb display with the released Elpis executable.
set -euo pipefail
: "${ELPIS_TEST_ENGINE:?set an absolute engine path}" "${DISPLAY:?run under xvfb-run}"
[[ $ELPIS_TEST_ENGINE = /* && -x $ELPIS_TEST_ENGINE ]]
daily_typing=${ELPIS_DAILY_TYPING:-0}
frame_prefix=engine
if [[ $daily_typing == 1 ]]; then
    if [[ -n ${ELPIS_MEMORY_MODULE:-} ]]; then
        echo 'Run typing separately from the five-chat memory trials' >&2
        exit 1
    fi
    frame_prefix=engine-typing
fi
cd "$(dirname "$0")/.."
mkdir -p frames
umask 077
scratch=$(mktemp -d)
profile=$scratch/profile
state=$profile/workspace.json

cleanup() {
    local result=$?
    set +e
    if (( result )); then
        if [[ $daily_typing == 1 ]]; then
            echo "Typing check failed during ${stage:-startup}" >&2
            if [[ -n ${pid:-} && -n ${window:-} ]]; then
                timeout 5 import -window "$window" "frames/$frame_prefix-failure.png"
            fi
            if [[ -e $scratch/draft-leaked ]]; then echo 'Provider received unsent draft text' >&2; fi
            cat "$scratch/provider.log" >&2
        else
            timeout 5 import -window root frames/engine-failure.png
            cat "$scratch"/{screen,requests,app.log,provider.log} >&2
        fi
    fi
    if [[ -n ${pid:-} ]]; then
        kill -KILL -- "-$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null
        wait "$pid" 2>/dev/null
    fi
    if [[ -n ${provider:-} ]]; then
        kill "$provider" 2>/dev/null
        wait "$provider" 2>/dev/null
    fi
    rm -rf -- "$scratch"
}
trap cleanup EXIT
trap 'exit 1' INT TERM
mkdir -p "$profile/engine" "$scratch"/{runtime,home,project}
if [[ $daily_typing == 1 ]]; then
    persian='پیش‌نویس امروز'
    english='mapledraft'
    printf '%s\n' "$persian" "$english" >"$scratch/draft-markers"
fi
clean=(env -i PATH=/usr/bin:/bin HOME="$scratch/home" LANG=C.UTF-8)
(
    script=$PWD/tests/provider.py
    cd "$scratch"
    exec "${clean[@]}" python3 "$script"
) >"$scratch/provider.log" 2>&1 &
provider=$!

await() {
    local deadline=$((SECONDS + 30))
    until "$@"; do
        kill -0 "$provider"
        if [[ -n ${pid:-} ]]; then kill -0 "$pid"; fi
        if (( SECONDS >= deadline )); then
            echo "Timed out waiting for ${stage:-$*}" >&2
            exit 1
        fi
        sleep 0.1
    done
}

visible() {
    timeout 5 import -window "$window" "$scratch/frame.png" || return 1
    convert "$scratch/frame.png" -colorspace Gray -resize 250% png:- |
        OMP_THREAD_LIMIT=1 tesseract stdin stdout --psm 11 >"$scratch/screen" 2>/dev/null || return 1
    for phrase in "$@"; do
        grep -Fiq -- "$phrase" "$scratch/screen" || return 1
    done
}

capture() {
    local frame=$1
    shift
    await visible "$@"
    cp "$scratch/frame.png" "frames/$frame_prefix-$frame.png"
    echo "Visible in $frame — $*"
}

start_app() {
    setsid "${clean[@]}" DISPLAY="$DISPLAY" XAUTHORITY="$XAUTHORITY" \
        XDG_RUNTIME_DIR="$scratch/runtime" LIBGL_ALWAYS_SOFTWARE=1 \
        "${ELPIS_NATIVE_BIN:-target/debug/elpis-native}" --profile "$profile" --project "$scratch/project" \
        --engine "$ELPIS_TEST_ENGINE" >>"$scratch/app.log" 2>&1 &
    pid=$!
    window=$(timeout 20 xdotool search --sync --onlyvisible --pid "$pid" --limit 1)
    xdotool windowfocus --sync "$window"
}

quit_app() {
    xdotool key ctrl+q
    timeout 10 tail --pid="$pid" -f /dev/null
    wait "$pid"
    if kill -0 -- "-$pid" 2>/dev/null; then
        echo 'A child process outlived the native window' >&2
        ps -eo pid,ppid,pgid,stat,comm | awk -v group="$pid" '$3 == group' >&2
        exit 1
    fi
    unset pid
}

saved() {
    [[ -s $state ]] && jq -e ".chats[.selected] | ($1)" "$state" >/dev/null
}

draft_saved() {
    jq -e --arg draft "$1" --argjson busy "$2" --arg thread "$thread" '
        .selected == 0 and (.chats | length) == 1 and
        (.chats[0] | .thread == $thread and .draft == $draft and .busy == $busy
            and .pending == null and .messages == [])' "$state" >/dev/null
}

clipboard_matches() {
    timeout 2 xclip -selection clipboard -o | cmp -s - <(printf %s "$1")
}

check_selection() {
    # A previous copy must not satisfy the check if the editor loses focus.
    printf %s cleared | xclip -selection clipboard
    await clipboard_matches cleared
    xdotool key ctrl+c
    await clipboard_matches "$1"
}

type_during_reply() {
    stage='typing a mixed-language draft during the first delta'
    thread=$(jq -er '.chats[.selected].thread | select(length > 0)' "$state")
    printf %s "$persian" | xclip -selection clipboard
    await clipboard_matches "$persian"
    xdotool key ctrl+v
    await draft_saved "$persian" true
    xdotool type --delay 35 " $english old plan"
    await draft_saved "$persian $english old plan" true

    stage='selecting the middle word before the next delta'
    xdotool key --delay 40 Left Left Left Left Left shift+Left shift+Left shift+Left
    check_selection old
    touch "$scratch/next-delta"
    stage='preserving the selection as new output appears'
    capture selected 'Summer flowers are blooming'
    check_selection old
    echo 'The selected word survived another visible reply delta'

    stage='replacing the selection while the reply is still open'
    xdotool type --delay 35 new
    await draft_saved "$persian $english new plan" true
    touch "$scratch/finish"
    stage='preserving the draft and caret through completion'
    await draft_saved "$persian $english new plan" false
    xdotool type --delay 35 er
    local draft="$persian $english newer plan"
    await draft_saved "$draft" false
    echo 'Replacement saved before completion and typing resumed at the same caret'
    quit_app
    draft_saved "$draft" false

    stage='restoring the edited draft and conversation after restart'
    start_app
    capture restored 'Summer flowers are blooming'
    xdotool key ctrl+a
    check_selection "$draft"
    quit_app
    draft_saved "$draft" false
    stage='checking for duplicate sends or draft disclosure'
    jq -se '. == ["plant a garden"]' "$scratch/requests" >/dev/null
    [[ ! -e $scratch/unexpected-auth && ! -e $scratch/draft-leaked ]]
    echo 'Reopened the exact mixed-language draft. The provider received one user prompt.'
}

sample() {
    [[ -n ${ELPIS_MEMORY_MODULE:-} ]] || return 0
    node --input-type=module - "$pid" "$1" <<'NODE'
import assert from "node:assert/strict";
import path from "node:path";
const { measure } = await import(process.env.ELPIS_MEMORY_MODULE);
const tree = measure(Number(process.argv[2]));
assert.ok(tree.byProcessKiB[path.basename(process.env.ELPIS_NATIVE_BIN)] > 0);
assert.ok(tree.byProcessKiB[path.basename(process.env.ELPIS_TEST_ENGINE)] > 0);
console.log("native memory", process.argv[3], JSON.stringify(tree));
NODE
}

await test -f "$scratch/ready"
start_app
capture ready Connected
sample ready
xdotool type --delay 35 'plant a garden'
await saved '.draft == "plant a garden"'
xdotool key Return
capture streaming 'Summer flowers'
sample streaming
if [[ $daily_typing == 1 ]]; then
    type_during_reply
    exit 0
fi
touch "$scratch/finish"
capture complete 'Summer flowers are blooming'
await saved '.busy == false and (.thread | length > 0) and .pending == null'
thread=$(jq -r '.chats[.selected].thread' "$state")
expected='["plant a garden"]'
if [[ -n ${ELPIS_MEMORY_MODULE:-} ]]; then
    sample one-chat
    for n in 2 3 4 5; do
        xdotool key ctrl+n
        await jq -e --argjson n "$n" '.selected == ($n - 1) and (.chats | length) == $n' "$state" >/dev/null
        xdotool type --delay 35 "garden $n"
        await saved ".draft == \"garden $n\""
        xdotool key Return
        await visible "Flowers in garden $n"
        await saved '.busy == false and (.thread | length > 0) and .pending == null'
    done
    jq -e '([.chats[].thread] | unique | length) == 5' "$state" >/dev/null
    expected='["plant a garden","garden 2","garden 3","garden 4","garden 5"]'
    sample five-chats
    sleep 18
    sample settled
    xdotool key ctrl+1
    await visible 'Summer flowers are blooming'
    await jq -e --arg thread "$thread" '.chats[.selected].thread == $thread' "$state" >/dev/null
fi
xdotool type --delay 35 'another season'
xdotool key ctrl+s
await saved '.draft == "another season"'
quit_app
jq -e 'all(.chats[]; (.messages | length) == 0)' "$state" >/dev/null
! grep -Fq 'Summer flowers' "$state" || exit 1

start_app
capture restored 'Summer flowers are blooming' 'another season'
sample restored
jq -se --argjson expected "$expected" '. == $expected' "$scratch/requests" >/dev/null
xdotool key Return
capture pending 'Winter snow'
xdotool key Escape
await test -f "$scratch/cancelled"
capture stopped 'Reply stopped'
await saved '.busy == false and .draft == ""'
quit_app
jq -e --arg thread "$thread" '.chats[.selected].thread == $thread' "$state" >/dev/null
jq -se --argjson expected "$expected" '. == ($expected + ["another season"])' "$scratch/requests" >/dev/null
[[ ! -e $scratch/unexpected-auth ]]
