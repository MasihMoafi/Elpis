// CI renderer + mock bridge: Settings keeps one standard order, its real model editor and its shortcuts.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');
const { openSettings } = require('./controls.cts');
const { controlValue } = require('./controls.cts');



// Masih, 23 Oct: the section titles "wouldn't make sense if I could just change the order"; "Don't make users change them".
test('SETTINGS: Configuration owns model edits and preserves custom model drafts across pages', async () => {
  let reject = false;
  const saving = Promise.withResolvers<void>();
  let settings = { version: 'v1', main: { model: 'sol', provider: 'openai' }, background: { model: null, provider: null },
    providers: [{ id: 'openai', displayName: 'OpenAI' }], smartPrune: { enabled: false, explicitOverride: {} },
    memory: { generate: null, use: null, extractionModel: null, consolidationModel: null }, write: { available: true } };
  const f = await fixture({ height: 1080, routes: { '/api/settings': async (body?: { main: { model?: string; provider?: string } }) => {
    if (body) await saving.promise;
    if (body && reject) return { __http: 409, error: 'Settings changed elsewhere. Reload before saving.' };
    if (body) settings = { ...settings, version: 'v2', main: { ...settings.main, ...body.main } };
    return settings;
  } } });
  try {
    await openSettings(f.page);
    await f.page.getByRole('tab', { name: 'Configuration', exact: true }).click();
    const control = f.page.getByLabel('Main model', { exact: true });
    await control.waitFor();
    const custom = f.page.getByRole('group', { name: 'Main model choices', exact: true });
    const search = f.page.getByLabel('Search settings', { exact: true });
    const advanced = f.page.locator('summary').filter({ hasText: 'Advanced configuration' });
    await advanced.waitFor();
    await search.fill('custom main model');
    const model = custom.getByRole('textbox', { name: 'Custom Main model', exact: true });
    await model.fill('my-local-model');
    await advanced.waitFor({ state: 'hidden' });
    await search.clear();
    await advanced.waitFor();
    await model.waitFor({ state: 'hidden' });
    await custom.locator('summary').click();
    assert.equal(await model.inputValue(), 'my-local-model', 'clearing search folds the editor without losing the draft');
    await f.page.getByRole('button', { name: 'Save main model', exact: true }).click();
    await f.page.getByRole('button', { name: 'Save main model', exact: true }).filter({ hasText: 'Saving' }).waitFor();
    assert.equal((await control.innerText()).trim(), 'my-local-model');
    saving.resolve();
    await f.page.getByRole('status').filter({ hasText: 'Main model saved' }).waitFor();
    assert.deepEqual(f.posts.find((post: { path: string }) => post.path === '/api/settings').body, { version: 'v1', main: { model: 'my-local-model' } });
    await f.page.reload(); await openSettings(f.page);
    await f.page.getByRole('tab', { name: 'Configuration', exact: true }).click();
    assert.equal(await controlValue(f.page.getByLabel('Main model', { exact: true })), 'my-local-model');
    reject = true;
    const choices = f.page.getByRole('group', { name: 'Main model choices', exact: true });
    await choices.locator('summary').click();
    const draft = choices.getByRole('textbox', { name: 'Custom Main model', exact: true });
    await draft.fill('keep-this-draft');
    await f.page.getByRole('tab', { name: 'General', exact: true }).click();
    await f.page.getByRole('tab', { name: 'Configuration', exact: true }).click();
    assert.equal(await draft.inputValue(), 'keep-this-draft', 'switching Settings pages preserves the model draft');
    await f.page.getByRole('button', { name: 'Save main model', exact: true }).click();
    await f.page.getByRole('alert').filter({ hasText: 'Settings changed elsewhere' }).waitFor();
    assert.equal(await draft.inputValue(), 'keep-this-draft', 'a rejected save preserves the custom model draft');
    assert.deepEqual(f.errors, []);
  } finally { saving.resolve(); await f.close(); }
});

test('Configuration shows the chosen effort during a slow save and restores the confirmed choice on refusal', async () => {
  const { settingsBody } = require('./settings-fixture.cts');
  const { chooseOption } = require('./controls.cts');
  const saving = Promise.withResolvers<void>();
  const f = await fixture({ routes: {
    '/api/settings': async (body: unknown) => {
      if (!body) return settingsBody({ options: { reasoningEffort: 'medium' } });
      await saving.promise;
      return { __http: 409, error: 'Settings changed elsewhere' };
    },
  } });
  try {
    await openSettings(f.page, 'Configuration');
    const effort = f.page.getByRole('combobox', { name: 'Default reasoning effort', exact: true });
    await chooseOption(effort, 'high');
    assert.equal(await controlValue(effort), 'high');
    assert.equal(await effort.isDisabled(), true);
    saving.resolve();
    await f.page.getByRole('alert').filter({ hasText: 'Settings changed elsewhere' }).waitFor();
    assert.equal(await controlValue(effort), 'medium');
    assert.equal(await effort.isEnabled(), true);
    assert.deepEqual(f.errors, []);
  } finally { saving.resolve(); await f.close(); }
});

test('Configuration saves the Codex system proxy choice and respects managed settings', async () => {
  const { settingsBody } = require('./settings-fixture.cts');
  const { chooseOption } = require('./controls.cts');
  let flags = { respect_system_proxy: false, system_proxy_fallback: true }, managed = false;
  const f = await fixture({ routes: {
    '/api/settings': (body?: { features: typeof flags }) => {
      if (body) flags = body.features;
      return settingsBody({ features: { available: true, data: Object.entries(flags).map(([key, enabled]) => ({
        key, enabled, reason: managed ? 'Managed policy controls this feature.' : null,
      })) } });
    },
  } });
  try {
    await openSettings(f.page);
    const tab = f.page.getByRole('tab', { name: 'Configuration', exact: true });
    await tab.click();
    const advanced = f.page.getByRole('group', { name: 'Advanced configuration', exact: true }).locator('summary');
    await advanced.click();
    const connection = f.page.getByRole('combobox', { name: 'Codex connection' });
    await connection.waitFor();
    assert.equal(await controlValue(connection), 'automatic');
    for (const mode of ['system', 'direct']) {
      await chooseOption(connection, mode);
      await f.page.getByRole('status').filter({ hasText: 'Proxy setting saved' }).waitFor();
      assert.equal(await controlValue(connection), mode);
      assert.deepEqual(f.posts.filter((post: { path: string }) => post.path === '/api/settings').at(-1).body,
        { version: 'v1', features: { respect_system_proxy: mode === 'system', system_proxy_fallback: false } });
    }
    managed = true;
    await f.page.reload();
    await openSettings(f.page);
    await tab.click(); await advanced.click(); await connection.waitFor();
    assert.equal(await controlValue(connection), 'direct');
    assert.equal(await connection.isDisabled(), true);
  } finally { await f.close(); }
});

test('Parallel subagents preserves a rejected draft, saves a helper count and returns to the engine default', async () => {
  const { settingsBody } = require('./settings-fixture.cts');
  let saved: number | null = null;
  let reject = true;
  const f = await fixture({ routes: {
    '/api/settings': (body?: { options: { subagentLimit: number | null } }) => {
      if (body && reject) return { __http: 409, error: 'Concurrent settings edit' };
      if (body) saved = body.options.subagentLimit;
      return settingsBody({ options: { subagentLimit: saved }, agents: { chatDefault: 6 } });
    },
  } });
  try {
    const field = f.page.getByRole('spinbutton', { name: 'Parallel subagents' });
    const save = f.page.getByRole('button', { name: 'Save subagent limit' });
    const open = async () => {
      await openSettings(f.page);
      await f.page.getByRole('tab', { name: 'Configuration', exact: true }).click();
      await field.waitFor();
    };
    await open();
    assert.equal(await field.inputValue(), '');
    assert.equal(await field.getAttribute('placeholder'), '6');
    await field.fill('0');
    assert.equal(await save.isDisabled(), true);
    await field.fill('9');
    await save.click();
    await f.page.getByRole('alert').filter({ hasText: 'Concurrent settings edit' }).waitFor();
    assert.equal(await field.inputValue(), '9');
    reject = false;
    await field.press('Enter');
    await f.page.getByText('Saved. Running helpers can finish.', { exact: false }).first().waitFor();
    assert.equal(saved, 9);
    await f.page.reload();
    await open();
    assert.equal(await field.inputValue(), '9');
    const group = f.page.locator('.settings-group').filter({ has: field });
    await group.getByRole('button', { name: 'Use default (6)', exact: true }).click();
    await f.page.getByText('Saved. Running helpers can finish.', { exact: false }).first().waitFor();
    assert.equal(saved, null);
    assert.equal(await field.inputValue(), '');
  } finally { await f.close(); }
});
