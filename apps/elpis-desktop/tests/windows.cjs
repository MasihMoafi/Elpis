const fs = require('node:fs'), { execFileSync } = require('node:child_process');
const { startApp, stopApp, skipFirstRun } = require('./real-app.cts');
const { seedChats } = require('./seed-chats.cts');
const { openSettings, leaveSettings } = require('./controls.cts');
const seed = fs.mkdtempSync('/tmp/seed-'), cwd = seed + '/Atlas', shots = process.env.SHOTS;
const git = (...args) => execFileSync('git', args, {cwd, encoding:'utf8'}).trim();
fs.mkdirSync(cwd);
git('init','-qb','main');
git('config','user.name','Local'); git('config','user.email','example@example.invalid');
fs.mkdirSync(cwd+'/src');
fs.writeFileSync(cwd+'/src/start.js','const value = 1;\n');
fs.writeFileSync(cwd+'/README.md','Sample\n');
git('add','README.md','src/start.js');
git('commit','-qm','Improve startup');
const early = git('rev-parse','HEAD');
fs.copyFileSync(cwd+'/src/start.js',cwd+'/src/copy.js');
git('add','src/copy.js'); git('commit','-qm','Improve menu '+ 'with a very long title '.repeat(7));
git('update-ref','refs/remotes/origin/main','HEAD');
git('symbolic-ref','refs/remotes/origin/HEAD','refs/remotes/origin/main');
const id = seedChats(seed,[{key:'a',name:'Review Atlas',text:'Look at my project',minutesAgo:1,cwd}]).a;
const failures = [];
async function check(label, run) {
  try { await run(); console.log('PASS',label); }
  catch(e) { failures.push(label); console.log('FAILED',label,e.message.slice(0,480)); }
}
async function run(){
 const app = await startApp({app: process.env.ELPIS_TEST_APP,engine:process.env.ELPIS_TEST_ENGINE,seed,port:9453});
 const p = app.page;
 const shot=async label=>{await p.waitForTimeout(380); await p.screenshot({path:shots+'/'+label+'.png',animations:'disabled'});};
 try {
  await p.locator('.startup-splash').waitFor({state:'detached',timeout:45000});
  await skipFirstRun(p); p.setDefaultTimeout(4500);
  p.on('pageerror', e=>console.log('Page error',e.message));
  const size=async (width,height)=>{await p.setViewportSize({width,height});await p.waitForTimeout(300)};
  await size(1100,760);
  await p.locator('.thread-row[data-thread-id="'+id+'"]').first().click();
  await shot('conversation');
  const nav = name=>p.locator('.nav-list').getByRole('button',{name,exact:true}).click();
  await nav('Observability'); await shot('trajectory');
  const radio=name=>p.getByRole('radio',{name,exact:true}).click();
  await radio('Smart Prune'); await shot('prune'); await radio('Codebase');
  const f=p.frameLocator('iframe[title="Codebase"]');
  const section=name=>f.getByRole('button',{name:new RegExp('^'+name)}).first().click();
  const label=name=>f.getByLabel(name,{exact:true});
  await check('codebase opens from a project chat',async()=>{
   await f.getByRole('heading',{level:1}).waitFor({timeout:15000});
   for(const name of ['Code','Churn','Docs','Worktrees','Code review','Readiness','Duplicates','Outcomes']){
    await section(name);
    await shot('section-'+name);
    const layout=await f.locator('main').evaluate(el=>({width:innerWidth,height:innerHeight,overflow:document.documentElement.scrollWidth-innerWidth,top:Math.round(el.getBoundingClientRect().top)}));
    console.log(name,layout);
    if(layout.overflow>1 || layout.top>layout.height/3) failures.push(name+' report visibility');
   }
   await check('edit is reachable in the visible area',async()=>{
    const r=await label('Behavior check').evaluate(e=>e.getBoundingClientRect().top<innerHeight);
    if(!r)throw Error('check below the fold');
   });
   const search=f.getByRole('searchbox');
   await label('Change').selectOption(early);
   await label('Evidence').fill('Opened in 1.5 seconds');
   await shot('editor');
   await section('Docs'); await section('Outcomes');
   await check('unfinished observation survives section navigation',async()=>{
    if(await label('Evidence').inputValue()!=='Opened in 1.5 seconds')throw Error('draft or selection lost');
   });
   await search.fill('no matching title');
   await check('empty search prevents stray input',async()=>{
    if(await label('Evidence').isEnabled())throw Error('orphaned editor still active');
   });
   await shot('no-match'); await search.fill('');
   await label('Change').selectOption(early);
   await label('Behavior check').selectOption('passed');
   await label('User target').selectOption('met');
   await label('Evidence').fill('Opened in 1.5 seconds');
   await label('Human minutes').fill('12');
   await label('Spend in dollars').fill('0');
   await f.getByRole('button',{name:'Save outcome'}).click();
   await f.getByText('12 min per success (1/1)').waitFor();
   await size(1450,900);
   await section('Outcomes'); await shot('wide');
   await size(780,610); await section('Outcomes'); await shot('narrow');
   await label('Evidence').click(); await shot('narrow-editor');
  });
  await size(1100,760);
  for(const name of ['Lab','Workflows','Love Spot','Elpis','Customize','New chat']){
   await check(name,async()=>{await nav(name);await shot('view-'+name); console.log(name,(await p.locator('main').first().innerText()).slice(0,155));});
  }
  await check('Settings',async()=>{
   await openSettings(p);
   const tabs=p.locator('aside').getByRole('tab');
   console.log('settings tabs',await tabs.allTextContents());
   for (let i=0;i<await tabs.count();i++){
    await tabs.nth(i).click();await shot('settings-'+i);
    console.log('setting',i,await p.locator('body').evaluate(el=>el.scrollWidth-innerWidth));
   }
   await leaveSettings(p);
  });
  if(git('status','--porcelain'))throw Error('project changed');
  console.log('Results',failures);
  if(failures.length)process.exitCode=1;
 }catch(e){await shot('failed');throw e}finally{await stopApp(app)}
}
run().catch(e=>{console.error(e);process.exitCode=1});
