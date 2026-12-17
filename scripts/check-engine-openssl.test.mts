import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { createTestTempDir, removeTestTempDir } from '../tools/elpis-claude/test/temp-root.mts';

test('TLS smoke check requires HTTP authentication and a real unknown-authority alert from both transports', t => {
  const root = createTestTempDir(path.join(tmpdir(), 'elpis-tls-output-'));
  t.after(() => removeTestTempDir(root));
  for (const [mode, accepted] of [
    ['reject', true],
    ['session-id-only', false],
    ['exit-before-handshake', false],
    ['disconnect', false],
    ['trust-websocket', false],
    ['trust-https', false],
  ] as const) {
    const engine = path.join(root, mode);
    writeFileSync(engine, `#!/usr/bin/python3
import re, socket, ssl, sys, time
mode = "${mode}"
args = " ".join(sys.argv)
port = re.search(r"https://127[.]0[.]0[.]1:([0-9]+)/v1", args)
if not port:
    print("session id: 01a1e2a1-2b0e-73b3-818a-3c1ddf4017da")
    if mode != "session-id-only":
        print("ERROR: unexpected status 401 Unauthorized")
    sys.exit(1)
if mode == "exit-before-handshake":
    sys.exit("Failed to load CA certificates: no certificates found in PEM file")
transport = "https" if "model_provider=tlscheck" in args else "websocket"
context = ssl.create_default_context()
if mode == "trust-" + transport:
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE
with socket.create_connection(("127.0.0.1", int(port[1]))) as peer:
    if mode == "disconnect":
        sys.exit("TLSV1_ALERT_UNKNOWN_CA")  # Only the peer can prove rejection.
    try:
        context.wrap_socket(peer, server_hostname="127.0.0.1")
    except ssl.SSLCertVerificationError:
        time.sleep(60)  # A retry delay must not hold up the check.
`, { mode: 0o755 });
    const result = spawnSync('bash', ['scripts/check-engine-openssl.sh', '--tls', engine, mode], {
      encoding: 'utf8',
      timeout: 15_000,
    });
    assert.ifError(result.error);
    assert.equal(result.status === 0, accepted, `${mode}\n${result.stdout}\n${result.stderr}`);
    if (accepted) assert.equal(result.stdout.match(/TLSV1_ALERT_UNKNOWN_CA/g)?.length, 2);
  }
});
