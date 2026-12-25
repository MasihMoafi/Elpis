import type { fixture as Fixture } from './parity-fixture.cts';
import type { Page } from 'playwright-core';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { fixture }: { fixture: typeof Fixture } = require('./parity-fixture.cts');

test('expanded tools put findings and failures first and keep the original result available', async () => {
  const raw = JSON.stringify({ message: 'Two matches', results: [{ title: 'Bridge' }, { title: 'Spans' }], detail: 'Stored separately' });
  const log = ['Checking', ...Array.from({ length: 80 }, (_, i) => 'File ' + i), 'Last line'].join('\n');
  const common = { type: 'mcpToolCall', server: 'library', tool: 'search', arguments: { query: 'Span' } };
  const f = await fixture({ chat: [['t1', 'Search', 'Done', [
    { ...common, id: 'm1', status: 'completed', result: { content: [{ type: 'text', text: raw }] } },
    { ...common, id: 'm2', status: 'failed', error: { message: 'Collection unavailable' } },
    { id: 'c1', type: 'commandExecution', command: 'npm run verify', status: 'failed', exitCode: 1,
      commandActions: [{ type: 'unknown', command: 'npm run verify' }], aggregatedOutput: log },
  ]]] });
  const page = f.page as unknown as Page;
  try {
    await f.open('chat-a');
    await page.locator('.worked-for > summary').click();
    await page.locator('.activity-group > summary').click();
    const steps = page.locator('.step > summary');
    await steps.nth(2).waitFor();
    for (const header of await steps.all()) {
      if (!await header.evaluate(el => el.parentElement!.hasAttribute('open'))) await header.click();
    }
    const cards = page.locator('.step-card');
    await cards.nth(2).waitFor();
    assert.match(await cards.first().innerText(), /Two matches[^]*Bridge[^]*Spans[^]*Full result[^]*Input/);
    assert.doesNotMatch(await cards.first().innerText(), /Stored separately/);
    assert.match(await cards.nth(1).innerText(), /^Collection unavailable[^]*Input/);
    assert.match(await steps.last().innerText(), /failed · exit 1/i);
    assert.match(await cards.last().innerText(), /^Checking[^]*Last line/);
    await steps.last().click();
    assert.match(await steps.last().innerText(), /failed · exit 1/i);
    await steps.last().click();
    assert.doesNotMatch(await cards.last().innerText(), /File 10/);
    for (const [card, expected] of [[cards.first(), raw], [cards.last(), log]] as const) {
      await card.getByText('Full result', { exact: true }).click();
      const full = card.locator('.step-input[open] .step-output');
      await full.waitFor();
      assert.equal(await full.textContent(), expected);
      if (expected === log) {
        const metrics = await full.evaluate(el => ({
          overflow: el.scrollHeight - el.clientHeight,
          position: el.scrollTop,
        }));
        assert.ok(metrics.overflow > 0, 'long output needs its own scrollbar');
        assert.ok(Math.abs(metrics.overflow - metrics.position) <= 2, 'opens on the final line');
      }
    }
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a command opens the first existing brace alternative and never its suffix', async () => {
  const pattern = '/tmp/{p/{one,two},.local}/skills/sharpen/SKILL.md';
  const command = 'ls ' + pattern + ' 2>/dev/null';
  const folder = '/tmp/p/two/skills/sharpen';
  const reads: string[] = [];
  const f = await fixture({ chat: [['t1', 'Find skill', 'Done', [
    { id: 'c1', type: 'commandExecution', command, status: 'completed', exitCode: 0,
      commandActions: [{ type: 'unknown', command }], aggregatedOutput: '/tmp/{a,b}/missing/file.md /tmp/simple/file.md:2' },
  ]]], routes: {
    '/api/files/dir': (_, url) => ({ data: url.searchParams.get('cwd') === folder ? [{ name: 'SKILL.md', dir: false }] : [] }),
    '/api/file': (_, url) => {
      reads.push(url.searchParams.get('cwd') + '/' + url.searchParams.get('path'));
      const content = url.searchParams.get('path') === 'SKILL.md' ? '# Skill instructions' : 'first\nsecond';
      return { content, size: content.length, mtimeMs: 1 };
    },
  } });
  const page = f.page as unknown as Page;
  try {
    await f.open('chat-a');
    await page.locator('.worked-for > summary').click();
    await page.locator('.activity-group > summary').click();
    const script = page.locator('.step-script');
    assert.equal(await script.textContent(), command);
    assert.equal(await script.getByRole('button', { name: '/sharpen/SKILL.md', exact: true }).count(), 0);
    const output = page.locator('.step-output');
    await output.getByRole('button', { name: '/tmp/{a,b}/missing/file.md' }).click();
    await output.getByRole('alert').waitFor();
    assert.deepEqual(reads, []);
    await script.getByRole('button', { name: pattern, exact: true }).press('Enter');
    const skill = page.getByRole('article', { name: 'Preview of ' + folder + '/SKILL.md', exact: true });
    await skill.getByRole('heading', { name: 'Skill instructions', exact: true }).waitFor();
    assert.deepEqual(reads, [folder + '/SKILL.md']);
    await output.getByRole('button', { name: '/tmp/simple/file.md:2' }).click();
    await page.getByRole('textbox', { name: 'Contents of /tmp/simple/file.md' }).waitFor();
    assert.equal(await page.locator('.fe-line.hit').innerText(), 'second');
  } finally { await f.close(); }
});
