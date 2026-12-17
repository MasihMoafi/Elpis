#!/usr/bin/env bash
# check-engine-openssl.sh DIR: the shipped engine carries its own OpenSSL and still speaks TLS.
#   DIR holds elpis (or codex), codex-code-mode-host and bwrap, as the release build leaves them.
# 1. No shipped binary may need a system libssl or libcrypto: Arch moved to OpenSSL 4, dropped libssl.so.3,
#    and v0.5.1 and v0.5.2 did not start there (12 Nov).
# 2. One HTTPS request from the engine to api.openai.com with a made-up key must end in an HTTP answer (401),
#    on this machine and in an archlinux:latest container: the built-in OpenSSL must find the system's
#    certificates. Each transport must also reject a self-signed loopback certificate.
#   check-engine-openssl.sh --tls ENGINE   only part 2, on this machine (the container runs this)
#   ELPIS_TLS_ARCH=0                       skip the Arch container (no Docker)
set -euo pipefail

answer='(^|[[:space:]:])401([[:space:]]|$)|Unauthorized|invalid_api_key|Incorrect API key'
# The built-in provider tries a WebSocket first (rustls) and falls back to HTTPS. A provider without WebSockets
# sends its request over HTTPS only, through the built-in OpenSSL (native-tls), which is what this check is for.
api_url=https://api.openai.com/v1
https_only=(-c model_provider=tlscheck
  -c 'model_providers.tlscheck={name="TLS check",base_url="'"$api_url"'",env_key="CODEX_API_KEY",wire_api="responses"}')
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
tls_request() { # tls_request ENGINE: the engine's output for one model request
  local engine=$1 home; home=$(mktemp -d "$scratch/home.XXXXXX")
  env -i PATH=/usr/bin:/bin HOME="$home" ELPIS_HOME="$home/.elpis-next" CODEX_API_KEY=sk-elpis-tls-check-not-a-key \
    timeout -k 2 60 "$engine" exec --skip-git-repo-check -C "$home" ${transport[@]+"${transport[@]}"} 'Reply with OK.' </dev/null 2>&1 || true
}
tls_check() { # tls_check ENGINE LABEL: both transports
  local ws http failed=0
  tls_check_one "$1" "$2 (WebSocket, then HTTPS)" & ws=$!
  tls_check_one "$1" "$2 (HTTPS only, built-in OpenSSL)" "${https_only[@]}" & http=$!
  wait "$ws" || failed=1
  wait "$http" || failed=1
  return "$failed"
}
tls_check_one() { # tls_check_one ENGINE LABEL [provider arguments...]
  local out home
  local -a transport=("${@:3}")
  out=$(tls_request "$1")
  echo "$2: $(grep -Eo "$answer|[^ ]*(certificate|handshake)[^.]*" <<<"$out" | head -n 2 | tr '\n' ' ')"
  grep -Eq "$answer" <<<"$out" || { echo "FAIL: no HTTP answer on $2" >&2; tail -n 20 <<<"$out" >&2; return 1; }
  # An empty CA file can trigger a fallback to system roots. Instead, require the
  # peer to receive the actual unknown-CA alert, then stop before the engine retries.
  home=$(mktemp -d "$scratch/control.XXXXXX")
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 1 \
    -subj /CN=127.0.0.1 -addext subjectAltName=IP:127.0.0.1 -addext basicConstraints=CA:FALSE \
    -keyout "$home/key" -out "$home/cert"
  # Installing Python on Arch can pull in the very libssl.so.3 we must test without.
  # Wait for s_server to confirm the bind before starting the engine. Retry collisions.
  local server child port url attempt tick
  for attempt in {1..5}; do
    port=$((20000 + RANDOM))
    : > "$home/server.log"
    timeout -k 2 30 openssl s_server -accept "127.0.0.1:$port" -cert "$home/cert" -key "$home/key" \
      -www -state -naccept 1 >"$home/server.log" 2>&1 & server=$!
    for tick in {1..100}; do
      if grep -q '^ACCEPT' "$home/server.log"; then break 2; fi
      kill -0 "$server" 2>/dev/null || break
      sleep 0.05
    done
    kill "$server" 2>/dev/null || true
    wait "$server" || true
    if ((attempt == 5)) || ! grep -qi 'address already in use' "$home/server.log"; then
      echo "FAIL: cannot start certificate control for $2" >&2
      cat "$home/server.log" >&2
      return 1
    fi
  done

  url="https://127.0.0.1:$port/v1"
  if ((${#transport[@]})); then
    transport=("${transport[@]//"$api_url"/$url}")
  else
    transport=(-c "openai_base_url=$url")
  fi
  env -i PATH=/usr/bin:/bin HOME="$home" ELPIS_HOME="$home/.elpis-next" CODEX_API_KEY=sk-elpis-tls-check-not-a-key \
    "$1" exec --skip-git-repo-check -C "$home" "${transport[@]}" 'Reply with OK.' </dev/null >"$home/client.log" 2>&1 & child=$!
  while kill -0 "$server" 2>/dev/null && kill -0 "$child" 2>/dev/null; do
    sleep 0.05
  done
  # The client can exit immediately after sending its alert. Give the peer time to log it.
  for tick in {1..20}; do
    kill -0 "$server" 2>/dev/null || break
    sleep 0.05
  done
  kill -KILL "$child" 2>/dev/null || true
  kill "$server" 2>/dev/null || true
  wait "$child" "$server" 2>/dev/null || true
  if ! grep -qi 'alert read:fatal:unknown ca' "$home/server.log"; then
    echo "FAIL: $2 did not reject the self-signed certificate with an unknown-CA alert" >&2
    tail -n 20 "$home/server.log" "$home/client.log" >&2
    return 1
  fi
  echo "$2 rejected the untrusted certificate: TLSV1_ALERT_UNKNOWN_CA"
}

if [[ ${1:-} == --tls ]]; then tls_check "$2" "$3"; exit; fi

dir=$(cd "$1" && pwd)
engine=$dir/elpis; [[ -x $engine ]] || engine=$dir/codex
bwrap=$dir/bwrap; [[ -x $bwrap ]] || bwrap=$dir/codex-resources/bwrap
failed=0
for file in "$engine" "$dir/codex-code-mode-host" "$bwrap"; do
  needed=$(objdump -p "$file" | awk '/NEEDED/ {print $2}' | tr '\n' ' ')
  echo "$(basename "$file") needs: $needed"
  if grep -Eq '(^| )lib(ssl|crypto)\.' <<<"$needed"; then echo "FAIL: $file needs a system OpenSSL" >&2; failed=1; fi
done
((failed == 0)) || exit 1

tls_check "$engine" "$(. /etc/os-release && echo "$PRETTY_NAME")"
if [[ ${ELPIS_TLS_ARCH:-1} != 0 ]]; then
  script=$(cd "$(dirname "$0")" && pwd)/$(basename "$0")
  docker run --rm -v "$dir:/e:ro" -v "$script:/check.sh:ro" archlinux:latest \
    bash -c "pacman -Syu --noconfirm --needed openssl >/dev/null && pacman -Q openssl && ! ls /usr/lib/libssl.so.3 2>/dev/null \
      && /e/$(basename "$engine") --version && bash /check.sh --tls /e/$(basename "$engine") 'Arch'"
fi
echo "OK: no shipped binary needs a system OpenSSL, and TLS answers"
