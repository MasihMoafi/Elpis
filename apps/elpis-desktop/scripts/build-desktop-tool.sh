#!/usr/bin/env bash
# Build the isolated Linux transport with the same tool definitions as the desktop.
set -euo pipefail
cd "$(dirname "$0")/.."
export ELPIS_TOOL_CATALOG="$PWD/native-tools/target/tools.json"
mkdir -p native-tools/target bridge/resources
TZ=UTC node --input-type=module > "$ELPIS_TOOL_CATALOG" <<'JS'
import { tools as browser } from './bridge/browser-mcp.mts';
import { tools as schedule } from './bridge/schedule-mcp.mts';
// The desktop supplies the localized description when it starts the helper.
for (const tool of schedule) {
  const rule = tool.inputSchema.properties.rule;
  if (rule) delete rule.description;
}
console.log(JSON.stringify({browser, schedule}));
JS
cargo build --manifest-path native-tools/Cargo.toml --release --locked
install -m 755 native-tools/target/release/elpis-desktop-tool bridge/resources/elpis-desktop-tool
TZ=Pacific/Honolulu ELPIS_TEST_NATIVE_TOOLS=1 node --test bridge/browser-mcp.test.mts
