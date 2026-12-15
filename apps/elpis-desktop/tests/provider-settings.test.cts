const { chooseOption, controlValue, sidebar, openSettings } = require('./controls.cts');
const {test}=require('node:test');
const assert: typeof import('node:assert/strict')=require('node:assert/strict');
const http: typeof import('node:http')=require('node:http');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require(process.env.ELPIS_PLAYWRIGHT_PACKAGE||'playwright');
type Provider = { id: string; name: string; baseUrl: string; wireApi?: string; editable: boolean; auth: { source: string; keySet: boolean; envKey: null } };
type Config = { version: string; configPath?: string; write: { available: boolean }; managed: { modelProvider: string | null }; providers: Provider[] };
type Write = { version: string; id: string; name: string; baseUrl: string; credential: { action: string; value?: string } };
type Speech = { source: string | null; model: string | null; voice: string | null };
type Whisper = { backend: string | null; model: string | null };

test('provider setup preserves edits on conflict, refreshes choices and never redisplays stored secrets',async()=>{
 const clients=new Set<import('node:http').ServerResponse>(),writes: Write[]=[];
 let conflict=true;
 let config: Config={version:'v1',configPath:'/tmp/config.toml',write:{available:true},managed:{modelProvider:null},providers:[]};
 const subscription={state:'notConnected',models:[],usage:[]};
 const accounts={openai:{auth:{state:'signedOut'},usage:[],usageError:null},claude:subscription,gemini:subscription,openrouter:[],local:[]};
 const server=http.createServer((req, res) => { void (async () => {
  assert.ok(req.url);const route=new URL(req.url,'http://local').pathname;
  const json=(body: unknown,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(body));};
  if(route==='/api/events'){res.writeHead(200,{'content-type':'text/event-stream'});res.write('event: connection\ndata: {"connected":true}\n\n');clients.add(res);req.on('close',()=>clients.delete(res));return;}
  if(route==='/api/health')return json({connected:true});
  if(route==='/api/settings')return json({background:{},smartPrune:{explicitOverride:{}},memory:{},write:{available:false},main:{model:'native-model',provider:'openai'},providers:[{id:'openai',displayName:'OpenAI'},...config.providers.map(p=>({id:p.id,displayName:p.name}))]});
  if(route==='/api/models')return json({data:[{id:'native-model',model:'native-model',displayName:'Native model'}]});
  if(route==='/api/threads')return json({data:[],nextCursor:null});
  if(route==='/api/providers')return json(accounts);
  if(route==='/api/providers/settings'){
   if(req.method==='GET')return json(config);
   let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw) as Write;writes.push(body);
   if(conflict){conflict=false;config={...config,version:'v2'};return json({error:'Configuration changed elsewhere. Review your edits.'},409);}
   if(body.version!==config.version)return json({error:'Stale configuration'},409);
   config={...config,version:`v${writes.length+1}`,providers:[{id:body.id,name:body.name,baseUrl:body.baseUrl,wireApi:'responses',editable:true,auth:{source:body.credential.action==='clear'?'none':'stored',keySet:body.credential.action!=='clear',envKey:null}}]};
   return json(config);
  }
  try{const file=path.join(__dirname,'../out',route==='/'?'index.html':route);res.setHeader('content-type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':file.endsWith('.svg')?'image/svg+xml':'text/html');res.end(await fs.readFile(file));}catch{res.statusCode=404;res.end();}
 })().catch(error => { res.destroy(error); }); });await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const address=server.address();assert.ok(address && typeof address !== 'string');
 const browser=await chromium.launch({executablePath:process.env.ELPIS_CHROMIUM||undefined,headless:true});
 const page=await browser.newPage({viewport:{width:1440,height:1000}});page.setDefaultTimeout(7000);
 try{
  await page.goto(`http://127.0.0.1:${address.port}`);
  await openSettings(page);
  // Settings opens on General, as in the ChatGPT app; connections live under Models & accounts.
  if(await page.getByRole('tab',{name:'Models & accounts',exact:true}).count())await page.getByRole('tab',{name:'Models & accounts',exact:true}).click();
  await page.getByText('Advanced API connections',{exact:true}).click();
  await page.getByRole('button',{name:'Add API provider',exact:true}).click();
  assert.equal(await page.getByLabel('Provider ID',{exact:true}).count(),0,'internal connection keys are generated for the user');
  await page.getByLabel('Provider display name',{exact:true}).fill('My API');
  await page.getByLabel('API endpoint',{exact:true}).fill('https://example.test/v1');
  await chooseOption(page.getByLabel('API key action',{exact:true}), 'replace');
  await page.getByLabel('Provider API key',{exact:true}).fill('fixture-only-secret');
  await page.getByRole('button',{name:'Save provider',exact:true}).click();
  await page.getByRole('alert').filter({hasText:'changed elsewhere'}).waitFor();
  await accountsFirst(page);
  assert.equal(await controlValue(page.getByLabel('Provider API key',{exact:true})),'fixture-only-secret');
  assert.equal(await controlValue(page.getByLabel('Provider display name',{exact:true})),'My API');
  await page.getByRole('button',{name:'Save provider',exact:true}).click();
  await page.getByRole('status').filter({hasText:'Saved for new conversations'}).waitFor();
  assert.ok(writes[1]);assert.equal(writes[1].version,'v2');assert.deepEqual(writes[1].credential,{action:'replace',value:'fixture-only-secret'});
  assert.equal(writes[1].id,'api-my-api');
  assert(!(await page.content()).includes('fixture-only-secret'));
  await (await sidebar(page)).getByRole('button',{name:'New chat',exact:true}).click();
  await page.getByLabel('Model',{exact:true}).click();
  await page.getByText('Advanced: use an unlisted model',{exact:true}).click();
  await chooseOption(page.getByLabel('Provider',{exact:true}), 'api-my-api');
  await page.getByLabel('Model ID',{exact:true}).fill('custom/native-model');
  await page.getByRole('button',{name:'Use model',exact:true}).click();
  assert.equal(await controlValue(page.getByLabel('Model',{exact:true})),'custom/native-model');
  await openSettings(page);
  await page.getByRole('tab',{name:'Models & accounts',exact:true}).click();
  await page.getByRole('button',{name:'Edit My API',exact:true}).click();
  assert.equal(await page.getByLabel('Provider API key',{exact:true}).count(),0);
  await chooseOption(page.getByLabel('API key action',{exact:true}), 'clear');
  await page.getByRole('button',{name:'Save provider',exact:true}).click();
  await page.getByRole('status').filter({hasText:'Saved for new conversations'}).waitFor();
  assert.deepEqual(writes.at(-1)?.credential,{action:'clear'});assert.ok(config.providers[0]);assert.equal(config.providers[0].auth.keySet,false);
 }finally{await browser.close();for(const client of clients)client.end();await new Promise(resolve=>server.close(resolve));}
});

const { fixture } = require('./parity-fixture.cts');
const { accountsFirst, openAccounts } = require('./providers-order.cts');

const ROUTER_KEY = { id: 'openrouter', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', wireApi: 'responses', editable: true, auth: { source: 'key', keySet: true, envKey: null } };
const OTHER_KEY = { id: 'api-other', name: 'Other API', baseUrl: 'https://example.test/v1', wireApi: 'responses', editable: true, auth: { source: 'key', keySet: true, envKey: null } };
const keyRoutes = ({ writable = true, speech = { source: null, model: null, voice: null }, whisper = { backend: null, model: null }, failing = null }: { writable?: boolean; speech?: Speech; whisper?: Whisper; failing?: string | null } = {}) => {
 const off = { state: 'notConnected', models: [], usage: [] };
 const listed = (item: Provider) => ({ id: item.id, name: item.name, baseUrl: item.baseUrl, envKey: null, keySet: true });
 return {
  '/api/settings': () => ({ version: 'v1', main: { model: 'sol', provider: 'openai' }, background: {}, smartPrune: { explicitOverride: {} }, memory: {}, write: { available: writable }, managed: {}, providers: [{ id: 'openai', displayName: 'OpenAI' }, { id: 'openrouter', displayName: 'OpenRouter' }, { id: 'api-other', displayName: 'Other API' }] }),
  '/api/providers': () => ({ openai: { auth: { state: 'signedOut' }, usage: [], usageError: null }, claude: off, gemini: off, openrouter: [listed(ROUTER_KEY)] }),
  '/api/providers/settings': () => ({ version: 'v1', write: { available: true }, managed: {}, providers: [ROUTER_KEY, OTHER_KEY] }),
  '/api/read-aloud/settings': (body: Partial<Speech> | null) => failing === 'rejected' ? { __http: 503, error: 'Unavailable' } : failing === 'empty' ? {} : (body ? Object.assign(speech, body) : speech),
  '/api/mcp': (body: Partial<Whisper> | null) => failing === 'rejected' ? { __http: 503, error: 'Unavailable' } : failing === 'empty' ? {} : { version: 'v1', write: { available: true }, servers: [{ name: 'whispertype', whispertype: body ? Object.assign(whisper, { backend: body.backend, model: body.model ?? whisper.model }) : whisper }] },
  '/api/models': (_: unknown, url: URL) => url.searchParams.get('outputModality') === 'speech' ? { data: [{ model: 'fish/voice', displayName: 'Fish Audio' }] }
   : url.searchParams.get('outputModality') === 'transcription' ? { data: [{ model: 'openai/whisper', displayName: 'Whisper' }] }
   : { data: [{ id: 'sol', model: 'sol', displayName: 'Sol', isDefault: true }] },
 };
};

test('Read aloud with no source opens the voice choice without saving or generating audio', async () => {
 const app = await fixture({ chat: [['t1', 'Listen.', 'Read this reply.']], routes: {
  ...keyRoutes(),
  '/api/read-aloud': () => ({ available: false, source: null, model: null, voice: null, reason: 'Choose a read aloud source in Settings.' }),
 } });
 try {
  await app.open('chat-a');
  const reply = app.page.locator('.message.agent').last();
  await reply.getByRole('button', { name: 'Read aloud', exact: true }).click();
  const setup = reply.getByRole('button', { name: 'Choose a voice', exact: true });
  await setup.press('Enter');
  const panel = app.page.getByRole('tabpanel', { name: 'Models & accounts', exact: true });
  const choice = panel.getByRole('checkbox', { name: 'Use OpenRouter for Read aloud', checked: false, disabled: false });
  await choice.waitFor();
  assert.ok(await choice.evaluate((element: HTMLElement) => {
   const rect = element.getBoundingClientRect();
   return rect.top >= 0 && rect.bottom <= window.innerHeight;
  }), 'the voice choice is in view');
  assert.deepEqual(app.posts.filter((item: { path: string }) => item.path.startsWith('/api/read-aloud')), []);
  assert.deepEqual(app.errors, []);
 } finally { await app.close(); }
});

test('Read aloud setup without a compatible account reveals the connection controls', async () => {
 const routes = keyRoutes();
 const app = await fixture({ chat: [['t1', 'Listen.', 'Read this reply.']], routes: {
  ...routes,
  '/api/providers': () => ({ ...routes['/api/providers'](), openrouter: [] }),
  '/api/providers/settings': () => ({ ...routes['/api/providers/settings'](), providers: [OTHER_KEY] }),
  '/api/read-aloud': () => ({ available: false, source: null }),
 } });
 try {
  await app.open('chat-a');
  const reply = app.page.locator('.message.agent').last();
  await reply.getByRole('button', { name: 'Read aloud', exact: true }).click();
  await reply.getByRole('button', { name: 'Choose a voice', exact: true }).click();
  await app.page.getByRole('button', { name: 'Add API provider', exact: true }).waitFor();
  await app.page.getByText(/Connect OpenRouter to choose a Read aloud model/).waitFor();
  assert.deepEqual(app.posts.filter((item: { path: string }) => item.path.startsWith('/api/read-aloud')), []);
  assert.deepEqual(app.errors, []);
 } finally { await app.close(); }
});

test('an unavailable saved voice keeps its reason and never selects a replacement', async () => {
 const speech = { source: 'openrouter', model: 'fish/voice', voice: null };
 const app = await fixture({ chat: [['t1', 'Listen.', 'Read this reply.']], routes: {
  ...keyRoutes({ speech }),
  '/api/read-aloud': () => ({ ...speech, available: false, reason: 'The selected key is unavailable.' }),
 } });
 try {
  await app.open('chat-a');
  const reply = app.page.locator('.message.agent').last();
  await reply.getByRole('button', { name: 'Read aloud', exact: true }).click();
  await reply.getByRole('alert').filter({ hasText: 'The selected key is unavailable.' }).waitFor();
  await reply.getByRole('button', { name: 'Check voice settings', exact: true }).click();
  await app.page.getByRole('checkbox', { name: 'Use OpenRouter for Read aloud', checked: true }).waitFor();
  assert.deepEqual(app.posts.filter((item: { path: string }) => item.path.startsWith('/api/read-aloud')), []);
  assert.deepEqual(app.errors, []);
 } finally { await app.close(); }
});

for (const response of ['rejected', 'empty']) test(`provider cards and key checkboxes stay visible when Use for routes are ${response}`, async () => {
 const app = await fixture({ routes: keyRoutes({ writable: false, failing: response }) });
 try {
  await openAccounts(app.page);
  const panel = app.page.getByRole('tabpanel', { name: 'Models & accounts', exact: true });
  const key = panel.getByRole('group', { name: 'Use OpenRouter for', exact: true });
  for (const name of ["Chat settings can't be saved here.", 'Read aloud settings unavailable.', 'Dictation settings unavailable.']) await key.getByText(name, { exact: true }).waitFor();
  assert.equal(await key.getByRole('checkbox', { name: 'Use OpenRouter for Read aloud', disabled: true }).count(), 1);
  assert.equal(await key.getByText('No voice selected for Read aloud.', { exact: true }).count(), 0);
  for (const name of ['openai', 'claude', 'gemini', 'openrouter']) await panel.locator(`[data-provider="${name}"]`).waitFor();
  await panel.getByText('Advanced API connections', { exact: true }).waitFor();
  assert.deepEqual(app.errors, []);
 } finally { await app.close(); }
});

// Masih, 6 Nov: "optionally one key for everything; remember? we get to check and uncheck."
for (const colorScheme of ['light', 'dark']) test(`Read aloud starts unassigned, can use OpenRouter and clears when unticked (${colorScheme})`, async () => {
 const app = await fixture({ colorScheme, height: 900, routes: keyRoutes() });
 try {
  await openAccounts(app.page);
  const panel = app.page.getByRole('tabpanel', { name: 'Models & accounts', exact: true });
  const router = panel.getByRole('group', { name: 'Use OpenRouter for', exact: true });
  const other = panel.getByRole('group', { name: 'Use Other API for', exact: true });
  const box = (group: { getByRole(role: string, options: object): { waitFor(): Promise<void>; click(options?: object): Promise<void>; getAttribute(name: string): Promise<string | null> } }, key: string, feature: string) => group.getByRole('checkbox', { name: `Use ${key} for ${feature}`, exact: true });
  const unassigned = router.getByRole('checkbox', { name: 'Use OpenRouter for Read aloud', exact: true, checked: false, disabled: false });
  await unassigned.waitFor();
  assert.equal(await router.getByText('Read aloud settings unavailable.', { exact: true }).count(), 0);
  // Negative: what a key cannot do is disabled, with its reason beside it, and a click does nothing.
  for (const [group, key, feature] of [[other, 'Other API', 'Read aloud'], [other, 'Other API', 'Dictation'], [router, 'OpenRouter', 'Live voice']]) {
   assert.equal(await box(group, key, feature).getAttribute('aria-disabled') ?? await box(group, key, feature).getAttribute('data-disabled'), 'true');
   await box(group, key, feature).click({ force: true });
   assert.equal(await box(group, key, feature).getAttribute('aria-checked'), 'false');
  }
  await other.getByText('This provider has no speech models.', { exact: true }).waitFor();
  await router.getByText('Live voice runs only on the ChatGPT subscription.', { exact: true }).waitFor();
  // Positive: tick, choose the model beside it, save.
  assert.equal(await panel.getByRole('combobox', { name: 'Read aloud model for OpenRouter', exact: true }).count(), 0);
  await box(router, 'OpenRouter', 'Read aloud').click();
  const model = panel.getByRole('combobox', { name: 'Read aloud model for OpenRouter', exact: true });
  await chooseOption(model, 'fish/voice');
  await router.getByRole('button', { name: 'Save Read aloud for OpenRouter', exact: true }).click();
  await router.getByText('Read aloud now uses OpenRouter. Paid per use.', { exact: true }).waitFor();
  assert.deepEqual(app.posts.filter((item: {path: string}) => item.path === '/api/read-aloud/settings').map((item: {body: unknown}) => item.body), [{ source: 'openrouter', model: 'fish/voice', voice: null }]);
  assert.equal(await box(router, 'OpenRouter', 'Read aloud').getAttribute('aria-checked'), 'true');
  if (process.env.ELPIS_KEY_SCREENSHOTS) await router.locator('xpath=ancestor::section[@data-provider="openrouter"]').screenshot({ path: path.join(process.env.ELPIS_KEY_SCREENSHOTS, `key-checkboxes-${colorScheme}.png`) });
  // Unticking clears the choice without assigning another provider.
  await box(router, 'OpenRouter', 'Read aloud').click();
  await router.getByText('No voice selected for Read aloud.', { exact: true }).waitFor();
  assert.deepEqual(app.posts.filter((item: {path: string}) => item.path === '/api/read-aloud/settings').map((item: {body: unknown}) => item.body).at(-1), { source: null, model: null, voice: null });
  await unassigned.waitFor();
  assert.equal(await model.count(), 0);
  await app.page.reload();
  await openAccounts(app.page);
  await unassigned.waitFor();
  // Dictation has its own picker: the key's speech-to-text models.
  await box(router, 'OpenRouter', 'Dictation').click();
  await chooseOption(panel.getByRole('combobox', { name: 'Dictation model for OpenRouter', exact: true }), 'openai/whisper');
  await router.getByRole('button', { name: 'Save Dictation for OpenRouter', exact: true }).click();
  await router.getByText('Dictation now uses OpenRouter. Paid per use.', { exact: true }).waitFor();
  assert.deepEqual(app.posts.filter((item: {path: string}) => item.path === '/api/mcp').map((item: {body: unknown}) => item.body), [{ version: 'v1', name: 'whispertype', action: 'whispertype', backend: 'openrouter', model: 'openai/whisper', everyChat: true }]);
  assert.equal(await box(router, 'OpenRouter', 'Dictation').getAttribute('aria-checked'), 'true');
  assert.deepEqual(app.errors, []);
 } finally { await app.close(); }
});

for (const connected of [0, 3]) for (const colorScheme of ['light']) test(`accounts precede advanced APIs with ${connected} connected subscriptions in ${colorScheme}, including an open form and reload`, async () => {
 let config: Config = { version: 'v1', write: { available: true }, managed: { modelProvider: null }, providers: [] };
 const subscription = (state: string) => ({ state, models: state === 'connected' ? ['Subscription model'] : [], usage: [] });
 const accounts = { openai: { auth: connected ? { state: 'signedIn', method: 'ChatGPT', email: 'account-with-a-long-name@example.test', plan: 'Plus' } : { state: 'signedOut' }, usage: [], usageError: null },
  claude: subscription(connected === 3 ? 'connected' : 'notConnected'), gemini: subscription(connected === 3 ? 'connected' : 'notConnected'), openrouter: [] };
 const reportAccounts: { resolve?: () => void } = {};
 const reported = connected === 0 && colorScheme === 'light' ? new Promise(resolve => { reportAccounts.resolve = () => resolve(accounts); }) : accounts;
 const app = await fixture({ colorScheme, storage: { 'elpis-theme': colorScheme }, routes: {
  '/api/settings': () => ({ main: { model: 'sol', provider: 'openai' }, background: {}, smartPrune: { explicitOverride: {} }, memory: {}, write: { available: false }, providers: [] }),
  '/api/providers': () => reported,
  '/api/providers/claude-accounts': () => ({ activeId: 'default', accounts: [{ id: 'default', label: 'Claude 1', email: null, authenticated: connected === 3 }] }),
  '/api/providers/settings': (body: { id: string; name: string; baseUrl: string } | null) => {
   if (body) config = { ...config, version: 'v2', providers: [{ id: body.id, name: body.name, baseUrl: body.baseUrl, editable: true, auth: { source: 'none', keySet: false, envKey: null } }] };
   return config;
  },
 } });
 const { page } = app;
 try {
  await openAccounts(page);
  if (reportAccounts.resolve) {
   await page.getByText('Reading providers…', { exact: true }).waitFor();
   assert.equal(await page.locator('.provider-advanced').getAttribute('open'), null, 'collapsed while accounts load');
   reportAccounts.resolve();
  }
  const panel = await accountsFirst(page);
  const advanced = panel.locator('.provider-advanced');
  assert.equal(await advanced.getAttribute('open'), null, 'advanced APIs start collapsed');
  assert.equal(await panel.getByRole('form', { name: 'API provider settings' }).count(), 0);
  assert.equal(await panel.getByRole('button', { name: 'Add API provider', exact: true }).isVisible(), false);
  await fs.mkdir('/tmp/a96-shots', { recursive: true });
  for (const width of [1440, 600]) {
   await page.setViewportSize({ width, height: 1000 });
   await panel.locator('[data-provider="openai"]').scrollIntoViewIfNeeded();
   const edges = await panel.locator('.provider-card > header > .settings-badge').evaluateAll((nodes: Element[]) =>
    nodes.map(node => node.getBoundingClientRect().right));
   assert.ok(edges.length >= 3 && Math.max(...edges) - Math.min(...edges) < 1, 'account badges share one right edge');
   await page.screenshot({ path: `/tmp/a96-shots/renderer-${connected}-${colorScheme}-${width}-collapsed.png` });
   const summary = advanced.locator('summary');
   await summary.scrollIntoViewIfNeeded(); await summary.focus(); await page.keyboard.press('Enter');
   await panel.getByRole('button', { name: 'Add API provider', exact: true }).click();
   await panel.getByLabel('Provider display name', { exact: true }).fill(`Order check ${width}`);
   await panel.getByLabel('API endpoint', { exact: true }).fill('http://127.0.0.1:1234/v1');
   await accountsFirst(page);
   await page.getByRole('form', { name: 'API provider settings' }).screenshot({ path: `/tmp/a96-shots/renderer-${connected}-${colorScheme}-${width}-form.png` });
   await panel.getByRole('button', { name: 'Save provider', exact: true }).click();
   await panel.getByRole('status').filter({ hasText: 'Saved for new conversations' }).waitFor();
   assert.equal(app.posts.filter((post: {path: string}) => post.path === '/api/providers/settings').at(-1).body.name, `Order check ${width}`);
   await page.reload(); await openAccounts(page);
   await accountsFirst(page);
   assert.equal(await advanced.getAttribute('open'), null, 'reload restores the collapsed default');
   assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  }
  assert.deepEqual(app.errors, []);
 } finally { reportAccounts.resolve?.(); await app.close(); }
});

test('opening accounts preserves the saved Read aloud model and voice without writing settings', async () => {
 const routes = keyRoutes({ speech: { source: 'openrouter', model: 'fish/voice', voice: 'River' } });
 const app = await fixture({ routes: {
  ...routes,
  '/api/models': (body: unknown, url: URL) => url.searchParams.get('outputModality') === 'speech'
   ? { data: [{ model: 'fish/voice', displayName: 'Fish Audio', voices: ['Sky', 'River'] }] }
   : routes['/api/models'](body, url),
 } });
 try {
  await openAccounts(app.page);
  const group = app.page.getByRole('group', { name: 'Use OpenRouter for', exact: true });
  await group.getByRole('checkbox', { name: 'Use OpenRouter for Read aloud', checked: true, disabled: false }).waitFor();
  const voice = group.getByRole('combobox', { name: 'Read aloud voice for OpenRouter', exact: true });
  await voice.waitFor();
  assert.equal(await controlValue(group.getByRole('combobox', { name: 'Read aloud model for OpenRouter', exact: true })), 'fish/voice');
  assert.equal(await controlValue(voice), 'River');
  assert.deepEqual(app.posts.filter((post: { path: string }) => post.path === '/api/read-aloud/settings'), []);
  assert.deepEqual(app.errors, []);
 } finally { await app.close(); }
});

test('saved provider routes remain checked when the key is unavailable', async () => {
 const routes = keyRoutes({ speech: { source: 'openrouter', model: 'fish/voice', voice: null } });
 const keyWithoutSecret = { ...ROUTER_KEY, auth: { ...ROUTER_KEY.auth, keySet: false } };
 const settings = routes['/api/settings']();
 const app = await fixture({ routes: {
  ...routes,
  '/api/settings': () => ({ ...settings, main: { provider: 'openrouter', model: 'sol' } }),
  '/api/providers/settings': () => ({ version: 'v1', write: { available: true }, managed: {}, providers: [keyWithoutSecret, OTHER_KEY] }),
 } });
 try {
  await openAccounts(app.page);
  const group = app.page.getByRole('group', { name: 'Use OpenRouter for', exact: true });
  await group.getByText('Add an API key first.').first().waitFor();
  for (const feature of ['Chat', 'Read aloud']) {
   const box = group.getByRole('checkbox', { name: `Use OpenRouter for ${feature}`, exact: true });
   assert.equal(await box.getAttribute('aria-checked'), 'true', `${feature} still shows its saved provider`);
   assert.equal(await box.getAttribute('aria-disabled') ?? await box.getAttribute('data-disabled'), 'true');
  }
  assert.deepEqual(app.posts.filter((post: { path: string }) => post.path !== '/api/session'), []);
  assert.deepEqual(app.errors, []);
 } finally { await app.close(); }
});

test('a model list completes after the user opens a different feature', async () => {
 let release: (value: unknown) => void = () => {};
 const held = new Promise(resolve => { release = resolve; });
 const routes = keyRoutes();
 const app = await fixture({ routes: {
  ...routes,
  '/api/models': (body: unknown, url: URL) => url.searchParams.get('outputModality') === 'speech' ? held : routes['/api/models'](body, url),
 } });
 try {
  await openAccounts(app.page);
  const group = app.page.getByRole('group', { name: 'Use OpenRouter for', exact: true });
  await group.getByRole('checkbox', { name: 'Use OpenRouter for Read aloud', exact: true }).click();
  await group.getByRole('combobox', { name: 'Read aloud model for OpenRouter', exact: true }).waitFor();
  await group.getByRole('checkbox', { name: 'Use OpenRouter for Chat', exact: true }).click();
  release({ data: [{ model: 'fish/voice', displayName: 'Fish Audio' }] });
  await group.getByRole('checkbox', { name: 'Use OpenRouter for Read aloud', exact: true }).click();
  await chooseOption(group.getByRole('combobox', { name: 'Read aloud model for OpenRouter', exact: true }), 'fish/voice');
  assert.deepEqual(app.posts.filter((post: { path: string }) => post.path !== '/api/session'), []);
  assert.deepEqual(app.errors, []);
 } finally { release({ data: [] }); await app.close(); }
});

for (const change of ['key', 'endpoint']) test(`replacing a provider ${change} refreshes its models even when the old response arrives last`, async () => {
 let releaseOld: (value: unknown) => void = () => {};
 const old = new Promise(resolve => { releaseOld = resolve; });
 let count = 0;
 let config = { version: 'v1', write: { available: true }, managed: {}, providers: [ROUTER_KEY, OTHER_KEY] };
 const routes = keyRoutes();
 const settings = routes['/api/settings']();
 const app = await fixture({ routes: {
  ...routes,
  '/api/settings': () => settings,
  '/api/providers/settings': (body: Write | null) => {
   if (body) config = { ...config, version: 'v2', providers: [ROUTER_KEY, { ...OTHER_KEY, baseUrl: body.baseUrl }] };
   return config;
  },
  '/api/models': (body: unknown, url: URL) => {
   if (url.searchParams.get('provider') !== 'api-other') return routes['/api/models'](body, url);
   return ++count === 1 ? old : { data: [{ model: 'new/model', displayName: 'New model' }] };
  },
 } });
 try {
  await openAccounts(app.page);
  const panel = app.page.getByRole('tabpanel', { name: 'Models & accounts', exact: true });
  const group = panel.getByRole('group', { name: 'Use Other API for', exact: true });
  await group.getByRole('checkbox', { name: 'Use Other API for Chat', exact: true }).click();
  await group.getByRole('combobox', { name: 'Chat model for Other API', exact: true }).waitFor();
  await panel.getByRole('button', { name: 'Edit Other API', exact: true }).click();
  if (change === 'key') {
   await chooseOption(panel.getByLabel('API key action', { exact: true }), 'replace');
   await panel.getByLabel('Provider API key', { exact: true }).fill('fixture-only-new-key');
  } else await panel.getByLabel('API endpoint', { exact: true }).fill('https://replacement.example.test/v1');
  await panel.getByRole('button', { name: 'Save provider', exact: true }).click();
  await panel.getByRole('status').filter({ hasText: 'Saved for new conversations' }).waitFor();
  const model = group.getByRole('combobox', { name: 'Chat model for Other API', exact: true });
  await chooseOption(model, 'new/model');
  const oldResponse = app.page.waitForResponse((response: { url(): string }) => response.url().includes('/api/models?provider=api-other'));
  releaseOld({ data: [{ model: 'old/model', displayName: 'Old model' }] });
  await oldResponse;
  await chooseOption(model, 'new/model');
  assert.equal(await controlValue(model), 'new/model');
  assert.equal(count, 2, 'the same provider id caused a fresh catalog request');
  assert.deepEqual(app.errors, []);
 } finally { releaseOld({ data: [] }); await app.close(); }
});
