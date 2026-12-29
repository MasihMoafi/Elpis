#!/usr/bin/env bash
# Run under xvfb-run in a disposable, loopback-only network namespace.
set -euo pipefail
: "$DISPLAY" "$XAUTHORITY" "$ELPIS_NATIVE_BIN" "$FX_BIN" "$ELPIS_MEMORY_MODULE"
[[ $FX_BIN = /* && -x $FX_BIN && $ELPIS_NATIVE_BIN = /* && -x $ELPIS_NATIVE_BIN ]]
[[ $(awk -F: 'NR>2 {gsub(/ /,"",$1); print $1}' /proc/net/dev) == lo ]] || {
    echo "FX fixture requires a network namespace with only lo" >&2
    exit 1
}
cd "$(dirname "$0")/.."
mkdir -p frames
umask 077
scratch=$(mktemp -d)
profile=$scratch/state/elpis-native/fx
state=$profile/workspace.json
ELPIS_TEST_FX=$scratch/fx
mkdir -p "$scratch"/{runtime,home}
clean=(env -i PATH=/usr/bin:/bin HOME="$scratch/home" LANG=C.UTF-8)

cleanup() {
    local result=$?
    set +e
    if (( result )); then
        timeout 5 import -window root frames/fx-failure.png
        cat "$scratch"/{screen,app.log,provider.log} >&2
    fi
    if [[ -n ${pid:-} ]]; then
        kill -KILL -- "-$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null
        wait "$pid" 2>/dev/null
    fi
    kill "$provider" 2>/dev/null
    wait "$provider" 2>/dev/null
    rm -rf -- "$scratch"
}

(
    script=$PWD/tests/fx-provider.py
    cd "$scratch"
    exec "${clean[@]}" python3 "$script"
) >"$scratch/provider.log" 2>&1 &
provider=$!
trap cleanup EXIT
trap 'exit 1' INT TERM

await() {
    local deadline=$((SECONDS + 30))
    until "$@"; do
        kill -0 "$provider"
        if [[ -n ${pid:-} ]]; then kill -0 "$pid"; fi
        if (( SECONDS >= deadline )); then echo "Timeout waiting for $*" >&2; exit 1; fi
        sleep 0.1
    done
}

await test -s "$scratch/port"
{
    echo '#!/bin/bash'
    printf '[[ $1 == acp && $HOME == %q ]] || exit 1\n' "$profile/home"
    printf 'echo $$ >>%q\n' "$scratch/launches"
    printf 'export FX_GATEWAY_BASE_URL=http://127.0.0.1:%s\n' "$(cat "$scratch/port")"
    echo 'export FX_GATEWAY_CHAT_URL=$FX_GATEWAY_BASE_URL/v4/ai/language-model'
    echo 'export AI_GATEWAY_API_KEY=fixture-key FX_MODEL=openai/gpt-5 FX_AUTO_UPGRADE=0 FX_SOUND=0'
    echo 'export PATH=/usr/bin:/bin SHELL=/bin/bash'
    printf 'if [[ -e %q ]]; then [[ $FX_PERMISSION_MODE == ask ]] || exit 1; else export FX_PERMISSION_MODE=full-access; fi\n' "$scratch/ask"
    printf 'exec %q "$@"\n' "$FX_BIN"
} >"$ELPIS_TEST_FX"
chmod 700 "$ELPIS_TEST_FX"

start_app() {
    setsid "${clean[@]}" DISPLAY="$DISPLAY" XAUTHORITY="$XAUTHORITY" \
        XDG_RUNTIME_DIR="$scratch/runtime" \
        XDG_STATE_HOME="$scratch/state" ELPIS_FX_BIN="$ELPIS_TEST_FX" ELPIS_NATIVE_BIN="$ELPIS_NATIVE_BIN" \
        ./fx-preview >>"$scratch/app.log" 2>&1 &
    pid=$!
    window=$(timeout 20 xdotool search --sync --onlyvisible --pid "$pid" --limit 1)
    xdotool windowfocus --sync "$window"
}

quit_app() {
    xdotool key ctrl+q
    timeout 10 tail --pid="$pid" -f /dev/null
    wait "$pid"
    if kill -0 -- "-$pid" 2>/dev/null; then echo 'Leaked app process' >&2; exit 1; fi
    unset pid
}

visible() {
    timeout 5 import -window "$window" "$scratch/frame.png" || return 1
    convert "$scratch/frame.png" -colorspace Gray -resize 250% png:- |
        OMP_THREAD_LIMIT=1 tesseract stdin stdout --psm 11 >"$scratch/screen" 2>/dev/null || return 1
    for phrase in "$@"; do grep -Fiq -- "$phrase" "$scratch/screen" || return 1; done
}

capture() {
    local frame=$1
    shift
    await visible "$@"
    cp "$scratch/frame.png" "frames/fx-$frame.png"
    echo "Visible in $frame — $*"
}

sample() {
    [[ -s $scratch/launches ]]
    node --input-type=module - "$pid" "$1" "$scratch" <<'NODE'
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
const { measure } = await import(process.env.ELPIS_MEMORY_MODULE);
const [root, phase, dir] = process.argv.slice(2);
const launches = Number(fs.readFileSync(path.join(dir, 'launches'), 'utf8').trim().split('\n').at(-1));
const fx = [];
const tree = measure(Number(root), '/proc', pid => {
    if (fs.realpathSync('/proc/' + pid + '/exe') === fs.realpathSync(process.env.FX_BIN)) fx.push(pid);
});
assert.deepEqual(fx, [launches]);
for (const bin of [process.env.ELPIS_NATIVE_BIN, process.env.FX_BIN])
    assert.ok(tree.byProcessKiB[path.basename(bin)] > 0);
console.log('FX memory', phase, JSON.stringify(tree));
if (tree.mib > 115) fs.appendFileSync(path.join(dir, 'over'), phase + ' exceeds 115 MiB\n');
NODE
}

saved() {
    [[ -s $state ]] && jq -e "$1" "$state" >/dev/null
}

peer_step() {
    local step=$1
    await test -e "$scratch/requested-$step"
    # Some tools do not ask. Each Gateway round can approve at most one visible request.
    local heading="Send a message"
    if [[ $step == read-* ]]; then heading="Check the inbox"; fi
    step_ready() { [[ -e $scratch/verified-$step ]] || visible "$heading"; }
    await step_ready
    if [[ ! -e $scratch/verified-$step ]]; then
        cp "$scratch/frame.png" "frames/fx-allow-$step.png"
        xdotool key ctrl+shift+y
        await test -e "$scratch/verified-$step"
    fi
    echo "Verified peer tool result $step"
}

peer_turn() {
    local index=$1 prompt=$2 reply=$3 step
    shift 3
    await saved ".selected == $index"
    xdotool type --delay 35 "$prompt"
    await saved ".chats[$index].draft == \"$prompt\""
    xdotool key Return
    for step in "$@"; do peer_step "$step"; done
    await saved ".chats[$index] | .busy == false and .pending == null and (.thread | length > 0)"
    capture "$step" "$reply"
}

map_overview() {
    visible 'Agent map' && ! grep -Fiq -e 'Do both examples pass?' -e 'The second needs sample.csv.' "$scratch/screen"
}

check_map() {
    local frame=$1
    xdotool key ctrl+shift+m
    await map_overview
    cp "$scratch/frame.png" "frames/fx-$frame-map.png"
    xdotool mousemove --window "$window" 682 196 click 1
    capture "$frame-path" 'Do both examples pass?' 'The second needs sample.csv.'
    xdotool key Escape
    await map_overview
    xdotool key ctrl+8
    await visible 'Answer delivered'
}

start_app
capture ready Connected
replies=('Summer flowers' 'Autumn leaves' 'Winter snow' 'Spring rain' 'Morning sunshine')
for n in 0 1 2 3 4; do
    if (( n )); then xdotool key ctrl+n; fi
    await saved ".selected == $n and (.chats | length) == $((n+1))"
    xdotool type --delay 30 "garden $n"
    await saved ".chats[$n].draft == \"garden $n\""
    xdotool key Return
    await test -f "$scratch/done-$n"
    await saved ".chats[$n] | .busy == false and .pending == null and (.thread | length > 0)"
    if (( n == 0 )); then sample one-chat; fi
    if (( n == 4 )); then sample five-chats; fi
    capture "chat-$n" "${replies[n]}"
done
saved '([.chats[].thread] | unique | length) == 5'
if [[ ${FX_CHECK_RECOVERY:-1} == 1 ]]; then
    sleep 18
    sample settled
fi

xdotool key ctrl+1
await visible "${replies[0]}"
xdotool type --delay 30 'another season'
await saved '.selected == 0 and .chats[0].draft == "another season"'
quit_app
start_app
capture restored-first "${replies[0]}" 'another season'
xdotool key ctrl+5
capture restored-fifth "${replies[4]}"
await saved '.selected == 4 and .chats[0].draft == "another season" and .chats[4].draft == ""'
if [[ ${FX_CHECK_RECOVERY:-1} == 1 ]]; then
    # Return to a loaded but inactive session. A follow-up must stay in the old history.
    xdotool key ctrl+3
    await visible "${replies[2]}"
    xdotool key ctrl+5
    await visible "${replies[4]}"
    xdotool type --delay 35 'continue season'
    await saved '.chats[4].draft == "continue season"'
    xdotool key Return
    await test -e "$scratch/continued"
    capture continued 'New growth'
    xdotool type --delay 35 'hold season'
    await saved '.chats[4].draft == "hold season"'
    xdotool key Return
    await test -e "$scratch/held"
    xdotool key ctrl+n
    await saved '.selected == 5'
    xdotool type --delay 35 'queued season'
    await saved '.chats[5].draft == "queued season"'
    xdotool key Return
    await saved '.chats[4].busy and .chats[5].busy'
    await visible 'Waiting for FX'
    [[ ! -f $scratch/released ]]
    xdotool key ctrl+5
    await saved '.selected == 4'
    xdotool key Escape
    await test -e "$scratch/released"
    await saved '.chats[4].busy == false and .chats[5].busy == false'
    capture stopped 'Reply stopped'
    xdotool key ctrl+6
    capture queued 'Queue delivered'
    xdotool windowsize --sync "$window" 680 480
    capture compact 'Queue delivered'
    xdotool windowsize --sync "$window" 1100 760
    quit_app
    [[ $(wc -l <"$scratch/launches") == 2 && ! -e $scratch/draft-leaked ]]

    # Require the native Ask setting for pairing and recovery. No permission override.
    touch "$scratch/ask"
    start_app
    xdotool windowsize "$window" 1100 760
    await visible 'Queue delivered'
    xdotool key ctrl+shift+p
    await saved '.selected == 6 and (.chats | length) == 8 and
        [.chats[6,7].id] == ["chat-7","chat-8"] and
        all(.chats[6,7]; .thread == null and .draft == "" and .pending == null and .busy == false)'
    peer_turn 6 'Review examples' 'Question delivered' send-question
    xdotool key ctrl+8
    peer_turn 7 'Check files' 'Answer delivered' read-question send-answer
    xdotool key ctrl+7
    await visible 'Question delivered'
    peer_turn 6 'Read answer' 'Review finished' read-answer
    saved '([.chats[].thread] | unique | length) == 8'
    xdotool key ctrl+8
    await visible 'Answer delivered'
    sample paired
    check_map pair
    quit_app
    start_app
    xdotool windowsize "$window" 1100 760
    await visible 'Answer delivered'
    check_map restored
    xdotool windowsize --sync "$window" 680 520
    xdotool key ctrl+shift+m
    await map_overview
    xdotool mousemove --window "$window" 442 196 click 1
    capture paired-compact 'Do both examples pass?' 'The second needs sample.csv.'
    quit_app
    [[ $(wc -l <"$scratch/launches") == 4 ]]
else
    quit_app
    [[ $(wc -l <"$scratch/launches") == 2 ]]
fi
[[ ! -e $scratch/draft-leaked && ! -e $scratch/unexpected-peer-tools ]]
if [[ -e $scratch/over ]]; then cat "$scratch/over" >&2; exit 1; fi
