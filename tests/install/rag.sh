#!/usr/bin/env bash
# Exercise the installer against an actual released Elpis and the real search server.
set -euo pipefail
export HOME="$RUNNER_TEMP/rag-home"
export ELPIS_HOME="$HOME/.elpis-next"
mkdir -p "$ELPIS_HOME"
bash scripts/install-elpis.sh
cli="$HOME/.local/bin/elpis"
setup() { bash scripts/install.sh --configure-rag "$cli"; }
setup
"$cli" mcp get rag --json | jq -e '.enabled and .transport.args == ["mcp"]'
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"Elpis","version":"1"}}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' |
  timeout 45 "$HOME/.local/bin/rag" mcp | jq -e 'select(.id == 2) | any(.result.tools[]; .name == "search_workspace")'
# A second install must work offline and leave an explicit opt-out alone.
config="$ELPIS_HOME/config.toml"
sed -i '/^enabled =/d; /^\[mcp_servers.rag\]$/a enabled = false' "$config"
export UV_OFFLINE=1
setup
"$cli" mcp get rag --json | jq -e '.enabled == false'
"$cli" mcp remove rag
"$cli" mcp add rag -- /opt/custom/search serve
setup
"$cli" mcp get rag --json | jq -e '.transport.command == "/opt/custom/search" and .transport.args == ["serve"]'
# A previous installation can have the executable but no registration.
"$cli" mcp remove rag
setup
"$cli" mcp get rag --json | jq -e --arg rag "$HOME/.local/bin/rag" '.enabled and .transport.command == $rag'
printf '[invalid\n' > "$config"
if setup; then echo 'Invalid configuration was ignored' >&2; exit 1; fi
grep -Fx '[invalid' "$config"
