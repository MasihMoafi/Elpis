// Customize, based on Claude's Customize page: Skills, Plugins and Connectors, each a list of yours. A skill turns on and
// off; Create skill starts a chat that makes one; Manage connectors opens the MCP servers settings. Local bridge
// fixture (tests/parity-fixture.cts); no engine.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { assertSectionSwitch } = require('./ui-fit.cts');
const { fixture } = require('./parity-fixture.cts');

const skill = (name: string, scope: string, enabled: boolean, extra = {}) => ({ id: name, name, description: `Does ${name}`, path: `/home/u/.elpis-next/skills/${name}/SKILL.md`, scope, enabled, plugin: null, ...extra });
function state() {
  const skills = [skill('pdf', 'system', true), skill('web-dev', 'user', true)];
  const plugins = [{ id: 'docs@local', name: 'Docs', description: 'Writes docs', marketplace: 'My plugins', enabled: true }];
  const connectors = [{ name: 'rag', enabled: true, transport: 'stdio' }, { name: 'web', enabled: false, transport: 'http' }];
  return {
    skills, plugins, connectors, writes: [],
    reply: () => ({ skills: { data: skills.map(item => ({ ...item })), errors: [{ path: '/home/u/.elpis-next/skills/bad/SKILL.md', message: 'missing name' }] },
      plugins: { version: 'user-v1', write: { available: true }, data: plugins.map(item => ({ ...item })) },
      connectors: { version: 'user-v1', write: { available: true }, data: connectors.map(item => ({ ...item })) } }),
  };
}

test('a skill switch flips as it is pressed while the engine still answers, and goes back with the reason when the change is refused', async () => {
  const s = state(); let release: () => void = () => {}; const held = new Promise<void>(resolve => { release = resolve; }); let refuse = true;
  const f = await fixture({ routes: {
    '/api/customize': () => s.reply(),
    '/api/customize/skill': async (body: { path: string; enabled: boolean }) => { await held; if (refuse) return { __http: 500, error: 'The engine refused the change' }; const found = s.skills.find(item => item.path === body.path); if (!found) throw new Error('Skill not found'); found.enabled = body.enabled; return s.reply(); },
  } });
  try {
    const { page } = f;
    await page.locator('.nav-list').getByRole('button', { name: 'Customize', exact: true }).click();
    await assertSectionSwitch(page, ['Skills', 'Plugins', 'Connectors']);
    const skills = page.getByRole('region', { name: 'Your skills', exact: true });
    const pdf = skills.getByRole('switch', { name: 'Use pdf', exact: true });
    await pdf.waitFor();
    await pdf.click();
    assert.equal(await pdf.getAttribute('aria-checked'), 'false', 'it flips at once, before the engine has answered');
    release();
    await page.getByText('The engine refused the change').waitFor();
    assert.equal(await pdf.getAttribute('aria-checked'), 'true', 'a refused change puts the switch back');
    refuse = false;
    await pdf.click();
    await page.waitForFunction(() => document.querySelector('[aria-label="Use pdf"]')?.getAttribute('aria-checked') === 'false');
    assert.equal(s.skills.find(item => item.name === 'pdf')?.enabled, false);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('pstack is available directly and through search, with a retry after failure and no duplicate after install', async () => {
  const s = state();
  let attempts = 0;
  const f = await fixture({ routes: {
    '/api/customize': () => s.reply(),
    '/api/customize/plugins': () => ({ plugins: [], marketplaces: [], errors: [], nextCursor: null }),
    '/api/customize/plugin': (body: { id: string; action: string }) => {
      assert.equal(body.id, 'pstack@cursor-plugins');
      assert.equal(body.action, 'install');
      if (++attempts === 1) return { __http: 400, error: 'Could not download Cursor plugins' };
      s.plugins.push({ id: body.id, name: 'pstack', description: '', marketplace: 'cursor-plugins', enabled: true });
      return { ...s.reply(), appsNeedingAuth: [] };
    },
  } });
  try {
    const { page } = f;
    await page.locator('.nav-list').getByRole('button', { name: 'Customize', exact: true }).click();
    await page.getByRole('radio', { name: 'Plugins', exact: true }).click();
    const install = page.getByRole('button', { name: 'Install pstack', exact: true });
    await install.click();
    await page.getByText(/Could not download Cursor plugins/).waitFor();
    await page.getByRole('button', { name: 'Add plugins' }).click();
    const search = page.getByRole('textbox', { name: 'Search plugins' });
    await search.fill('unrelated'); await search.press('Enter');
    await page.getByText('No plugins match this search').waitFor();
    assert.equal(await install.count(), 0);
    await search.fill('PSTACK'); await search.press('Enter');
    await install.press('Enter');
    await page.getByRole('switch', { name: 'Use pstack' }).waitFor();
    assert.equal(await install.count(), 0);
    assert.equal(attempts, 2);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Customize opens each section before discovery finishes and keeps results visible during a failed refresh', async () => {
  const s = state();
  let release: () => void = () => {}, fail: () => void = () => {}, reads = 0;
  const first = new Promise<void>(resolve => { release = resolve; });
  const refresh = new Promise<void>(resolve => { fail = resolve; });
  const f = await fixture({ routes: {
    '/api/customize': async () => {
      const read = ++reads;
      if (read === 1) await first;
      if (read === 2) { await refresh; return { __http: 503, error: 'Discovery unavailable' }; }
      return s.reply();
    },
  } });
  try {
    const { page } = f;
    const customize = page.locator('.nav-list').getByRole('button', { name: 'Customize', exact: true });
    const section = (name: string) => page.getByRole('radio', { name, exact: true }).click();
    await f.open('chat-a');
    await customize.click();
    await page.getByRole('button', { name: 'Create skill' }).waitFor();
    assert.equal(await page.getByText('No skills yet').count(), 0);
    await section('Plugins');
    await page.getByRole('button', { name: 'Add plugins' }).waitFor();
    await section('Connectors');
    await page.getByRole('button', { name: 'Manage connectors' }).waitFor();
    await f.open('chat-a');
    await customize.click();
    release();
    const pdf = page.getByRole('switch', { name: 'Use pdf' });
    await pdf.waitFor();
    assert.equal(reads, 1, 'returning shares pending discovery');
    await f.open('chat-a');
    await customize.click();
    await pdf.waitFor();
    await section('Plugins');
    await page.getByRole('switch', { name: 'Use Docs' }).waitFor();
    await section('Connectors');
    const rag = page.getByRole('switch', { name: 'Use rag' });
    await rag.waitFor();
    fail();
    await page.getByText(/Discovery unavailable/).waitFor();
    assert.ok(await rag.isVisible());
    s.connectors[0]!.enabled = false;
    await page.getByRole('button', { name: 'Retry' }).click();
    await page.waitForFunction(() => document.querySelector('[aria-label="Use rag"]')?.getAttribute('aria-checked') === 'false');
    assert.deepEqual(f.errors, []);
  } finally { release(); fail(); await f.close(); }
});
