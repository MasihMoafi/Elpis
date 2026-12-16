// Automations (6 Nov): the page creates a task through the app's service, Run now sends its instruction, and its run
// opens the chat it ran in.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loveSpotFixture } = require('./love-spot-fixture.cts');

const { openBoardTools } = require('./controls.cts');
const { assertReachable, assertUiFit } = require('./ui-fit.cts');

test('scheduling puts timing and actions in sight, explains missing days and returns to the list on cancel', async () => {
  const f = await loveSpotFixture({ automations: true, colorScheme: 'dark' });
  try {
    const { page } = f;
    await page.setViewportSize({ width: 900, height: 680 });
    const edge = page.getByRole('separator', { name: 'Resize sidebar', exact: true });
    for (let i = 0; i < 4; i++) await edge.press('ArrowRight');
    assert.ok(Number(await edge.getAttribute('aria-valuenow')) >= 320, 'wide sidebar');
    await page.locator('.nav-list').getByRole('button', { name: 'Schedule', exact: true }).click();
    assert.equal(await page.getByRole('radio', { name: 'Scheduled', exact: true }).getAttribute('aria-checked'), 'true');
    await page.getByText('No automations yet', { exact: true }).waitFor();
    await require('./controls.cts').captureReview(page, 'schedule-shortcut');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const newTask = button('New automation'), create = button('Create');
    await newTask.click();
    const title = page.getByLabel('Automation name', { exact: true });
    await title.waitFor();
    assert.ok(await title.evaluate((el: HTMLElement) => el === document.activeElement));
    assert.equal(await create.isEnabled(), false);
    await page.keyboard.type('Weekly check');
    await page.keyboard.press('Tab');
    await page.keyboard.type('Check the last build');
    const repeat = page.getByRole('combobox', { name: 'Repeat', exact: true });
    assert.equal(await create.isEnabled(), true);
    for (const control of [repeat, button('Date'), button('Time'), button('Cancel'), create]) {
      await assertReachable(control, 'new task at 900 by 680');
    }
    await repeat.click();
    await page.getByRole('option', { name: 'Weekly', exact: true }).click();
    const day = page.getByRole('button', { name: /^Weekday /, pressed: true });
    await day.click();
    assert.equal(await create.isEnabled(), false);
    await page.getByText('Choose at least one weekday.', { exact: true }).waitFor();
    await page.getByRole('button', { name: /^Weekday / }).first().click();
    assert.equal(await create.isEnabled(), true);

    await repeat.click();
    await page.getByRole('option', { name: 'Every N minutes', exact: true }).click();
    const interval = page.getByRole('spinbutton', { name: 'Interval', exact: true });
    await interval.fill('9999');
    const fieldWidth = await interval.evaluate((el: HTMLElement) => el.clientWidth);
    await page.setViewportSize({ width: 300, height: 980 });
    await interval.scrollIntoViewIfNeeded();
    const timing = page.getByRole('region', { name: 'Run time', exact: true });
    assert.ok(await timing.evaluate((el: HTMLElement) => el.scrollWidth <= el.clientWidth + 1),
      'a four-digit interval and its label fit without horizontal scrolling');
    assert.equal(await interval.evaluate((el: HTMLElement) => el.clientWidth), fieldWidth, 'all four digits keep their space');
    await button('Decrease interval').click();
    assert.equal(await interval.inputValue(), '9998');
    await page.setViewportSize({ width: 900, height: 680 });
    await button('Cancel').click();
    await page.getByText('No automations yet', { exact: true }).waitFor();
    assert.ok(await newTask.evaluate((el: HTMLElement) => el === document.activeElement));
    await page.locator('.nav-list').getByRole('button', { name: 'Workflows', exact: true }).click();
    await page.getByRole('radio', { name: 'Board', exact: true, checked: true }).waitFor();
    await page.getByRole('textbox', { name: 'Workflow request', exact: true }).waitFor();
    assert.equal(f.turns.length, 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('delete is available from the row for active and paused automations, and cancel keeps the task', async () => {
  const f = await loveSpotFixture({ automations: true });
  try {
    const { page } = f;
    await page.locator('.nav-list').getByRole('button', { name: 'Workflows', exact: true }).click();
    await page.getByRole('radio', { name: 'Scheduled', exact: true }).click();
    async function create(name: string) {
      await page.getByRole('button', { name: 'New automation', exact: true }).click();
      await page.getByLabel('Automation name', { exact: true }).fill(name);
      await page.getByLabel('Automation instruction', { exact: true }).fill('A scheduled test');
      await page.getByRole('button', { name: 'Create', exact: true }).click();
      await page.locator('.automation').filter({ hasText: name }).waitFor();
    }
    await create('Active task');
    const active = page.locator('.automation').filter({ hasText: 'Active task' });
    await active.hover();
    await active.getByRole('button', { name: 'Delete Active task' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click();
    assert.equal(await active.count(), 1);
    await active.hover();
    await active.getByRole('button', { name: 'Delete Active task' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click();
    await active.waitFor({ state: 'detached' });

    await create('Paused task');
    const paused = page.locator('.automation').filter({ hasText: 'Paused task' });
    if (await paused.locator('.automation-summary').getAttribute('aria-expanded') === 'false') await paused.locator('.automation-summary').click();
    await paused.getByRole('button', { name: 'Pause', exact: true }).click();
    await page.getByRole('radio', { name: 'Paused', exact: true }).click();
    await paused.waitFor();
    await paused.getByRole('button', { name: 'Edit', exact: true }).click();
    const title = page.getByLabel('Automation name', { exact: true });
    await title.fill('Do not keep');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    const edit = paused.getByRole('button', { name: 'Edit', exact: true });
    await edit.waitFor();
    assert.ok(await edit.evaluate((el: HTMLElement) => el === document.activeElement));
    await edit.click();
    assert.equal(await title.inputValue(), 'Paused task');
    await page.getByLabel('Automation instruction', { exact: true }).fill('An edited test');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await paused.getByText('An edited test', { exact: true }).waitFor();
    await paused.hover();
    await paused.getByRole('button', { name: 'Delete Paused task' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click();
    await paused.waitFor({ state: 'detached' });
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Scheduled opens on Active, keeps paused reminders under Paused and follows Resume to the next run', async () => {
  const f = await loveSpotFixture({ automations: true });
  try {
    const { page } = f;
    const schedule = page.locator('.nav-list').getByRole('button', { name: 'Schedule', exact: true });
    await schedule.click();
    await page.getByRole('button', { name: 'New automation', exact: true }).click();
    await page.getByLabel('Automation name', { exact: true }).fill('Quiet evening');
    await require('./controls.cts').chooseOption(page.getByRole('combobox', { name: 'Run in' }), 'matilda');
    await page.getByLabel('Reminder', { exact: true }).fill('Time to reflect.');
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    const row = page.locator('.automation').filter({ hasText: 'Quiet evening' });
    await row.getByRole('button', { name: 'Pause', exact: true }).click();
    await row.getByText('Paused', { exact: true }).waitFor();
    await page.reload();
    await schedule.click();
    const filter = page.getByRole('radiogroup', { name: 'Show', exact: true });
    await filter.getByRole('radio', { name: 'Active', exact: true, checked: true }).waitFor();
    assert.deepEqual(await filter.getByRole('radio').allInnerTexts(), ['Active', 'Paused', 'Ended']);
    const colors = await filter.locator('svg').evaluateAll((icons: Element[]) => icons.map(icon => getComputedStyle(icon).color));
    assert.equal(new Set(colors).size, 3, 'each labeled status has its own color');
    await page.getByText('No active automations', { exact: true }).waitFor();
    assert.equal(await row.count(), 0);
    await filter.getByRole('radio', { name: 'Active', exact: true }).press('ArrowRight');
    await row.getByText('Paused', { exact: true }).waitFor();
    await row.locator('.automation-summary').click();
    await row.getByRole('button', { name: 'Resume', exact: true }).click();
    await row.locator('.automation-next').filter({ hasText: /\d{4} at \d{2}:\d{2}$/ }).waitFor();
    await filter.getByRole('radio', { name: 'Active', exact: true, checked: true }).waitFor();
    assert.equal(await row.locator('.automation-cadence').innerText(), 'Once');
    assert.equal(await row.locator('.automation-state').count(), 0);
    assert.equal(f.turns.length, 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a reminder opens its authenticated source, preserving both drafts without sending', async () => {
  const f = await loveSpotFixture({ automations: true });
  try {
    const { page } = f;
    const source = '12345678-4321-4321-8321-000000000001';
    const other = '12345678-4321-4321-8321-000000000002';
    f.chats.push({ id: other, name: 'Release' }, { id: source, name: 'Release', preview: 'Hidden preview' });
    const { scheduleHandler } = await import('../bridge/schedule-mcp.mts');
    const create = scheduleHandler(f.automationAccess);
    const task = { target: 'matilda', title: 'Release reminder', prompt: 'Check the release ' + other,
      rule: 'DTSTART:20990101T080000Z\nRRULE:FREQ=DAILY;COUNT=1' };
    await assert.rejects(create(source, 'automation_create', { ...task, sourceThreadId: other }), /Unsupported/);
    await create(source, 'automation_create', task);
    await page.reload();
    await page.locator('.nav-list').getByRole('button', { name: 'Schedule', exact: true }).click();
    const row = page.locator('.automation').filter({ hasText: task.title });
    await row.locator('.automation-summary').click();
    await row.getByRole('button', { name: 'Run now', exact: true }).click();
    await page.locator('.matilda-pin-count[aria-label="1 important notice"]').first().waitFor();
    await page.getByRole('button', { name: 'Pin Matilda', exact: true }).click();
    const mini = page.getByRole('dialog', { name: 'Small chat with Matilda' });
    const draft = mini.getByRole('textbox', { name: 'Message Matilda' });
    await draft.fill('Private pin draft');
    await page.evaluate((id: string) => {
      (window.elpisDesktop?.storage ?? sessionStorage).setItem('elpis-draft-v1:' + id, 'Source draft');
    }, source);
    const notice = mini.getByRole('log').getByText(/Check the release/);
    await notice.waitFor();
    assert.doesNotMatch(await mini.innerText(), /Hidden preview|Open source chat/);
    if (process.env.ELPIS_REVIEW_SHOTS) await page.screenshot({ path: require('node:path').join(process.env.ELPIS_REVIEW_SHOTS, 'matilda-reminder-source.png') });
    await notice.click({ button: 'right' });
    await page.getByRole('menuitem', { name: /Open source chat.*Release/ }).click();
    await mini.waitFor({ state: 'hidden' });
    await page.waitForFunction((id: string) => localStorage.getItem('elpis-last-chat') === id, source);
    await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message Elpis"]')?.value === 'Source draft');
    await page.getByRole('region', { name: 'Pinned Matilda' }).getByRole('button', { name: 'Chat with Matilda' }).click();
    await draft.waitFor();
    assert.equal(await draft.inputValue(), 'Private pin draft');
    assert.equal(f.turns.length, 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a scheduled pin reminder appears on Matilda without creating a conversation', async () => {
  const f = await loveSpotFixture({ automations: true });
  try {
    const { page } = f;
    await page.locator('.nav-list').getByRole('button', { name: 'Schedule', exact: true }).click();
    await page.getByRole('button', { name: 'New automation', exact: true }).click();
    const spoof = '12345678-4321-4321-8321-000000000003';
    await page.setExtraHTTPHeaders({ 'x-elpis-automation-source': spoof });
    await page.getByLabel('Automation name', { exact: true }).fill('Evening reflection');
    await require('./controls.cts').chooseOption(page.getByRole('combobox', { name: 'Run in' }), 'matilda');
    await page.getByLabel('Reminder', { exact: true }).fill('Choose a stem for tonight.');
    assert.equal(await page.getByRole('combobox', { name: 'Model', exact: true }).count(), 0);
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    const row = page.locator('.automation').filter({ hasText: 'Evening reflection' });
    await row.getByRole('button', { name: 'Run now', exact: true }).click();
    await row.getByText('Queued for Matilda').waitFor();
    await page.locator('.matilda-pin-count[aria-label="1 important notice"]').first().waitFor();
    await page.getByRole('button', { name: 'Pin Matilda', exact: true }).click();
    const mini = page.getByRole('dialog', { name: 'Small chat with Matilda' });
    await mini.getByText('Choose a stem for tonight.').waitFor();
    assert.equal(await mini.getByRole('group', { name: 'Notice actions' }).count(), 0);
    const notices = await page.evaluate(async () => (await fetch('/api/love-spot/talk')).json());
    assert.equal(notices.entries.at(-1).item.noticeSource, undefined);
    assert.equal(f.chats.length, 0);
    assert.equal(f.turns.length, 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a new automation is listed with its schedule; Run now sends it and its run opens the chat', async () => {
  const f = await loveSpotFixture({ automations: true, reply: 'All builds are green.' });
  try {
    const { page } = f;
    // Automations live in Workflows, as its Scheduled view (6 Nov).
    await page.locator('.nav-list').getByRole('button', { name: 'Workflows', exact: true }).click();
    await page.getByRole('radio', { name: 'Scheduled', exact: true }).click();
    assert.equal(await page.locator('.nav-list').getByRole('button', { name: 'Automations', exact: true }).count(), 0, 'no separate Automations page');
    await page.getByText('No automations yet').waitFor();
    await page.getByRole('button', { name: 'New automation', exact: true }).click();
    await page.getByLabel('Automation name', { exact: true }).fill('Morning check');
    await page.getByLabel('Automation instruction', { exact: true }).fill('Check last night\'s builds');
    // DeepSeek's form: Repeat, then the clock picker's hour and minute columns.
    await page.getByRole('combobox', { name: 'Repeat', exact: true }).click();
    await page.getByRole('option', { name: 'Every day', exact: true }).click();
    await page.getByRole('button', { name: 'Time', exact: true }).click();
    await page.getByRole('listbox', { name: 'Hour' }).getByRole('option', { name: '09', exact: true }).click();
    await page.getByRole('listbox', { name: 'Minute' }).getByRole('option', { name: '00', exact: true }).click();
    await page.keyboard.press('Escape');
    assert.equal(await page.getByRole('button', { name: 'Time', exact: true }).innerText(), '09:00');
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    const row = page.locator('.automation').filter({ hasText: 'Morning check' });
    await row.locator('.automation-cadence').filter({ hasText: /^Every day$/ }).waitFor();
    assert.match(await row.locator('.automation-next').innerText(), /^[A-Z][a-z]+ \d{1,2}, \d{4} at 09:00$/);
    assert.equal(await row.locator('.automation-zone').innerText(),
      await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone));
    assert.equal(f.turns.length, 0, 'nothing is sent before its time');

    await row.getByRole('button', { name: 'Run now', exact: true }).click();
    await row.getByRole('button', { name: 'Open chat', exact: true }).waitFor();
    assert.deepEqual(f.turns.map((turn: { text: string; automatic: boolean }) => [turn.text, turn.automatic]), [['Check last night\'s builds', true]]);
    assert.equal(f.chats.at(-1).name, 'Workflows · Morning check', 'its chat is named after it');

    await row.getByRole('button', { name: 'Open chat', exact: true }).click();
    await page.locator('.message').filter({ hasText: 'All builds are green.' }).waitFor();
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Schedule on the Workflows board opens the form with that workflow, and the list marks it', async () => {
  const f = await loveSpotFixture({ automations: true });
  try {
    const { page } = f;
    await page.locator('.nav-list').getByRole('button', { name: 'Workflows', exact: true }).click();
    await openBoardTools(page);
    const schedule = page.getByRole('button', { name: 'Schedule this workflow', exact: true });
    assert.equal(await schedule.isDisabled(), true, 'nothing to schedule before the workflow says what to do');
    await page.getByLabel('Workflow request', { exact: true }).fill('Review yesterday\'s pull requests');
    await schedule.click();
    const form = page.getByRole('region', { name: /^Schedule the workflow/ });
    await form.waitFor();
    assert.equal(await page.getByLabel('Automation instruction', { exact: true }).inputValue(), 'Review yesterday\'s pull requests');
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    const row = page.locator('.automation').first();
    await row.getByText('Workflow', { exact: true }).waitFor();
    assert.equal(await page.getByRole('radio', { name: 'Scheduled', exact: true }).getAttribute('aria-checked'), 'true');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Run now on a scheduled workflow replays its saved board in the window, out of sight, and leaves the draft alone', async () => {
  const f = await loveSpotFixture({ automations: true });
  try {
    const { page } = f;
    await page.locator('.nav-list').getByRole('button', { name: 'Workflows', exact: true }).click();
    await openBoardTools(page);
    await page.getByLabel('Workflow request', { exact: true }).fill('Summarise the open issues');
    await page.getByRole('button', { name: 'Schedule this workflow', exact: true }).click();
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    // The draft changes after scheduling; the replay must use the saved board, and must not touch the draft.
    await page.getByRole('radio', { name: 'Board', exact: true }).click();
    await page.getByLabel('Workflow request', { exact: true }).fill('A different draft');
    await page.getByRole('radio', { name: 'Scheduled', exact: true }).click();
    const row = page.locator('.automation').first();
    await row.locator('.automation-summary').click();
    await row.getByRole('button', { name: 'Run now', exact: true }).click();
    const run = row.locator('.automation-runs li').first();
    await run.waitFor({ timeout: 30000 });
    const text = await run.innerText();
    assert.match(text, /Open chat/, `the window claimed the run and reported its chat: ${text}`);
    assert.equal(f.chats.length, 1, 'one run, one chat');
    assert.notEqual(f.chats[0].name, 'A different draft', "the run is the saved board's, not the draft's");
    await page.getByRole('radio', { name: 'Board', exact: true }).click();
    assert.equal(await page.getByLabel('Workflow request', { exact: true }).inputValue(), 'A different draft', 'the draft is untouched');
  } finally { await f.close(); }
});

// E26, 12 Nov, Masih: "whichever but mostly codex models and never anthropic's". The editor chooses the chat's model with the
// message box's pickers; the card names it, and the run starts its chat on it.
test('an automation keeps the model and effort chosen in its editor, the card names it, and its run starts on it', async () => {
  const f = await loveSpotFixture({ automations: true, reply: 'Three openings found.' });
  try {
    const { page } = f;
    await page.locator('.nav-list').getByRole('button', { name: 'Workflows', exact: true }).click();
    await page.getByRole('radio', { name: 'Scheduled', exact: true }).click();
    await page.getByRole('button', { name: 'New automation', exact: true }).click();
    await page.getByLabel('Automation name', { exact: true }).fill('Job hunt');
    await page.getByLabel('Automation instruction', { exact: true }).fill('Find three openings');
    await page.getByText("No model chosen: each run uses the app's default model at the time it runs.").waitFor();
    const form = page.getByRole('region', { name: 'New automation' });
    await form.getByRole('combobox', { name: 'Model', exact: true }).click();
    await page.getByRole('option', { name: /GPT-6\.1-Sol/ }).click();
    assert.match(await form.getByRole('combobox', { name: 'Model', exact: true }).innerText(), /GPT-6\.1-Sol/);
    await form.getByRole('combobox', { name: 'Reasoning effort' }).click();
    await page.getByRole('option', { name: 'medium', exact: true }).click();
    await page.getByRole('combobox', { name: 'Run in', exact: true }).click();
    await page.getByRole('option', { name: 'A new chat every run', exact: true }).click();
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    const row = page.locator('.automation').filter({ hasText: 'Job hunt' });
    await row.locator('[data-automation-model="sol"]').filter({ hasText: 'GPT-6.1-Sol · medium' }).waitFor();

    await row.getByRole('button', { name: 'Run now', exact: true }).click();
    await row.getByRole('button', { name: 'Open chat', exact: true }).waitFor();
    const chat = f.chats.at(-1) as { name: string; model?: string; provider?: string };
    assert.deepEqual([chat.name, chat.model, chat.provider], ['Workflows · Job hunt', 'sol', 'openai'], 'its chat starts on Sol');
    assert.equal((f.turns.at(-1) as { effort?: string }).effort, 'medium');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('each run opens its own chat after editing the schedule, without another send', async () => {
  const f = await loveSpotFixture({ automations: true, colorScheme: 'dark' });
  try {
    const { page } = f;
    await page.setViewportSize({ width: 900, height: 680 });
    const schedule = page.locator('.nav-list').getByRole('button', { name: 'Schedule', exact: true });
    await schedule.click();
    await page.getByRole('button', { name: 'New automation', exact: true }).click();
    await page.getByLabel('Automation name', { exact: true }).fill('گزارش Daily');
    const instruction = page.getByLabel('Automation instruction', { exact: true });
    await instruction.fill('First check');
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    const row = page.locator('.automation');
    const runs = row.locator('.automation-runs li');
    const run = row.getByRole('button', { name: 'Run now', exact: true });
    await run.click();
    await runs.first().waitFor();
    await row.getByRole('button', { name: 'Edit', exact: true }).click();
    await instruction.fill('Second check');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await run.click();
    const history = row.getByRole('button', { name: 'Run history (2)', exact: true });
    await history.waitFor();
    assert.equal(await runs.count(), 1);
    assert.match(await runs.first().innerText(), /Last run/);
    await history.press('Enter');
    await runs.nth(1).waitFor();
    assert.equal(f.chats.length, 2);
    await require('./controls.cts').captureReview(page, 'schedule-history');
    for (const [index, prompt] of [[1, 'First check'], [0, 'Second check']] as const) {
      if (index === 0) {
        await schedule.click();
        await row.locator('.automation-summary').click();
      }
      const open = runs.nth(index).getByRole('button', { name: 'Open chat', exact: true });
      await open.press('Enter');
      await page.locator('.message').filter({ hasText: prompt }).waitFor();
      assert.equal(await page.locator('.message').filter({ hasText: index ? 'Second check' : 'First check' }).count(), 0);
    }
    assert.equal(f.turns.length, 2);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a failed send in an explicitly reused chat keeps the link and the earlier reply', async () => {
  let sends = 0;
  const f = await loveSpotFixture({
    automations: true, reply: 'Earlier evidence',
    configureClient(client: { send: (id: string, body: unknown) => Promise<unknown> }) {
      const send = client.send;
      client.send = async (id, body) => {
        if (++sends === 2) throw new Error('Delivery refused');
        return send(id, body);
      };
    },
  });
  try {
    const { page } = f;
    await page.locator('.nav-list').getByRole('button', { name: 'Schedule', exact: true }).click();
    await page.getByRole('button', { name: 'New automation', exact: true }).click();
    await page.getByLabel('Automation name', { exact: true }).fill('Daily log');
    await page.getByLabel('Automation instruction', { exact: true }).fill('Check the build');
    await require('./controls.cts').chooseOption(page.getByRole('combobox', { name: 'Run in' }), 'reuse');
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    const row = page.locator('.automation');
    const run = row.getByRole('button', { name: 'Run now', exact: true });
    await run.click();
    await row.getByRole('button', { name: 'Open chat', exact: true }).waitFor();
    await run.click();
    const failed = row.locator('.automation-runs li').filter({ hasText: 'Delivery refused' });
    await failed.waitFor();
    assert.equal(f.chats.length, 1);
    await require('./controls.cts').captureReview(page, 'schedule-reused-failure');
    await failed.getByRole('button', { name: 'Open chat', exact: true }).click();
    await page.locator('.message').filter({ hasText: 'Earlier evidence' }).waitFor();
    assert.equal(sends, 2);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('only the background reviewer keeps its run private beside a same-name normal automation', async () => {
  const { fixture } = require('./parity-fixture.cts');
  const data = [true, false].map((background, index) => ({
    id: String(index), title: 'Inbox review', prompt: 'Instruction ' + index, background,
    rule: 'DTSTART:20990101T080000Z\nRRULE:FREQ=DAILY;COUNT=1', status: 'active', target: 'reuse',
    threadId: 'chat-' + index, nextRunAt: Date.now() + 10000, lastRunAt: Date.now(), description: 'Every day',
    runs: [{ at: Date.now(), scheduledFor: null, target: 'reuse', threadId: 'chat-' + index, result: 'completed' }],
  }));
  const f = await fixture({ routes: { '/api/automations': () => ({ data }) } });
  try {
    await f.page.locator('.nav-list').getByRole('button', { name: 'Schedule', exact: true }).click();
    for (const [index, task] of data.entries()) {
      const row = f.page.locator('.automation').nth(index);
      await row.locator('.automation-summary').click();
      await row.locator('.automation-runs li').waitFor();
      assert.equal(await row.getByRole('button', { name: 'Open chat', exact: true }).count(), task.background ? 0 : 1);
      assert.equal((await row.innerText()).includes(task.prompt), !task.background);
    }
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Scheduled keeps one-off times distinct from recurring dates and keyboard deletion clear of wrapped labels', async () => {
  const { fixture } = require('./parity-fixture.cts');
  const model = 'review-' + 'longmodelname'.repeat(5);
  const title = 'Check all release notes and remind the team to review the last changes before publishing';
  const daily = {
    id: 'daily', title: 'Review reports', prompt: 'Summarize reports', target: 'new', status: 'active',
    rule: 'DTSTART:20990101T080000Z\nRRULE:FREQ=DAILY', description: 'Every day at 08:00 (UTC)',
    nextRunAt: Date.UTC(2099, 0, 1, 8), lastRunAt: null, runs: [], cwd: null,
  };
  const data = [
    { ...daily, id: 'once', title, target: 'matilda', nextRunAt: Date.UTC(2099, 0, 1, 19),
      rule: 'DTSTART;TZID=Asia/Kathmandu:20990102T004500\nRRULE:FREQ=DAILY;COUNT=1',
      description: 'Once, 2099-01-02 at 00:45 (Asia/Kathmandu)' },
    { ...daily, id: 'waiting', title: 'Review the draft', status: 'paused', nextRunAt: null },
    { ...daily, id: 'paused', title: 'Review the complete project history', status: 'paused', model,
      cwd: '/work/release-notes', nextRunAt: null },
    { ...daily, prompt: 'Review the reports. '.repeat(16) + 'Include the release checklist.' },
  ];
  const f = await fixture({ width: 1400, height: 980, routes: { '/api/automations': () => ({ data }) } });
  try {
    const { page } = f;
    await page.locator('.nav-list').getByRole('button', { name: 'Schedule', exact: true }).click();
    const list = page.locator('.automation-list');
    const once = list.locator('[data-automation-id="once"]');
    const paused = list.locator('[data-automation-id="paused"]');
    const recurring = list.locator('[data-automation-id="daily"]');
    await once.getByRole('button', { name: title, exact: true }).waitFor();
    const columns = list.locator('.automation-columns');
    await columns.waitFor();
    assert.deepEqual(await columns.locator('span').allTextContents(), ['Task', 'Schedule', 'Next run']);
    assert.equal(await once.locator('.automation-cadence').innerText(), 'Once');
    assert.equal(await once.locator('.automation-next').innerText(), 'Jan 2, 2099 at 00:45');
    assert.equal(await once.locator('.automation-zone').innerText(), 'Asia/Kathmandu');
    assert.equal(await recurring.locator('.automation-cadence').innerText(), 'Every day');
    assert.equal(await recurring.locator('.automation-next').innerText(), 'Jan 1, 2099 at 08:00');
    assert.equal(await recurring.locator('.automation-zone').innerText(), 'UTC');
    for (const [row, time, zone] of [[once, '00:45', 'Asia/Kathmandu'], [recurring, '08:00', 'UTC']] as const) {
      const text = await row.locator('.automation-summary').innerText();
      assert.equal(text.split(time).length, 2, 'show the run time once');
      assert.equal(text.split(zone).length, 2, 'show the time zone once');
    }
    assert.equal(await paused.count(), 0);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await assertUiFit(list, 'desktop schedule labels');
    assert.ok(await list.evaluate((el: HTMLElement) => el.scrollWidth <= el.clientWidth + 1), 'desktop list fits');
    for (const [heading, selector] of [['Task', '.automation-identity'], ['Schedule', '.automation-cadence'], ['Next run', '.automation-when']] as const) {
      const header = await columns.getByText(heading, { exact: true }).boundingBox();
      const positions = await list.locator('.automation ' + selector).evaluateAll((items: HTMLElement[]) => items.map(item => {
        const { x, top } = item.getBoundingClientRect();
        return { x, top };
      }));
      assert.equal(positions.length, data.filter(item => item.status === 'active').length);
      assert.ok(header && Math.abs(header.x - positions[0].x) <= 1, heading + ' lines up with its first cell');
      for (let i = 1; i < positions.length; i++) {
        assert.ok(positions[i].top > positions[i - 1].top && Math.abs(positions[i].x - positions[0].x) <= 1,
          selector + ' aligns across rows with different titles and badges: ' + JSON.stringify(positions));
      }
    }
    const summary = recurring.getByRole('button', { name: daily.title, exact: true });
    await summary.click();
    const prompt = recurring.locator('.automation-prompt');
    assert.doesNotMatch(await prompt.innerText(), /release checklist/);
    const gap = await recurring.evaluate((row: HTMLElement) => {
      const top = row.querySelector('.automation-prompt')!.getBoundingClientRect().top;
      return top - row.querySelector('.automation-heading')!.getBoundingClientRect().bottom;
    });
    assert.ok(gap >= 12, 'the expanded instruction clears the hover surface');
    await recurring.getByRole('button', { name: 'Show full instruction' }).press('Enter');
    assert.match(await prompt.innerText(), /Include the release checklist\./);
    await recurring.getByRole('button', { name: 'Show less' }).click();
    assert.doesNotMatch(await prompt.innerText(), /release checklist/);
    await summary.click();
    await page.setViewportSize({ width: 360, height: 980 });
    await columns.waitFor({ state: 'hidden' });
    await assertUiFit(list, 'narrow schedule labels');
    assert.match(await once.locator('.automation-when').innerText(), /Next\s*Jan 2, 2099 at 00:45/);
    assert.ok(await list.evaluate((el: HTMLElement) => el.scrollWidth <= el.clientWidth + 1), 'no horizontal scrolling');

    await page.getByRole('radio', { name: 'Paused', exact: true }).click();
    const identity = await paused.locator('.automation-identity').innerText();
    assert.ok(identity.includes(model) && identity.includes('release-notes'), 'show the model and project under the task');
    assert.match(await paused.locator('.automation-cadence').innerText(), /^Every day at 08:00\s+UTC$/);
    const pausedText = await paused.locator('.automation-summary').innerText();
    assert.equal(pausedText.split('UTC').length, 2);
    assert.equal(pausedText.split('08:00').length, 2);
    assert.equal(await paused.locator('.automation-state').innerText(), 'Paused');
    assert.equal(await paused.locator('.automation-next').count(), 0);
    await assertUiFit(list, 'narrow paused schedule with long project and model');
    const first = list.locator('[data-automation-id="waiting"] .automation-summary');
    const second = paused.locator('.automation-summary');
    const remove = paused.getByRole('button', { name: 'Delete Review the complete project history', exact: true });
    const focused = (el: HTMLElement) => el === document.activeElement;
    const deletePosition = () => remove.evaluate((button: HTMLElement) => {
      const row = button.closest('.automation-heading')!.getBoundingClientRect();
      const rect = button.getBoundingClientRect();
      return [rect.x - row.x, rect.y - row.y, rect.width, rect.height];
    });
    await page.mouse.move(0, 0);
    const before = await deletePosition();
    await second.hover();
    assert.deepEqual(await deletePosition(), before, 'hover keeps the reserved Delete position');
    await page.mouse.move(0, 0);
    await first.press('ArrowDown');
    assert.ok(await second.evaluate(focused));
    await page.keyboard.press('Home');
    assert.ok(await first.evaluate(focused));
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Tab');
    assert.ok(await remove.evaluate(focused));
    await paused.locator('.automation-heading').scrollIntoViewIfNeeded();
    assert.deepEqual(await deletePosition(), before, 'keyboard focus keeps the reserved Delete position');
    await assertReachable(paused.locator('.automation-heading button'), 'summary and Delete remain separate');
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('alertdialog');
    await dialog.getByRole('button', { name: 'Cancel' }).press('Enter');
    await dialog.waitFor({ state: 'hidden' });
    await paused.locator('.automation-delete:focus').waitFor();
    await second.press('Enter');
    const edit = paused.getByRole('button', { name: 'Edit', exact: true });
    await edit.focus();
    await page.keyboard.press('Escape');
    await paused.locator('.automation-summary:focus[aria-expanded="false"]').waitFor();
    assert.equal(await edit.count(), 0, 'Escape closes the expanded actions');
    assert.equal(await list.locator('.automation').count(), 2);
    assert.equal(f.posts.some(({ path }: { path: string }) => path.startsWith('/api/automations')), false);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('Scheduled offers Retry when the list cannot load and shows saved tasks after recovery', async () => {
  const { fixture } = require('./parity-fixture.cts');
  let available = false;
  const task = { id: 'report', title: 'Review the report', prompt: 'Check the totals', target: 'new', status: 'ended',
    rule: 'DTSTART:20200101T080000Z\nRRULE:FREQ=DAILY;COUNT=1', description: 'Once, 2020-01-01 at 08:00 (UTC)',
    nextRunAt: null, lastRunAt: Date.UTC(2020, 0, 1, 8), runs: [], cwd: null };
  const f = await fixture({ routes: {
    '/api/automations': () => available ? { data: [task] } : { __http: 503, error: 'Schedule storage unavailable' },
  } });
  try {
    const { page } = f;
    await page.locator('.nav-list').getByRole('button', { name: 'Schedule', exact: true }).click();
    const view = page.locator('.automations');
    const retry = view.getByRole('button', { name: 'Retry', exact: true });
    await view.getByRole('alert').filter({ hasText: 'Schedule storage unavailable' }).waitFor();
    assert.equal(await view.getByText('No automations yet').count(), 0);
    available = true;
    await retry.press('Enter');
    await view.getByText('No active automations', { exact: true }).waitFor();
    await view.getByRole('radio', { name: 'Ended', exact: true }).click();
    const row = view.locator('.automation').filter({ hasText: task.title });
    await row.locator('.automation-state').filter({ hasText: 'Ended' }).waitFor();
    const ended = view.getByRole('radio', { name: 'Ended', exact: true });
    const red = await view.evaluate((element: HTMLElement) => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--destructive)';
      element.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    });
    for (const label of [ended, ended.locator('svg'), row.locator('.automation-state')]) {
      assert.equal(await label.evaluate((element: Element) => getComputedStyle(element).color), red);
    }
    assert.equal(await row.locator('.automation-next').count(), 0);
    assert.equal(await retry.count(), 0);
    assert.equal(await view.getByRole('alert').count(), 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
