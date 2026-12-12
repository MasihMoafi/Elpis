import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import type { FrameLocator, Page } from 'playwright-core';
const require = createRequire(import.meta.url);
type App = { page: Page; home: string };
const {startApp,stopApp,skipFirstRun}: {
  startApp(opts: {app:string; port:number; engine:string; seed:string; env?:NodeJS.ProcessEnv}):Promise<App>;
  stopApp(app:App):Promise<void>;
  skipFirstRun(page:Page):Promise<void>;
} = require('./real-app.cts');
const {seedChats}: {seedChats(home:string,chats:{key:string;name:string;text:string;minutesAgo:number;cwd:string}[]):{a:string}}=require('./seed-chats.cts');
const seed=fs.mkdtempSync('/tmp/seed-'), cwd=seed+'/Atlas';
function git(...args:string[]) {return execFileSync('git',args,{cwd,encoding:'utf8'}).trim();}
function project() {
  fs.mkdirSync(cwd);
  git('init','-qb','main');
  git('config','user.name','Local'); git('config','user.email','example@example.invalid');
  fs.mkdirSync(cwd+'/src');
  fs.writeFileSync(cwd+'/src/start.js','const value = 1;\n');
  fs.writeFileSync(cwd+'/README.md','Sample\n');
  git('add','README.md','src/start.js');
  git('commit','-qm','Improve startup');
  fs.copyFileSync(cwd+'/src/start.js',cwd+'/src/copy.js');
  git('add','src/copy.js'); git('commit','-qm','Improve menu '+ 'with a very long title '.repeat(7));
  git('update-ref','refs/remotes/origin/main','HEAD');
  git('symbolic-ref','refs/remotes/origin/HEAD','refs/remotes/origin/main');
  return seedChats(seed,[{key:'a',name:'Review Atlas',text:'Look at my project',minutesAgo:1,cwd}]).a;
}

async function shot(page:Page, label:string) {
  await page.waitForTimeout(300);
  await page.screenshot({path:process.env.SHOTS+'/'+label+'.png',animations:'disabled'});
}
const nav = (page:Page,name:string) => page.locator('.nav-list').getByRole('button',{name,exact:true}).click();
const click = (frame:FrameLocator,name:string) => frame.getByRole('button',{name,exact:true}).click();
async function open(page: Page, id:string) {
  await page.locator('.startup-splash').waitFor({state:'detached',timeout:45000});
  await skipFirstRun(page);
  await page.setViewportSize({width:1100,height:760});
  await page.locator('.thread-row[data-thread-id="'+id+'"]').first().click();
  await nav(page,'Observability');
  await page.getByRole('radio',{name:'Codebase',exact:true}).click();
  const frame=page.frameLocator('iframe[title="Codebase"]');
  await frame.getByRole('heading',{level:1}).waitFor({timeout:15000});
  return frame;
}
async function reports(page:Page, frame: FrameLocator) {
  const small=(page.viewportSize()?.width ?? 1100)<900;
  for(const name of ['Code','Churn','Docs','Worktrees','Code review','Readiness','Duplicates','Outcomes']){
    await click(frame,name);
    await shot(page,(small?'compact-':'section-')+name);
    const layout=await frame.getByRole('heading',{level:1}).evaluate(el=>{
      const r=el.getBoundingClientRect();
      return {width:innerWidth,height:innerHeight,x:r.x,top:r.top,bottom:r.bottom,visible:document.elementFromPoint(r.x+2,r.y+2)===el};
    });
    console.log(name,layout);
    assert.ok(layout.visible && layout.top>=0 && layout.bottom<=layout.height);
  }
  await frame.getByRole('button',{name:'Outcomes',exact:true}).press('ArrowRight');
  await frame.getByRole('main',{name:'Code review'}).waitFor();
  await page.keyboard.press('ArrowLeft');
  await frame.getByRole('main',{name:'Outcomes'}).waitFor();
}
async function observe(page:Page,f:FrameLocator){
  await click(f,'Record outcome');
  const picker=f.getByRole('combobox',{name:'Change'});
  await picker.click();
  const search=f.getByLabel('Find a change');
  await search.fill('nowhere');
  await f.getByText(/No matching changes/).waitFor();
  await shot(page,'no-match');
  assert.equal(await f.getByRole('option').count(),0);
  await search.fill('startup');
  await f.getByRole('option',{name:/Improve startup/}).click();
  const evidence=f.getByLabel('Evidence',{exact:true});
  await f.getByRole('radio',{name:'Passed',exact:true}).click();
  await f.getByRole('radio',{name:'Met',exact:true}).click();
  await click(f,'Save outcome');
  await f.getByText('Add evidence for the result.').waitFor();
  await evidence.fill('باز شدن در ۱.۵ ثانیه');
  await f.getByLabel('Human minutes').fill('12');
  await f.getByLabel('Spend in dollars').fill('0');
  await click(f,'Docs'); await click(f,'Outcomes');
  assert.match(await picker.innerText(),/Improve startup/);
  assert.equal(await evidence.inputValue(),'باز شدن در ۱.۵ ثانیه');
  await shot(page,'resumed');
  await click(f,'Save outcome');
  await f.getByText('12 min per success (1/1)').waitFor();
  await click(f,'Record outcome');
  await picker.click();
  await f.getByRole('option',{name:/Improve menu/}).click();
  await f.getByRole('radio',{name:'Passed',exact:true}).click();
  await f.getByRole('radio',{name:'Missed',exact:true}).click();
  await evidence.fill('Menus opened but users needed four clicks');
  await f.getByLabel('Human minutes').fill('8');
  await shot(page,'long');
  await click(f,'Save outcome');
  await f.getByText('20 min per success (1/2)').waitFor();
  await shot(page,'comparison');
}
async function board(page:Page) {
  await page.setViewportSize({width:1100,height:760});
  await nav(page,'Love Spot');
  const del=page.getByRole('button',{name:'Delete current page'});
  await page.getByRole('button',{name:'New page',exact:true}).click();
  const model=page.getByRole('group',{name:"Matilda's model"}).getByRole('combobox');
  for(const width of [1450,1101,1100,900,820]){
    await page.setViewportSize({width,height:730});await shot(page,'love-'+width);
    const a=await del.boundingBox(),b=await model.boundingBox();
    console.log('Board',width,a,b);
    assert.ok(a && b && a.x+a.width<b.x);
    assert.equal((await model.innerText()).trim(),'Model');
    await del.focus();
    await page.keyboard.press('Enter');
    const dialog=page.getByRole('alertdialog');
    await dialog.waitFor();
    await page.keyboard.press('Tab');
    assert.ok(await dialog.evaluate(el=>el.contains(document.activeElement)));
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'detached'});
    await del.click({timeout:3500});
    await dialog.getByRole('button',{name:'Cancel'}).click();
    assert.match(await page.getByRole('button',{name:'Pages',exact:true}).innerText(),/Page 2/);
  }
}
test('report and board in the packaged window',async t=>{
  const id=project();
  const {ELPIS_TEST_APP:app,ELPIS_TEST_ENGINE:engine}=process.env;
  assert.ok(app && engine);
  let live=await startApp({app,engine,seed,port:9453});
  t.after(async()=>stopApp(live));
  const frame=await open(live.page,id).catch(async e=>{await shot(live.page,'load-error'); throw e});
  await t.test('all reports immediately visible and keyboard navigation',async()=>reports(live.page,frame));
  await t.test('edit, restore draft, save and compare',async()=>{
    try {await click(frame,'Outcomes');await observe(live.page,frame)}
    catch(e){await shot(live.page,'edit-error'); throw e}
  });
  await t.test('data and zero cost persist across restart',async()=>{
    const home=live.home;
    await stopApp(live);
    live=await startApp({app,engine,seed:'',port:9453,env:{ELPIS_E2E_HOME:home}});
    const fresh=await open(live.page,id);
    await click(fresh,'Outcomes');
    await live.page.getByRole('button',{name:'Use dark theme',exact:true}).click();
    await shot(live.page,'dark');
    await fresh.getByText('$0.00 per success (1/1)').waitFor();
    await fresh.getByText('20 min per success (1/2)').waitFor();
    for (const [width, height, size] of [[1450,900,'wide'],[780,610,'narrow']] as const) {
      await live.page.setViewportSize({width,height});
      await shot(live.page,size);
      const h=await fresh.getByRole('heading',{level:1}).boundingBox();
      const nav=await fresh.getByRole('button',{name:'Code',exact:true}).boundingBox();
      const table=await fresh.getByRole('table').first().boundingBox();
      console.log('Report edges',width,nav?.x,h?.x,table?.x);
      assert.ok(h && nav && table && Math.abs(h.x-nav.x)<1.5 && Math.abs(h.x-table.x)<1.5);
    }
    await reports(live.page,fresh);
    await click(fresh,'Worktrees');await shot(live.page,'worktrees-narrow');
    await click(fresh,'Outcomes');await click(fresh,'Record outcome');await shot(live.page,'narrow-editor');
    await click(fresh,'Clear outcome');await click(fresh,'Cancel');await click(fresh,'Back to comparison');
    await fresh.getByText('20 min per success (1/2)').waitFor();
    await click(fresh,'Record outcome');
    await click(fresh,'Clear outcome'); await click(fresh,'Remove outcome');
    await fresh.getByText('Outcome cleared').waitFor();
    await shot(live.page,'cleared');
    await live.page.reload();
    const restored=await open(live.page,id);
    await click(restored,'Outcomes');
    await restored.getByRole('button',{name:/Improve startup/}).waitFor();
    assert.equal(await restored.getByRole('button',{name:/Improve menu/}).count(),0);
    await restored.getByText('12 min per success (1/1)').waitFor();
  });
  await t.test('board actions work at each size',async()=>board(live.page));
  assert.equal(git('status','--porcelain'),'');
});
