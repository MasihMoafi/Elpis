#!/usr/bin/env bash
# Exercise the installer against an actual released Elpis and the real search server.
set -euo pipefail
export HOME="$RUNNER_TEMP/rag-home"
export ELPIS_HOME="$HOME/.elpis-next"
mkdir -p "$ELPIS_HOME"
bash scripts/install-elpis.sh
cli="$HOME/.local/bin/elpis"
export ELPIS_RELEASE_VERSION=invalid
setup() { bash scripts/install.sh --configure-rag "$cli"; }
setup
"$cli" mcp get rag --json | jq -e '.enabled and .transport.args == ["mcp"]'
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}' |
  timeout 45 "$HOME/.local/bin/rag" mcp | jq -e '.result.tools | length > 0'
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
