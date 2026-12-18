const { reopenChat } = require('./controls.cts');
import type { IncomingMessage, ServerResponse } from 'node:http';
const { chooseOption, controlValue } = require("./controls.cts");
// Renderer contract checks against deterministic HTTP/SSE fixtures; no provider calls.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chooseTheme } = require('./controls.cts');
const { chromium } = require(process.env.ELPIS_PLAYWRIGHT_PACKAGE || 'playwright');
const root = path.resolve(__dirname, '../out');

test('stored chats open without a live terminal lookup and a loaded chat still shows its running job', async () => {
  const { fixture, THREADS } = require('./parity-fixture.cts');
  const stored = { ...THREADS[0], status: { type: 'notLoaded' } };
  const pathA = '/api/threads/chat-a/background-processes';
  const f = await fixture({ threads: [stored, THREADS[1]], routes: {
    [pathA]: () => ({ __http: 502, error: 'Thread is not loaded' }),
    '/api/threads/chat-b/background-processes': () => ({
      data: [{ itemId: 'live', processId: '7', cwd: '/work', command: 'watch files' }], nextCursor: null,
    }),
  } });
  try {
    await f.open('chat-a');
    await f.open('chat-b');
    await f.page.getByText('1 background process running', { exact: true }).click();
    await f.page.getByText('watch files', { exact: true }).waitFor();
    await f.open('chat-a');
    assert.equal(await f.page.getByText('1 background process running').count(), 0);
    assert.ok(!f.requests.some((request: { path: string }) => request.path === pathA));
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('actual exported renderer: chat, steering, interrupt, existing writable history, themes and mobile', async () => {
  const calls: { method: string | undefined; path: string; data: unknown }[]=[]; const clients=new Set<ServerResponse>();
  const thread={id:'existing',name:'Investigate pruning quality',cwd:'/tmp/elpis-fixture',model:'gpt-6-luna',modelProvider:'openai',desktopAccess:{writable:false,reason:'Open in the terminal client.'},status:{type:'idle'}};
  const child={...thread,id:'child',name:'Inspect cache behaviour',parentThreadId:'existing'};
  const created={...thread,id:'created',name:null,preview:'New chat',desktopAccess:{writable:true,reason:null}};
  let createdThread=false, backgroundFailure=0;
  let backgroundJobs = [
    {itemId:'cmd',processId:'42',command:'long build',cwd:'/tmp'},
    {itemId:'cmd2',processId:'43',command:'other build',cwd:'/tmp'},
  ];
  const emit=(method: string,params: unknown)=>{for(const res of clients)res.write(`event: message\ndata: ${JSON.stringify({method,params})}\n\n`);};
  const server=http.createServer(async(req: IncomingMessage,res: ServerResponse)=>{
    const url=new URL(req.url || '/', 'http://localhost');let body='';for await(const chunk of req)body+=chunk;
    const data=body?JSON.parse(body):undefined; calls.push({method:req.method,path:url.pathname,data});
    const json=(value: unknown)=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(value));};
    if(url.pathname==='/api/events'){res.writeHead(200,{'content-type':'text/event-stream'});res.write('event: connection\ndata: {"connected":true}\n\n');clients.add(res);req.on('close',()=>clients.delete(res));return;}
    if(url.pathname==='/api/session')return json({authenticated:true});
    if(url.pathname==='/api/health')return json({connected:true});
    // The title bar's Matilda (27 Oct) reads her state at start, as the real bridge serves it; an unpinned Matilda.
    if(url.pathname==='/api/love-spot/companion'&&req.method==='GET')return json({pinned:false,favorite:null,music:null,reason:''});
    if(url.pathname==='/api/love-spot/matilda'&&req.method==='GET')return json({replies:true,model:null,provider:null});
    if(url.pathname==='/api/models')return json({data:[{id:'luna',model:'gpt-6-luna',displayName:'Luna 6'},{id:'sol',model:'gpt-6-sol',displayName:'Sol 6'}],nextCursor:null});
    if(url.pathname==='/api/threads'&&req.method==='GET')return json({data:url.searchParams.has('ancestorThreadId')?(url.searchParams.get('ancestorThreadId')==='existing'?[child]:[]):[thread,...(createdThread?[created]:[])],nextCursor:null});
    if(url.pathname==='/api/threads'&&req.method==='POST'){createdThread=true;return json({thread:created});}
    if(url.pathname==='/api/threads/created/turns'){
      if(process.env.ELPIS_UI_MUTANT){res.statusCode=500;return json({error:'Deliberate send-route failure'});}
      json({turn:{id:'turn-1'}});setTimeout(()=>{
        emit('turn/started',{threadId:'created',turn:{id:'turn-1'}});
        emit('item/completed',{threadId:'created',turnId:'turn-1',item:{id:'user-1',type:'userMessage',content:[{type:'text',text:data.text}]}});
        emit('item/agentMessage/delta',{threadId:'created',turnId:'turn-1',itemId:'agent-1',delta:'I will inspect the cache path.'});
      },50);return;
    }
    if(url.pathname.endsWith('/resume')){const id=url.pathname.split('/')[3];return json({thread:{...(id==='child'?child:id==='created'?created:thread),desktopAccess:{writable:true,mode:'direct',reason:null}},activeTurnId:null});}
    if(url.pathname.endsWith('/steer'))return json({turnId:'turn-1'});
    if(url.pathname.endsWith('/interrupt')){json({});emit('turn/completed',{threadId:'created',turn:{id:'turn-1',status:'interrupted'}});return;}
    if(url.pathname.endsWith('/background-processes')){
      if(backgroundFailure){res.statusCode=backgroundFailure;return json({error:'unavailable'});}
      return json({data:url.pathname.includes('/existing/')?backgroundJobs:[],nextCursor:null});
    }
    if(url.pathname.startsWith('/api/threads/'))return json({thread:url.pathname.endsWith('child')?child:url.pathname.endsWith('created')?created:thread,data:[
      {turnId:'old',item:{id:'answer',type:'agentMessage',text:'The cache prefix remains unchanged.'}},
      {turnId:'old',item:{id:'cmd',type:'commandExecution',command:'long build',status:'inProgress',aggregatedOutput:'building now'}},
      {turnId:'old',item:{id:'cmd2',type:'commandExecution',command:'other build',status:'inProgress',aggregatedOutput:'other output'}},
      {turnId:'old',item:{id:'question',type:'userMessage',content:[{type:'text',text:'Check the prefix cache.'}]}}
    ],nextCursor:null});
    try {const file=path.join(root,url.pathname==='/'?'index.html':url.pathname);const content=await fs.readFile(file);res.setHeader('content-type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':file.endsWith('.svg')?'image/svg+xml':'text/html');res.end(content);}catch{res.statusCode=404;res.end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await chromium.launch({executablePath:process.env.ELPIS_CHROMIUM||undefined,headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1440,height:1000}});const errors: string[]=[];page.on('pageerror',(e: Error)=>errors.push(e.message));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Server did not bind to a TCP port');
    await page.goto(`http://127.0.0.1:${address.port}/#token=fixture`);
    await page.getByRole('button',{name:'Choose project',exact:true}).click();await page.getByRole('menuitem',{name:'New project…',exact:true}).click();await page.getByText('Advanced: custom folder',{exact:true}).click();await page.getByLabel('Workspace directory').fill('/tmp/elpis-fixture');await page.getByRole('button',{name:'Save project',exact:true}).click();
    await chooseOption(page.getByLabel('Model',{exact:true}), 'gpt-6-luna');
    await page.getByLabel('Message Elpis').fill('Check token accounting.');await page.getByRole('button',{name:'Send message',exact:true}).click();
    await page.getByText('I will inspect the cache path.',{exact:true}).waitFor({timeout:5000});
    assert.deepEqual(calls.find(c=>c.path==='/api/threads'&&c.method==='POST')?.data,{model:'gpt-6-luna',cwd:'/tmp/elpis-fixture'});
    assert.deepEqual(calls.find(c=>c.path.endsWith('/turns'))?.data,{text:'Check token accounting.'});
    await page.getByLabel('Message Elpis').fill('Also check the pruning overhead.');await page.getByRole('button',{name:'Send follow-up',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('textarea')?.value==='');
    assert.deepEqual(calls.find(c=>c.path.endsWith('/steer'))?.data,{text:'Also check the pruning overhead.',expectedTurnId:'turn-1'});
    await page.getByRole('button',{name:'Stop response'}).click();await page.getByRole('button',{name:'Send message',exact:true}).waitFor();
    await page.getByLabel('Message Elpis').fill('Keep my draft');
    backgroundFailure=501;
    await page.getByRole('button',{name:'Investigate pruning quality',exact:true}).first().click();
    await page.getByText('The cache prefix remains unchanged.',{exact:true}).waitFor();
    await page.getByText('Background process status unavailable',{exact:true}).waitFor();
    backgroundFailure=0;
    await page.getByText('2 background processes running',{exact:true}).waitFor({timeout:8000});
    const jobsSummary = page.getByText('2 background processes running', {exact:true});
    const jobsColumn = await jobsSummary.locator('..').boundingBox();
    const composerColumn = await page.locator('.composer').boundingBox();
    assert.ok(jobsColumn && composerColumn && Math.abs(jobsColumn.x - composerColumn.x) <= 1
      && Math.abs(jobsColumn.width - composerColumn.width) <= 1, 'background commands align with the composer');
    assert.equal(await page.getByText('building now',{exact:true}).count(),0, 'collapsed logs are not mounted');
    await page.getByText('2 background processes running',{exact:true}).click();
    await page.getByText('building now',{exact:true}).waitFor();
    if(process.env.ELPIS_REVIEW_SHOTS){
      await fs.mkdir(process.env.ELPIS_REVIEW_SHOTS,{recursive:true});
      await page.screenshot({path:path.join(process.env.ELPIS_REVIEW_SHOTS,'background-processes.png'),animations:'disabled'});
    }
    backgroundFailure=503;
    await page.getByText('Background process status unavailable',{exact:true}).waitFor({timeout:8000});
    for (let attempt=0; attempt<4; attempt++) {
      const checked=page.waitForResponse((reply: { url(): string })=>reply.url().includes('/existing/background-processes'));
      await page.getByRole('button',{name:'Retry',exact:true}).click();
      await checked;
      await page.getByText('Background process status unavailable',{exact:true}).waitFor();
    }
    backgroundFailure=0;
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    await page.getByText('2 background processes running',{exact:true}).waitFor({timeout:8000});
    backgroundJobs=backgroundJobs.slice(1);
    emit('item/completed',{threadId:'existing',turnId:'old',item:{id:'cmd',type:'commandExecution',
      command:'long build',status:'completed',exitCode:0,aggregatedOutput:'build passed'}});
    await page.getByText('1 background process running',{exact:true}).waitFor({timeout:8000});
    backgroundJobs=[];
    emit('item/completed',{threadId:'existing',turnId:'old',item:{id:'cmd2',type:'commandExecution',
      command:'other build',status:'failed',exitCode:1,aggregatedOutput:'build failed'}});
    await page.waitForFunction(()=>!document.body.textContent?.includes('1 background process running'),undefined,{timeout:8000});
    await page.locator('.worked-for > summary').last().click();
    await page.locator('.worked-for .activity-group > summary').first().click();
    const commandDetails = page.locator('.worked-for details.step > summary');
    await commandDetails.first().waitFor();
    assert.equal(await commandDetails.count(), 2);
    assert.equal(await page.locator('.worked-for details.step[open]').count(), 2);
    await page.getByText('build passed',{exact:true}).waitFor();
    await page.getByText('build failed',{exact:true}).waitFor();
    // An existing chat opens writable: its own empty draft, followed live through a plain native rejoin.
    assert.equal(await controlValue(page.getByLabel('Message Elpis')),'');
    assert.equal(await page.getByLabel('Refresh conversation').count(), 0);
    await reopenChat(page);await page.getByText('The cache prefix remains unchanged.',{exact:true}).waitFor();
    await page.getByRole('button', { name: 'Expand agents in Investigate pruning quality', exact: true }).click();
    await page.locator('.thread-row[data-thread-id="child"] .thread-title').filter({hasText:'Inspect cache behaviour'}).waitFor();assert(calls.some(c=>c.path==='/api/threads'&&c.method==='GET'));
    assert.equal(await page.getByRole('button',{name:'Continue here',exact:true}).count(),0);assert.deepEqual(calls.find(c=>c.path==='/api/threads/existing/resume')?.data,{});
    await page.getByLabel('Search conversations').fill('Inspect cache');assert.equal(await page.getByRole('button',{name:'Investigate pruning quality',exact:true}).count(),0);
    await page.getByLabel('Search conversations').fill('');
    await page.locator('.thread-link').filter({hasText:'New chat'}).first().click();await page.getByRole('heading',{name:'New chat',exact:true}).waitFor();await page.getByLabel('Message Elpis').waitFor();assert.equal(await controlValue(page.getByLabel('Message Elpis')),'Keep my draft');
    assert.equal(await page.getByText('1 background process running',{exact:true}).count(),0, 'another chat does not inherit the process');
    const refreshed = page.waitForResponse((response: { url(): string })=>response.url().includes('/existing/background-processes'));
    await page.getByRole('button',{name:'Investigate pruning quality',exact:true}).first().click();
    await refreshed;
    await page.getByText('The cache prefix remains unchanged.',{exact:true}).waitFor();
    await page.waitForFunction(()=>!document.body.textContent?.includes('1 background process running'));
    await page.locator('.thread-link').filter({hasText:'New chat'}).first().click();
    await page.getByRole('heading',{name:'New chat',exact:true}).waitFor();
    const output=process.env.ELPIS_APP_SCREENSHOTS||'/tmp';
    // The wordmark is drawn inline in the theme's colours since 30 Oct (2529d1fc4, "theme the logo"): the light or dark drawing, not a file.
    await page.locator('.brand svg.size-wordmark [id$="-word-light-title"]').waitFor({state:'attached'});
    assert.equal(await page.locator('.brand svg.size-wordmark [id$="-word-dark-title"]').count(), 0, 'light theme: the light wordmark');
    assert((await page.locator('link[rel="icon"]').evaluateAll((links: Element[])=>links.map(link=>link.getAttribute("href")))).every((href: string | null)=>href?.endsWith("/favicon-amber.svg")));
    await page.screenshot({path:path.join(output,'elpis-app-chat-light-1440.png')});
    await chooseTheme(page, 'dark');await page.waitForTimeout(250);await page.screenshot({path:path.join(output,'elpis-app-chat-dark-1440.png')});
    await page.locator('.brand svg.size-wordmark [id$="-word-dark-title"]').waitFor({state:'attached'});
    assert.equal(await page.locator('.brand svg.size-wordmark [id$="-word-light-title"]').count(), 0, 'dark theme: the dark wordmark');
    assert((await page.locator('link[rel="icon"]').evaluateAll((links: Element[])=>links.map(link=>link.getAttribute("href")))).every((href: string | null)=>href?.endsWith("/favicon-amber.svg")));
    await page.setViewportSize({width:390,height:844});await page.screenshot({path:path.join(output,'elpis-app-chat-dark-390.png')});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await page.getByLabel('Open sidebar').click();await chooseTheme(page, 'light');await page.waitForTimeout(250);await page.getByLabel('Close sidebar').click();await page.screenshot({path:path.join(output,'elpis-app-chat-light-390.png')});
    await page.getByLabel('Open sidebar').click();await page.getByRole('button',{name:'Investigate pruning quality',exact:true}).first().click();await page.getByText('The cache prefix remains unchanged.',{exact:true}).waitFor();
    await page.getByLabel('Open sidebar').click();await page.getByRole('button',{name:'Observability',exact:true}).click();await page.getByRole('heading',{name:'Observability',exact:true}).first().waitFor();
    await page.getByLabel('Open sidebar').click();
    await page.getByRole('button',{name:'Elpis home',exact:true}).click();await page.getByText('The cache prefix remains unchanged.',{exact:true}).waitFor();
    await page.getByLabel('Open sidebar').click();await page.getByRole('button',{name:'Observability',exact:true}).click();await page.getByRole('heading',{name:'Observability',exact:true}).first().waitFor();
    await page.getByLabel('Open sidebar').click();
    await page.getByRole('button',{name:'Elpis home',exact:true}).press('Enter');await page.getByText('The cache prefix remains unchanged.',{exact:true}).waitFor();
    assert.deepEqual(errors,[]);
  }finally{await browser.close();for(const client of clients)client.end();await new Promise(resolve=>server.close(resolve));}
});
