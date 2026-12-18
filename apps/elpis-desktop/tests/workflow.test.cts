const { controlValue, guardDesktopStore } = require("./controls.cts");
const { fakeDesktop } = require('./fake-desktop.cts');
// Browser contracts for the actual static app; fixtures never run model calls.
const {test,before,after}=require('node:test');
const assert: typeof import('node:assert/strict')=require('node:assert/strict');
import type { Browser, Locator, Page } from './playwright-types.mts';
const http: typeof import('node:http')=require('node:http');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require(process.env.ELPIS_PLAYWRIGHT_PACKAGE||'playwright');
type Request = { route: string; method: string | undefined };
type Auth = { invalid?: boolean; failures?: number; calls: unknown[]; premature: Request[]; accepted: boolean; wait?: Promise<void> };
type Reconnect = { thread: { id: string; name: string; model: string; modelProvider: string; status: { type: string }; desktopAccess: { writable: boolean } }; reply: string; calls: Request[]; connected?: boolean; rewind?: string; auth?: Auth };
let browser: Browser,server: import('node:http').Server,url: string,reconnectFixture: Reconnect | null = null;const clients=new Set<import('node:http').ServerResponse>();
before(async()=>{
 server=http.createServer((req, res) => { void (async () => {
  assert.ok(req.url);const route=new URL(req.url,'http://local').pathname;
  if(route==='/api/session'&&reconnectFixture?.auth){
   const auth=reconnectFixture.auth;let body='';for await(const chunk of req)body+=chunk;auth.calls.push(JSON.parse(body));
   if(auth.invalid||auth.calls.length<=(auth.failures??1)){res.writeHead(auth.invalid?401:503,{'content-type':'application/json'});res.end(JSON.stringify({error:auth.invalid?'Invalid token':'Bridge is starting'}));return;}
   await auth.wait;auth.accepted=true;res.writeHead(200,{'content-type':'application/json'});res.end('{}');return;
  }
  if(route.startsWith('/api/')&&reconnectFixture?.auth&&!reconnectFixture.auth.accepted){reconnectFixture.auth.premature.push({route,method:req.method});res.writeHead(401,{'content-type':'application/json'});res.end(JSON.stringify({error:'Authentication required'}));return;}
  if(route==='/api/events'){res.writeHead(200,{'content-type':'text/event-stream'});res.write(`event: connection\ndata: ${JSON.stringify({connected:reconnectFixture?.connected!==false})}\n\n`);clients.add(res);req.on('close',()=>clients.delete(res));return;}
  if(reconnectFixture&&route.startsWith('/api/')){
   const f=reconnectFixture;f.calls.push({route,method:req.method});
   let data: object={data:[],nextCursor:null};
   if(route==='/api/health')data={connected:f.connected!==false};
   if(route==='/api/settings')data={main:{model:'fixture-model',provider:'fixture'},providers:[]};
   if(route==='/api/models')data={data:[{id:'fixture-model',model:'fixture-model',displayName:'Fixture',supportedReasoningEfforts:[{reasoningEffort:'low'},{reasoningEffort:'high'}]}],nextCursor:null};
   if(route==='/api/threads')data={data:[f.thread],nextCursor:null};
   if(route==='/api/threads/reconnect')data={thread:f.thread,data:[{turnId:'turn',item:{id:'reply',type:'agentMessage',text:f.reply}}],nextCursor:null};
   if(route==='/api/threads/reconnect/resume')data={thread:f.thread,activeTurnId:null};
   if(route==='/api/threads/reconnect/rewind'&&f.rewind)data={action:f.rewind};
   if(route==='/api/threads/reconnect/turns'){res.writeHead(503,{'content-type':'application/json'});res.end(JSON.stringify({error:{message:'Delivery is unknown. Review the history.'}}));return;}
   res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(data));return;
  }
  if(route.startsWith('/api/')){res.setHeader('content-type','application/json');res.end(JSON.stringify(route==='/api/health'?{connected:true}:{data:[],nextCursor:null}));return;}
  try{const file=path.join(__dirname,'../out',route==='/'?'index.html':route);res.setHeader('content-type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':file.endsWith('.svg')?'image/svg+xml':'text/html');res.end(await fs.readFile(file));}catch{res.statusCode=404;res.end();}
 })().catch(error => { res.destroy(error); }); });await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();assert.ok(address&&typeof address!=='string');url=`http://127.0.0.1:${address.port}`;
 browser=await chromium.launch({executablePath:process.env.ELPIS_CHROMIUM||undefined,headless:true});
});
after(async()=>{await browser?.close();for(const client of clients)client.end();await new Promise(resolve=>server.close(resolve));});
test('connection recovery preserves draft and delivery error, clears stale approvals and reloads history',async()=>{
 reconnectFixture={thread:{id:'reconnect',name:'Reconnect conversation',model:'fixture-model',modelProvider:'fixture',status:{type:'idle'},desktopAccess:{writable:true}},reply:'Before reconnect',calls:[]};
 const context=await browser.newContext({viewport:{width:1440,height:1000}});
 await guardDesktopStore(context);await context.addInitScript(fakeDesktop);
 const page=await context.newPage();page.setDefaultTimeout(5000);
 const event=(name: string,data: unknown)=>{for(const client of clients)client.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);};
 try{
  await page.goto(url);await page.locator('.thread-link').filter({hasText:'Reconnect conversation'}).click();
  await page.getByText('Before reconnect',{exact:true}).waitFor();
  await page.getByLabel('Message Elpis',{exact:true}).fill('Keep this draft');
  await page.getByRole('button',{name:'Send message',exact:true}).click();
  await page.getByRole('alert').filter({hasText:'Delivery is unknown'}).waitFor();
  const errorPlacement=async()=>{
   const notice=await page.getByRole('alert').filter({hasText:'Delivery is unknown'}).boundingBox();
   if(await page.locator('.chat-scroll').count()){
    const composer=await page.locator('.composer').boundingBox();
    assert.equal(await page.locator('.chat-content > .workspace-notices').count(),1,'chat errors follow the messages inside the transcript');
    assert.ok(notice&&composer&&notice.y+notice.height<=composer.y,'the error stays above the composer');
    return;
   }
   const workspace=await page.locator('main.workspace').boundingBox();
   const gap=notice&&workspace?workspace.y+workspace.height-notice.y-notice.height:-1;
   assert.ok(gap>=0&&gap<12,`outside chat an app error stays at the workspace bottom (${gap}px from it)`);
  };
  await errorPlacement();
  await page.getByRole('button',{name:'Settings',exact:true}).click();
  await page.getByRole('button',{name:'Back to app',exact:true}).waitFor();
  await errorPlacement();
  await page.getByRole('button',{name:'Back to app',exact:true}).click();
  event('approval',{id:'stale',params:{threadId:'reconnect',reason:'Stale approval',availableDecisions:['accept']}});
  await page.getByText('Stale approval',{exact:true}).waitFor();
  reconnectFixture.connected=false;event('connection',{connected:false});
  const reconnecting=page.getByRole('status').filter({hasText:'Reconnecting to Elpis'});
  await reconnecting.waitFor();
  const recovery=await reconnecting.boundingBox();
  assert.ok(await reconnecting.evaluate((notice: HTMLElement)=>{
   const text=document.createRange();text.selectNodeContents(notice);
   const padding=notice.getBoundingClientRect().width-text.getBoundingClientRect().width;
   return padding>0&&padding<48&&parseFloat(getComputedStyle(notice).borderTopLeftRadius)>0;
  }),'the rounded reconnect notice fits its text instead of spanning the transcript');
  const transcript=await page.locator('.chat-scroll').boundingBox();
  assert.ok(recovery&&transcript&&recovery.y>=transcript.y&&recovery.y+recovery.height<=transcript.y+transcript.height,'reconnecting status stays inside the transcript');
  const composer=page.getByLabel('Message Elpis',{exact:true});
  assert.equal(await composer.isEnabled(),true,'disconnection leaves draft editing available');
  const current=reconnectFixture;assert.ok(current);const mutations=()=>current.calls.filter(call=>call.method==='POST'&&/\/(turns|steer|shell|side-chat|compact|permissions|effort|service-tier|interrupt|folder)$/.test(call.route)).length;
  assert.equal(await page.getByRole('button',{name:'Change permissions',exact:true}).isDisabled(),true);
  assert.equal(await page.getByRole('combobox',{name:'Reasoning effort',exact:true}).isDisabled(),true);
  assert.equal(await page.getByRole('button',{name:'Change folder',exact:true}).isDisabled(),true);
  const sent=mutations();
  for(const draft of ['Edit while Elpis is away','/btw Keep this as a draft','/compact']){
   await composer.fill(draft);await composer.press('Enter');
   assert.equal(await composer.inputValue(),draft,'offline Enter cannot send or run a slash action');
   assert.equal(await page.getByRole('listbox',{name:'Slash commands',exact:true}).count(),0,'offline commands cannot be invoked by pointer either');
   assert.equal(await page.getByRole('button',{name:'Send message',exact:true}).isDisabled(),true);
  }
  await composer.fill('');await composer.fill('!printf offline');await composer.press('Enter');
  assert.equal(await page.getByRole('button',{name:'Run shell command',exact:true}).isDisabled(),true);
  assert.equal(await composer.inputValue(),'printf offline');await composer.press('Escape');
  const draft='Edited while offline\nKeep the new line';await composer.fill('Edited while offline');await composer.press('Shift+Enter');await composer.press('End');await composer.pressSequentially('Keep the new line');
  assert.equal(await composer.inputValue(),draft,'editing and newlines work while offline');
  const restored=await page.context().newPage();
  try{
   await restored.goto(`${url}/?session=reconnect`);
   await eventually(async()=>assert.equal(await controlValue(restored.getByLabel('Message Elpis',{exact:true})),draft,'a fresh view restores the offline edit'));
  }finally{await restored.close();}
  assert.equal(mutations(),sent,'offline composer actions never attempt a runtime mutation');
  assert.equal(await page.getByText('Stale approval',{exact:true}).count(),0);
  reconnectFixture.reply='Recovered history';const calls=reconnectFixture.calls.length;
  reconnectFixture.connected=true;event('connection',{connected:true});
  await page.getByText('Recovered history',{exact:true}).waitFor();
  await page.waitForFunction(()=>!(document.querySelector('textarea[aria-label="Message Elpis"]') as HTMLTextAreaElement).disabled);
  assert.equal(await controlValue(page.getByLabel('Message Elpis',{exact:true})),draft);
  assert.equal(await page.getByRole('alert').filter({hasText:'Delivery is unknown'}).count(),1);
  await new Promise(resolve=>setTimeout(resolve,100));
  const refreshed=reconnectFixture.calls.slice(calls).map(call=>call.route);
  for(const route of ['/api/threads','/api/models','/api/settings','/api/threads/reconnect','/api/threads/reconnect/resume'])assert(refreshed.includes(route),route);
  assert.equal(reconnectFixture.calls.filter(call=>call.route==='/api/threads/reconnect/turns').length,1,'unknown delivery is never replayed');
 }finally{await context.close();reconnectFixture=null;}
});

test('a transient launch sign-in recovers automatically without replacing the restored chat draft or replaying a send',async()=>{
 let release: () => void = () => { throw Error('Release is unavailable'); };const auth: Auth={failures:2,calls:[],premature:[],accepted:false,wait:new Promise<void>(resolve=>{release=resolve;})};
 reconnectFixture={thread:{id:'reconnect',name:'Restored launch chat',model:'fixture-model',modelProvider:'fixture',status:{type:'idle'},desktopAccess:{writable:true}},reply:'History after sign-in',rewind:'undo',calls:[],auth};
 const context=await browser.newContext({viewport:{width:1440,height:1000}});
 await guardDesktopStore(context);await context.addInitScript(fakeDesktop);
 await context.addInitScript(()=>{localStorage.setItem('elpis-last-chat','reconnect');localStorage.setItem('elpis-draft-v1:reconnect','Saved before launch');
  localStorage.setItem('elpis-preferences-v1',JSON.stringify({cornerStyle:'rounded'}));});
 const page=await context.newPage();page.setDefaultTimeout(5000);
 try{
  await page.goto(`${url}/#token=launch-fixture-token`);
  await eventually(()=>assert.equal(auth.calls.length,3,'mounted initialization retries repeated transient failures'));
  const composer=page.getByLabel('Message Elpis',{exact:true});
  await eventually(async()=>assert.equal(await controlValue(composer),'Saved before launch'));
  assert.equal(await composer.isEnabled(),true);
  const edited='Edited during sign-in\nKeep this draft';await composer.fill(edited);await composer.press('Enter');
  assert.equal(await controlValue(composer),edited);
  assert.equal(await page.getByRole('button',{name:'Send message',exact:true}).isDisabled(),true);
  assert.deepEqual(auth.premature,[],'neither data reads nor the live subscription bypass authentication');
  assert.deepEqual(auth.calls,Array.from({length:3},()=>({token:'launch-fixture-token'})));
  release();
  await page.getByText('History after sign-in',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Undo rewind',exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Undo rewind',exact:true}).isEnabled(),true,'recovery restores the idle chat’s saved rewind action');
  const corners=await page.getByRole('button',{name:'Undo rewind',exact:true}).evaluate(button=>{
   const style=getComputedStyle(button.closest('[role="status"]')!);
   const editor=getComputedStyle(document.querySelector('.composer')!);
   return {editor:editor.borderTopLeftRadius,notice:[style.borderTopLeftRadius,style.borderTopRightRadius,style.borderBottomRightRadius,style.borderBottomLeftRadius]};
  });
  assert.ok(parseFloat(corners.editor)>0);
  assert.deepEqual(corners.notice,Array(4).fill(corners.editor),'Smooth rounds all four corners of the rewind notice');
  await eventually(async()=>assert.equal(await page.getByRole('button',{name:'Send message',exact:true}).isEnabled(),true));
  assert.equal(await controlValue(composer),edited,'the initial restoration cannot replace an edit after authentication');
  assert.equal(await page.evaluate(()=>localStorage.getItem('elpis-draft-v1:reconnect')),edited,'the edit stays bound to the restored chat');
  assert.equal(new URL(page.url()).hash,'','only the successful exchange removes the launch token');
  assert.equal(reconnectFixture.calls.filter(call=>call.method==='POST'&&/\/(turns|steer|shell|side-chat|compact|interrupt)$/.test(call.route)).length,0,'recovery never sends the offline draft');
  assert.equal(auth.calls.length,3,'all readers share the successful session');
  assert.deepEqual(auth.premature,[]);
 }finally{release();await context.close();reconnectFixture=null;}
});

// A125: a lost event stream can miss the end of any open chat, including a chat outside the list's first page.
type Fixture = { page: Page; composer: Locator; posts: { path: string; body: unknown }[]; errors: string[]; emit(type: string, data: unknown): void; disconnectEvents(): void; open(id: string): Promise<void>; shown(): Promise<string | null>; close(): Promise<void> };
const { fixture }: { fixture(options: object): Promise<Fixture> } = require('./parity-fixture.cts');
type Thread = { id: string; name: string; model: string; modelProvider: string; status: { type: string }; desktopAccess: { writable: boolean } };
type Harness = Fixture & { threads: Thread[]; turns: Map<string, string | null>; reads: string[]; routes: Record<string, () => unknown>; tab(id: string): Promise<void>; recover(): void };
const { controlValue: draftValue } = require('./controls.cts');
type NoticeBox = { name: string; x: number; y: number; width: number; height: number };
for (const layout of [
 { name:'desktop', width:1440, height:1000, colorScheme:'light', running:true },
 { name:'side panel', width:1130, height:760, colorScheme:'dark', running:true, panel:true },
 { name:'narrow chat', width:600, height:844, colorScheme:'light' },
]) test(`chat notices never move the composer: ${layout.name}`,async()=>{
 const f=await fixture({...layout,width:Math.max(900,layout.width),staticDir:process.env.ELPIS_NOTICE_RENDERER});
 try{
  await f.open('chat-a');
  await f.page.setViewportSize({width:layout.width,height:layout.height});
  if(layout.panel)await f.page.getByRole('button',{name:'Show side panel',exact:true}).click();
  await f.composer.fill('Keep typing here');
  await f.page.evaluate(async()=>{await document.fonts.ready;await new Promise(requestAnimationFrame);});
  const geometry=():Promise<NoticeBox[]>=>f.page.locator('.composer, .chat-scroll').evaluateAll(nodes=>nodes.map(node=>({name:node.className,...node.getBoundingClientRect().toJSON()})));
  const before=await geometry();
  assert.equal(before.length,2,'measure both the input and the transcript viewport');
  const unchanged=async()=>{
   const after=await geometry();
   for(const [i,earlier] of before.entries())for(const axis of ['x','y','width','height'] as const){
    const later=after[i];
    assert.ok(later&&Math.abs(earlier[axis]-later[axis])<0.5,`${earlier.name} ${axis} changed from ${earlier[axis]} to ${later?.[axis]}`);
   }
   assert.equal(await draftValue(f.composer),'Keep typing here');
   assert.equal(await f.composer.evaluate(node=>document.activeElement===node),true,'the notice leaves the typing focus alone');
  };
  const belowMessages=async()=>{
   assert.equal(await f.page.locator('.chat-content > .workspace-notices').count(),1,'notices belong to the scrolling transcript');
   assert.equal(await f.page.locator('main.workspace > .workspace-notices').count(),0,'no notice row beneath the composer');
   assert.equal(await f.page.locator('.workspace-notices').evaluate(node=>!!((document.querySelector('.chat-content .message:last-of-type')?.compareDocumentPosition(node)??0)&Node.DOCUMENT_POSITION_FOLLOWING)),true,'the notice follows the messages');
  };
  f.emit('message',{method:'error',params:{threadId:'chat-a',error:{message:'Reconnecting… 4/5'},willRetry:true}});
  const retry=f.page.getByRole('alert').filter({hasText:'Reconnecting… 4/5'});
  await retry.waitFor();
  await unchanged();await belowMessages();
  // A recovered retry disappears without changing the draft or the input's position.
  f.emit('message',{method:'item/agentMessage/delta',params:{threadId:'chat-a',turnId:'t4',itemId:'a-t4',delta:' Reply resumed.'}});
  await retry.waitFor({state:'detached'});await unchanged();
  f.emit('message',{method:'error',params:{threadId:'chat-a',error:{message:'An actionable conversation error'},willRetry:false}});
  await f.page.getByRole('alert').filter({hasText:'An actionable conversation error'}).waitFor();
  await unchanged();await belowMessages();
  f.emit('connection',{connected:false});
  await f.page.getByRole('status').filter({hasText:'Reconnecting to Elpis'}).waitFor();
  await unchanged();await belowMessages();
  if(process.env.ELPIS_RECONNECT_SHOTS){await fs.mkdir(process.env.ELPIS_RECONNECT_SHOTS,{recursive:true});await f.page.screenshot({path:path.join(process.env.ELPIS_RECONNECT_SHOTS,`notices-${layout.name.replaceAll(' ','-')}.png`)});}
  assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

async function reconnectChats(run: (fixture: Harness) => Promise<void>, colorScheme = 'light') {
 const threads=['chat-a','chat-b','chat-c'].map((id,index)=>({id,name:`Recovery ${index+1}`,model:'sol',modelProvider:'openai',status:{type:'active'},desktopAccess:{writable:true}}));
 const turns=new Map<string, string | null>(threads.map(thread=>[thread.id,`turn-${thread.id}`])),reads: string[]=[],routes: Record<string, () => unknown>={};
 let recovered=false;
 for(const thread of threads){
  routes[`/api/threads/${thread.id}/resume`]=()=>{reads.push(thread.id);return {thread:{...thread,status:{type:turns.get(thread.id)?'active':'idle'}},activeTurnId:turns.get(thread.id)};};
  routes[`/api/threads/${thread.id}`]=()=>({thread,data:[{turnId:`turn-${thread.id}`,item:{id:`reply-${thread.id}`,type:'agentMessage',text:`${recovered?'Recovered':'Before'} ${thread.id}`}}],nextCursor:null});
 }
 // A background tab is not in the first page; list refresh alone cannot repair it.
 routes['/api/threads']=()=>({data:(recovered?threads.slice(1):threads).map(thread=>({...thread,status:{type:turns.get(thread.id)?'active':'idle'}})),nextCursor:null});
 const tabs: { id: string; threadId: string | null; title?: string }[]=threads.map(thread=>({id:`tab-${thread.id}`,threadId:thread.id,title:thread.name}));tabs.splice(1,0,{id:'empty',threadId:null});
 const active=tabs.at(-1);assert.ok(active);const f=await fixture({threads,routes,colorScheme,storage:{'elpis-chat-tabs-v1':JSON.stringify({tabs,activeId:active.id})}});
 const tab=async (id: string)=>{const thread=threads.find(t=>t.id===id);assert.ok(thread);await f.page.getByRole('tablist',{name:'Chat tabs'}).getByRole('tab',{name:thread.name,exact:true}).click();await f.page.getByText(`${recovered?'Recovered':'Before'} ${id}`,{exact:true}).waitFor();};
 try{
  for(const thread of threads){await tab(thread.id);await f.page.getByRole('button',{name:'Stop response',exact:true}).waitFor();}
  await run({...f,threads,turns,reads,routes,tab,recover:()=>{recovered=true;}});
  assert.deepEqual(f.errors,[]);
 }finally{
  if(process.env.ELPIS_RECONNECT_SHOTS){await fs.mkdir(process.env.ELPIS_RECONNECT_SHOTS,{recursive:true});await f.page.screenshot({path:path.join(process.env.ELPIS_RECONNECT_SHOTS,`${colorScheme}.png`)});}
  await f.close();
 }
}
async function eventually<T>(check: () => T | Promise<T>): Promise<T>{const deadline=Date.now()+5000;while(true){try{return await check();}catch(error){if(Date.now()>deadline)throw error;await new Promise(resolve=>setTimeout(resolve,25));}}}

test('A125 reconnect re-reads the first, middle and last open chats and clears missed turn ends',()=>reconnectChats(async f=>{
 await f.composer.fill('Draft survives reconnect');
 const before=f.reads.length;
 f.emit('connection',{connected:false});
 await f.page.getByRole('status').filter({hasText:'Reconnecting to Elpis'}).waitFor();
 const stop=f.page.getByRole('button',{name:'Stop response',exact:true});
 assert.equal(await stop.isDisabled(),true);await stop.evaluate(button=>button.click());
 for(const thread of f.threads)f.turns.set(thread.id,null);
 f.recover();f.emit('connection',{connected:true});
 await f.page.getByText('Recovered chat-c',{exact:true}).waitFor();
 await eventually(()=>assert.deepEqual(new Set(f.reads.slice(before)),new Set(f.threads.map(t=>t.id)),'every open chat must be read after reconnect, including the off-page first tab'));
 for(const thread of f.threads){await f.tab(thread.id);await eventually(async()=>assert.equal(await f.page.getByRole('button',{name:'Stop response',exact:true}).count(),0));}
 assert.equal(await draftValue(f.composer),'Draft survives reconnect');
 assert.equal(f.posts.filter(post=>/\/(turns|interrupt)$/.test(post.path)).length,0,'offline Stop and recovery never send runtime mutations');
}));

test('A125 reopening a chat clears a turn whose end was missed while another chat was shown',()=>reconnectChats(async f=>{
 f.turns.set('chat-a',null);
 await f.tab('chat-a');
 await eventually(async()=>assert.equal(await f.page.getByRole('button',{name:'Stop response',exact:true}).count(),0,'an authoritative idle resume clears the old active turn'));
}));

test('A125 transport reconnect recovers background chats even from an empty tab and isolates read errors',()=>reconnectChats(async f=>{
 await f.page.getByRole('button',{name:'New chat tab',exact:true}).click();
 const before=f.reads.length;
 f.routes['/api/threads/chat-b/resume']=()=>{f.reads.push('chat-b');return {__http:503,error:{message:'Recovery read refused'}};};
 f.routes['/api/threads']=()=>({__http:503,error:{message:'List unavailable'}});
 f.turns.set('chat-a',null);f.turns.set('chat-c',null);f.recover();
 f.disconnectEvents();
 await f.page.getByRole('status').filter({hasText:'Reconnecting to Elpis'}).waitFor();
 await eventually(()=>assert.deepEqual(new Set(f.reads.slice(before)),new Set(f.threads.map(t=>t.id)),'a failed list or sibling read must not block the other open chats'));
 assert.equal(await f.shown(),null,'recovery must leave the empty tab selected');
 await f.tab('chat-a');
 await eventually(async()=>assert.equal(await f.page.getByRole('button',{name:'Stop response',exact:true}).count(),0));
 await f.tab('chat-b');
 await f.page.getByRole('button',{name:'Stop response',exact:true}).waitFor();
 await f.page.getByText(/Not following live .*Recovery read refused/).waitFor();
}, 'dark'));

test('A125 a refused history read does not prevent authoritative turn recovery',()=>reconnectChats(async f=>{
 f.routes['/api/threads/chat-c']=()=>({__http:503,error:{message:'History unavailable'}});
 f.emit('connection',{connected:false});
 await f.page.getByRole('status').filter({hasText:'Reconnecting to Elpis'}).waitFor();
 for(const thread of f.threads)f.turns.set(thread.id,null);
 f.emit('connection',{connected:true});
 await eventually(async()=>assert.equal(await f.page.getByRole('button',{name:'Stop response',exact:true}).count(),0,'resume still runs when history cannot be read'));
 await f.page.getByText(/Not following live .*History unavailable/).waitFor();
}));

test('a chat shows its restored project on the first resume even when idle arrives earlier',()=>reconnectChats(async f=>{
 const chip=f.page.getByRole('button',{name:'Change folder',exact:true});
 const stop=f.page.getByRole('button',{name:'Stop response',exact:true});
 await f.composer.fill('Unsent review question');
 f.routes['/api/threads/chat-c/resume']=async()=>{
  f.emit('message',{method:'thread/status/changed',params:{threadId:'chat-c',status:{type:'idle'}}});
  await stop.waitFor({state:'hidden'});
  return {thread:{...f.threads[2],cwd:'/projects/handbook',status:{type:'active'}},activeTurnId:'obsolete'};
 };
 f.emit('connection',{connected:false});
 await f.page.getByRole('status').filter({hasText:'Reconnecting to Elpis'}).waitFor();
 f.emit('connection',{connected:true});
 await eventually(async()=>assert.match(await chip.innerText(),/handbook/));
 assert.equal(await stop.count(),0);
 f.emit('message',{method:'thread/settings/updated',params:{threadId:'chat-c',threadSettings:{cwd:'/projects/revised'}}});
 await eventually(async()=>assert.match(await chip.innerText(),/revised/));
 assert.equal(await draftValue(f.composer),'Unsent review question');
}));

test('A125 a delayed idle recovery cannot erase a newer live turn',()=>reconnectChats(async f=>{
 let entered: () => void = () => { throw Error('Entry is unavailable'); },release: () => void = () => { throw Error('Release is unavailable'); };const started=new Promise<void>(resolve=>{entered=resolve;}),hold=new Promise<void>(resolve=>{release=resolve;});
 f.routes['/api/threads/chat-c/resume']=async()=>{f.reads.push('chat-c');entered();await hold;return {thread:{...f.threads[2],status:{type:'idle'}},activeTurnId:null};};
 f.emit('connection',{connected:false});
 await f.page.getByRole('status').filter({hasText:'Reconnecting to Elpis'}).waitFor();
 try{
  f.emit('connection',{connected:true});await started;
  f.emit('message',{method:'turn/started',params:{threadId:'chat-c',turn:{id:'newer-live-turn'}}});
  f.emit('message',{method:'item/completed',params:{threadId:'chat-c',turnId:'newer-live-turn',item:{id:'newer-item',type:'agentMessage',text:'New live event reached the page'}}});
  await f.page.getByText('New live event reached the page',{exact:true}).waitFor();
  const response=f.page.waitForResponse(reply=>new URL(reply.url()).pathname==='/api/threads/chat-c/resume');release();await (await response).finished();
  await f.page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(await f.page.getByRole('button',{name:'Stop response',exact:true}).count(),1,'a newer live turn remains running');
 }finally{release();}
}));

test('A125 initial stream subscription catches a turn that ended during startup',async()=>{
 const thread={id:'chat-a',name:'Startup recovery',status:{type:'active'},desktopAccess:{writable:true}};let reads=0;
 const f=await fixture({threads:[thread],storage:{'elpis-last-chat':'chat-a'},routes:{
  '/api/threads/chat-a/resume':()=>({thread:{...thread,status:{type:++reads===1?'active':'idle'}},activeTurnId:reads===1?'startup-turn':null})
 }});
 try{await eventually(()=>assert.ok(reads>=2,'the stream must re-read the state after the initial resume'));await eventually(async()=>assert.equal(await f.page.getByRole('button',{name:'Stop response',exact:true}).count(),0));assert.deepEqual(f.errors,[]);}
 finally{await f.close();}
});

test('a dropped second history read is retried without repeating the live subscription',()=>reconnectChats(async f=>{
 const key='/api/threads/chat-c', read=f.routes[key]!;
 let calls=0;
 const before=f.reads.filter(id=>id==='chat-c').length;
 f.routes[key]=()=>{
  calls++;
  if(calls===1)return {thread:f.threads[2],data:[],nextCursor:null};
  if(calls===2)return {__http:503,error:{message:'Interrupted reread'}};
  return read();
 };
 await f.composer.fill('Keep this draft');
 f.emit('connection',{connected:false});
 await f.page.getByRole('status').filter({hasText:'Reconnecting to Elpis'}).waitFor();
 f.recover();
 f.emit('connection',{connected:true});
 const notice=f.page.getByText(/Not following live .*Interrupted reread/);
 await notice.waitFor();
 await notice.waitFor({state:'hidden',timeout:8500});
 await f.page.getByText('Recovered chat-c',{exact:true}).waitFor();
 assert.equal(f.reads.filter(id=>id==='chat-c').length,before+1);
 assert.equal(await draftValue(f.composer),'Keep this draft');
}));

test('a failed live subscription retries without another connection event or resending the draft',()=>reconnectChats(async f=>{
 let calls=0;
 await f.page.route('**/api/threads/chat-c/resume',route=>
  ++calls===1?route.abort('internetdisconnected'):route.continue());
 await f.composer.fill('Unsent first line');
 f.emit('connection',{connected:false});
 await f.page.getByRole('status').filter({hasText:'Reconnecting to Elpis'}).waitFor();
 f.turns.set('chat-c',null);
 f.emit('connection',{connected:true});
 const notice=f.page.getByText(/Not following live .*Could not reach Elpis/);
 await notice.waitFor();
 await f.composer.fill('Unsent edits while reconnecting');
 f.recover();
 await notice.waitFor({state:'hidden',timeout:8500});
 await f.page.getByText('Recovered chat-c',{exact:true}).waitFor();
 assert.equal(calls,2);
 assert.equal(await draftValue(f.composer),'Unsent edits while reconnecting');
 assert.equal(await f.page.getByRole('button',{name:'Stop response',exact:true}).count(),0);
 assert.equal(f.posts.filter(post=>/\/(turns|interrupt)$/.test(post.path)).length,0);
}));

test('a missed history read heals without subscribing twice',()=>reconnectChats(async f=>{
 const key='/api/threads/chat-c', read=f.routes[key]!;
 let failed=false;
 f.routes[key]=()=>{if(failed)return read();failed=true;return {__http:503,error:{message:'Missed snapshot'}};};
 const before=f.reads.filter(id=>id==='chat-c').length;
 f.emit('connection',{connected:false});
 await f.page.getByRole('status').filter({hasText:'Reconnecting to Elpis'}).waitFor();
 f.recover();
 f.emit('connection',{connected:true});
 const notice=f.page.getByText(/Not following live .*Missed snapshot/);
 await notice.waitFor();
 await f.page.getByText('Recovered chat-c',{exact:true}).waitFor({timeout:8500});
 await notice.waitFor({state:'hidden'});
 assert.equal(f.reads.filter(id=>id==='chat-c').length,before+1);
}));

test('switching chats while the live retry is pending keeps both drafts and the current chat',()=>reconnectChats(async f=>{
 const key='/api/threads/chat-c/resume', resume=f.routes[key]!;
 let release!:()=>void;
 const hold=new Promise<void>(resolve=>{release=resolve;});
 let attempts=0;
 f.routes[key]=async()=>{
  if(++attempts===1)return {__http:503,error:{message:'Brief interruption'}};
  if(attempts===2)await hold;
  return resume();
 };
 try{
  await f.composer.fill('Private draft C');
  f.emit('connection',{connected:false});
  await f.page.getByRole('status').filter({hasText:'Reconnecting to Elpis'}).waitFor();
  f.emit('connection',{connected:true});
  await f.page.getByText(/Not following live .*Brief interruption/).waitFor();
  await f.page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await eventually(()=>assert.equal(attempts,2));
  await f.tab('chat-a');
  await f.composer.fill('Other draft A');
  release();
  await f.page.getByText('Before chat-a',{exact:true}).waitFor();
  assert.equal(await draftValue(f.composer),'Other draft A');
  await f.tab('chat-c');
  assert.equal(await draftValue(f.composer),'Private draft C');
  await f.page.getByText(/Not following live/).waitFor({state:'hidden'});
 }finally{release();}
}));

test('opening an uncached chat offline recovers its transcript without reopening or sending',async()=>{
 let offline=true;
 const thread={id:'chat-b',name:'Write the docs',status:{type:'idle'},model:'sol',modelProvider:'openai'};
 const f=await fixture({routes:{
  '/api/threads/chat-b':()=>offline?{__http:503,error:{message:'Offline history'}}:{
   thread,data:[{turnId:'turn',item:{id:'reply',type:'agentMessage',text:'Now connected'}}],nextCursor:null,
  },
 }});
 try{
  await f.open('chat-b');
  const notice=f.page.getByText(/Not following live .*Offline history/);
  await notice.waitFor();
  await f.composer.fill('Unsent offline');
  offline=false;
  await f.page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await f.page.getByText('Now connected',{exact:true}).waitFor();
  await notice.waitFor({state:'hidden'});
  assert.equal(await draftValue(f.composer),'Unsent offline');
  assert.equal(f.posts.filter(post=>post.path.endsWith('/turns')).length,0);
  assert.deepEqual(f.errors,[]);
 }finally{await f.close();}
});

test('a permission refusal does not repeat the rejected request when connectivity returns',()=>reconnectChats(async f=>{
 let attempts=0;
 f.routes['/api/threads/chat-c/resume']=()=>{attempts++;return {__http:403,error:{message:'Access refused'}};};
 await f.composer.fill('Keep this private');
 f.emit('connection',{connected:false});
 await f.page.getByRole('status').filter({hasText:'Reconnecting to Elpis'}).waitFor();
 f.emit('connection',{connected:true});
 const notice=f.page.getByText(/Not following live .*Access refused/);
 await notice.waitFor();
 f.recover();
 await f.page.evaluate(()=>window.dispatchEvent(new Event('online')));
 await f.page.getByText('Recovered chat-c',{exact:true}).waitFor();
 assert.equal(attempts,1);
 assert.equal(await notice.isVisible(),true);
 assert.equal(await draftValue(f.composer),'Keep this private');
}));
