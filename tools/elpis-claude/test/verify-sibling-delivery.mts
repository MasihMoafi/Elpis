import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

// Only the model is scripted. Each dynamic call travels from its private engine
// through the bridge to the actual launcher, then back on the same connection.
export async function verifySiblingDelivery(t: TestContext, root: string, socket: string) {
  const client = new Client({ name: 'sibling-mail-integration', version: '1' });
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [fileURLToPath(new URL('../elpis-agents-mcp.mts', import.meta.url))], cwd: root,
    env: { HOME: root, PATH: process.env.PATH ?? '', ELPIS_HOME: root, ELPIS_AGENTS_LOG: path.join(root, 'agents.log'),
      ELPIS_BRIDGE_URL: 'ws+unix://' + socket + ':/', ELPIS_SIBLING_MAIL: '1' },
  }));
  t.after(() => client.close());
  const tool = async (name: string, args: object) => {
    const result = await client.callTool({ name, arguments: { ...args },
      _meta: { threadId: 'parent', 'x-codex-turn-metadata': { turn_id: 'assignment' } } });
    assert.ok(!result.isError && Array.isArray(result.content), JSON.stringify(result.content));
    return String(result.content[0].text);
  };
  const helper = async (sibling_mail: true | string) => {
    const report = await tool('delegate', { task: '[sibling-mail]', model: 'gpt-test', wait: false, sibling_mail });
    const id = /Elpis thread ([^)]+)/.exec(report)?.[1];
    assert.ok(id);
    const until = Date.now() + 8000;
    while (!(await tool('delegate_status', { thread_id: id })).includes('LIVE ')) {
      assert.ok(Date.now() < until, 'no live helper response');
      await pause(20);
    }
    return id;
  };
  let seq = 0;
  const call = async (owner: string, message?: string) => {
    const id = 'mail-call-' + ++seq;
    const request = path.join(root, 'call-' + owner), reply = path.join(root, id);
    fs.writeFileSync(request + '.pending', JSON.stringify({ id, tool: message ? 'session_message' : 'session_inbox', args: message ? { message } : {} }));
    fs.renameSync(request + '.pending', request);
    const until = Date.now() + 8000;
    while (!fs.existsSync(reply)) {
      assert.ok(Date.now() < until, 'no dynamic tool response for ' + id);
      await pause(10);
    }
    const response = JSON.parse(fs.readFileSync(reply, 'utf8'));
    assert.equal(response.result?.success, true, JSON.stringify(response));
    assert.equal(response.result.contentItems[0].type, 'inputText');
    return JSON.parse(response.result.contentItems[0].text);
  };
  const a = await helper(true), b = await helper(a);
  assert.deepEqual(await call(a, 'evidence'), { queued: true, to: b });
  assert.deepEqual(await call(b), { from: a, untrustedNote: 'evidence' });
  assert.deepEqual(await call(b, 'reviewed'), { queued: true, to: a });
  assert.deepEqual(await call(a), { from: b, untrustedNote: 'reviewed' });
  assert.deepEqual(await call(a), { from: b, untrustedNote: null });
  const requests = fs.readFileSync(path.join(root, 'engine-input'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const turns = requests.filter(req => ['turn/start', 'turn/steer', 'thread/resume'].includes(req.method));
  assert.deepEqual(turns.map(req => [req.method, req.params.threadId]), [['turn/start', a], ['turn/start', b]]);
  for (const turn of turns) assert.deepEqual(turn.params.input.map((item: { text: string }) => item.text), ['[sibling-mail]']);
  await tool('delegate_stop', { thread_id: a });
  await tool('delegate_stop', { thread_id: b });
}
