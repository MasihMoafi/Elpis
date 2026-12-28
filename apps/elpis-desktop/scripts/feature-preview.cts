const { fixture, THREADS } = require('../tests/parity-fixture.cts');
const { report } = require('../tests/codebase-report-fixture.cts');
const {openCanvas} = require('../tests/canvas-fixture.cts');
const fs = require('node:fs/promises');
const assert = require('node:assert/strict');
const screen = {width:1376,height:776,deviceScaleFactor:1.8,colorScheme:'light'};
const preferences = {
  selectedPalette:'palette-teal', accent:'violet', interfaceSize:'s', interfaceFont:'serif',
  chatFont:'serif', transcriptSize:'m', cornerStyle:'rounded', transcriptWidth:'compact',
  codeSize:'m', zenMode:true,
};
const appearance = {'elpis-theme':'light','elpis-preferences-v1':JSON.stringify(preferences)};
async function verifyTheme(p,name) {
  const values=await p.evaluate(async()=>{
    await document.fonts.ready;
    const shell=document.querySelector('.app-shell');
    const style=getComputedStyle(shell),root=document.documentElement;
    const colors=Object.fromEntries(['primary','background','card','foreground','accent-text','muted-foreground']
      .map(key=>[key,style.getPropertyValue('--'+key).trim().toLowerCase()]));
    const child=document.querySelector('iframe')?.contentDocument?.body;
    const prefs=JSON.parse(localStorage.getItem('elpis-preferences-v1'));
    return {colors,font:style.fontFamily,size:style.fontSize,palette:root.dataset.customPalette,
      corners:root.dataset.corners,accent:root.dataset.accent,light:!root.classList.contains('dark'),
      viewport:[innerWidth,innerHeight],scale:devicePixelRatio,reduced:matchMedia('(prefers-reduced-motion: reduce)').matches,
      sidebar:document.querySelector('.sidebar').getBoundingClientRect().width,workspaceX:document.querySelector('.workspace').getBoundingClientRect().x,
      embedded:child?{background:getComputedStyle(child).backgroundColor,font:getComputedStyle(child).fontFamily}:null,
      saved:Object.fromEntries(['selectedPalette','accent','interfaceSize','interfaceFont','chatFont','transcriptSize','cornerStyle','transcriptWidth','codeSize','zenMode'].map(k=>[k,prefs[k]]))};
  });
  console.log(name,JSON.stringify(values));
  await fs.writeFile('preview/'+name+'-appearance.json',JSON.stringify(values,null,2));
  assert.deepEqual(values.colors,{primary:'#146b67',background:'#f4faf9',card:'#ffffff',foreground:'#173634','accent-text':'#146b67','muted-foreground':'#4e6d6b'});
  assert.deepEqual(values.saved,preferences);
  assert.deepEqual(values.viewport,[1376,776]);
  assert.ok(values.light && values.reduced && Math.abs(values.scale-1.8)<0.001);
  assert.equal(values.size,'11.375px');
  assert.match(values.font,/ui-serif.*Iowan Old Style.*Source Serif 4.*Georgia.*DejaVu Serif.*serif/);
  assert.equal(values.corners,'rounded');
  assert.equal(values.workspaceX,261);
}
const project = { root: '/work/Atlas', name: 'Atlas', usedAt: 1, hasLedger: true, committedAt: 1 };
const task = (id, title, status, priority, needs, note, area = 'Release guide') =>
  ({id, title, status, priority, needs, note, area});
const tasks = [
  task('draft', 'Draft the guide', 'Live', 1, [], 'The setup steps are ready for review.'),
  task('links', 'Check links', 'Verify', 0, ['draft'], 'Two links changed. Check both destinations before review.'),
  task('examples', 'Run examples', 'Open', 1, ['draft'], 'Run the quick start in a clean folder.'),
  task('review', 'Review the guide', 'Open', 0, ['links', 'examples'], 'Check the links and examples before approving the guide.'),
  task('publish', 'Publish the guide', 'Open', 1, ['review'], 'Publish the reviewed guide with the release.'),
  task('icons', 'Export icons', 'Tested', 2, [], 'Check icon sizes in both themes.', 'Design'),
  task('art', 'Refresh screenshots', 'Open', 2, ['icons'], 'Capture the new project view.', 'Design'),
];
const files = ['tests/map.test.ts','src/map.ts','src/graph.ts','src/sidebar.ts','tests/links.test.ts','src/guide.ts'];
const stats = {
  ...report('Atlas'),
  code: [['lib',6250,36],['components',4360,25],['tests',3140,22],['bridge',1820,9],['scripts',780,6]].map(([k,v,n])=>({k,v,d:n+' files'})),
  churnFiles: files.map((name,i)=>[name, [408,760,337,511,119,252][i]]),
  churnLog: Array.from({length:84},(_,i)=>[new Date(Date.now()-i*86400000).toISOString().slice(0,10),
    [[i%6, 8+(i*19)%57],[(i+2)%6, 2+Math.floor(85*Math.sin(i/6)**2)]]]),
};
async function sampleTrajectory() {
  const { project: projectRollout } = await import('../bridge/trajectory-projection.mts');
  const log = [];
  function record(ms, type, payload) {
    log.push(JSON.stringify({timestamp:new Date(Date.UTC(2026,10,5,10)+ms).toISOString(),type,payload}));
  }
  record(0,'session_meta',{id:'chat-a',cwd:project.root,model_provider:'openai',base_instructions:{text:'Check the release guide.'}});
  record(0,'turn_context',{model:'gpt-6.1-sol'});
  const turns = [
    ['Check the links in the release guide.', 'All 14 links point to live pages.', 8400, 0, 56, 4100],
    ['Did both examples pass?', 'The second example failed. The sample file is missing.', 9240, 7800, 64, 3400],
    ['How do I fix it?', 'Restore the sample file, then rerun the second example.', 10160, 8900, 78, 2800],
  ];
  turns.forEach(([prompt,answer,input,cached,output,duration],i)=>{
    const start=i*30000;
    record(start,'event_msg',{type:'task_started',model_context_window:128000});
    record(start+50,'response_item',{type:'message',role:'user',content:[{type:'input_text',text:prompt}]});
    record(start+duration,'response_item',{type:'message',role:'assistant',content:[{type:'output_text',text:answer}]});
    record(start+duration,'token_usage_record',{usage:{input_tokens:input,cached_input_tokens:cached,cache_write_input_tokens:0,output_tokens:output,reasoning_output_tokens:8,total_tokens:input+output}});
    record(start+duration+50,'event_msg',{type:'task_complete',time_to_first_token_ms:600});
  });
  return projectRollout(log.join('\n'));
}
const ask='Did both examples pass?';
const reply='The first passed. The second needs sample.csv.';
async function mapFixture() {
  const {sessionMail}=await import('../bridge/session-mail.mts');
  const {messagePage}=await import('../bridge/roadmap-messages.mts');
  const home=await fs.mkdtemp('/tmp/elpis-note-');
  const a='12345678-0000-7000-8000-0123456789ab',b='12345678-0000-7000-8000-0123456789ac';
  const people=[[a,'Review the guide'],[b,'Run examples']];
  const mail=sessionMail({readThreadMetadata:async id=>({id,archived:false,status:{type:'idle'}})},home);
  for(const [from,to,text] of [[a,b,ask],[b,a,reply]]) {
    const sent=await mail(from,'session_message',{to,text});
    assert.equal(sent.startedTurn,false);
    const received=await mail(to,'session_inbox',{});
    assert.equal(received.messages[0].text,text);
    assert.equal(received.messages[0].from,from);
  }
  const history=await messagePage(home);
  assert.deepEqual(history.messages.map(m=>[m.from,m.to,m.text,m.opened]),[[b,a,reply,true],[a,b,ask,true]]);
  await fs.rm(home,{recursive:true,force:true});
  const nodes=people.map(([id,title])=>({id:'thread:'+id,threadId:id,title,kind:'agent',state:'idle'}));
  return fixture({...screen,cwd:project.root,readyThreadId:a,threads:people.map(([id,name])=>({...THREADS[0],id,name,preview:name})),
    storage:appearance,routes:{
      '/api/workflows/workspace':()=>({cwd:project.root}),
      '/api/sessions-map':()=>({nodes,edges:[]}),
      '/api/workflows/messages':()=>history,
    }});
}
async function capture(name) {
  const map=name==='team-map',board=name==='board',ledger=name==='release-ledger';
  const trajectory = name === 'trajectory';
  const chat = await sampleTrajectory();
  const f = map?await mapFixture():board?await openCanvas({tools:false,width:screen.width,height:screen.height,desktop:true}):await fixture({...screen, storage:appearance, cwd:project.root,
    threads:THREADS.map((t,i)=>i?t:{...t,name:'Release guide',preview:'Release guide'}), routes:{
    '/api/trajectory':()=>chat,
    '/api/codebase/projects':()=>({projects:[project], current:project.root}),
    '/api/codebase/ledger':()=>({name:project.name,tasks}),
    '/api/codebase/report':()=>stats,
  }});
  const p=f.page;
  try {
    p.setDefaultTimeout(11000);
    await p.emulateMedia({colorScheme:'light',reducedMotion:'reduce'});
    const workflows=p.locator('.nav-list').getByRole('button',{name:'Workflows',exact:true});
    const draw=p.getByRole('button',{name:'Draw from Ledger'});
    if(board) {
      const cdp=await p.context().newCDPSession(p);
      await cdp.send('Emulation.setDeviceMetricsOverride',{width:screen.width,height:screen.height,deviceScaleFactor:screen.deviceScaleFactor,mobile:false});
      await p.evaluate(values=>{for(const [k,v] of Object.entries(values))localStorage.setItem(k,v)},appearance);
      await p.reload();
      await p.locator('.nav-list').getByRole('button',{name:'Workflows',exact:true}).click();
      const plan=tasks.slice(0,4).map(t=>({...t,status:t.id==='draft'?'Open':t.status}));
      await p.route('**/api/codebase/ledger?**',r=>r.fulfill({json:{tasks:plan}}));
      await draw.waitFor();
    }
    if(map) await workflows.waitFor();
    if (trajectory) await f.open('chat-a');
    if(!map&&!board) await p.locator('.nav-list').getByRole('button',{name:ledger?'Ledger':'Observability',exact:true}).click();
    const timeline=p.frameLocator('iframe[title="Trajectory"]');
    const request=timeline.getByRole('button',{name:'Request #3',exact:true}).first();
    const frame=p.frameLocator('iframe[title="Codebase"]');
    const weeks=frame.locator('.source-weeks button');
    if(map||board) await p.waitForTimeout(300);
    else if(ledger) await p.locator('.ledger-rows [data-pick="review"]').click();
    else if(trajectory) await request.waitFor();
    else {
      await p.getByRole('radio',{name:'Codebase',exact:true}).click();
      await weeks.first().waitFor();
    }
    await p.waitForTimeout(600);
    const panel=map?{x:0,y:0,width:screen.width,height:screen.height}:await p.locator(board?'.workspace':'.observability').first().boundingBox();
    await verifyTheme(p,name);
    console.log(name,panel);
    await fs.mkdir(name);
    let count=0,x=panel.x+panel.width*0.58,y=panel.y+panel.height*0.45;
    await p.evaluate(()=>{
      const cursor=document.createElement('div');
      cursor.id='demo-pointer';
      cursor.style.cssText='position:fixed;pointer-events:none;z-index:2147483647;width:28px;height:28px;display:grid;place-items:center;transform:translate(-50%,-50%);border-radius:50%;background:#146b6726;box-shadow:0 0 0 1px #146b6799';
      cursor.innerHTML='<svg width="20" height="20" viewBox="0 0 20 20"><path d="M4 2L17 11L11 12L8 18Z" fill="white" stroke="#181818" stroke-width="1.4" stroke-linejoin="round"/></svg>';
      document.body.append(cursor);
    });
    async function shot(n=1,pressed=false) {
      await p.evaluate(({x,y,pressed})=>{
        Object.assign(document.querySelector('#demo-pointer').style,{left:x+'px',top:y+'px',background:pressed?'#146b67cf':'#146b6726'});
      },{x,y,pressed});
      const data=await p.screenshot({clip:panel});
      for(let i=0;i<n;i++) await fs.writeFile(name+'/'+String(count++).padStart(4,'0')+'.png',data);
    }
    async function choose(loc,hold=8) {
      await loc.scrollIntoViewIfNeeded();
      const b=await loc.boundingBox();
      await clickAt(b.x+b.width/2,b.y+b.height/2,hold,loc);
    }
    async function clickAt(cx,cy,hold,control,line){
      const sx=x,sy=y;
      for(let i=1;i<=5;i++){
        const t=(1-Math.cos(Math.PI*i/5))/2;
        x=sx+(cx-sx)*t;
        y=sy+(cy-sy)*t;
        await p.mouse.move(x,y);
        await shot();
      }
      if(control){await shot(2,true);await control.click()}else{
        // A hovered card or a fit animation can move the wire. Follow the visible stroke.
        for(let attempt=0;attempt<5;attempt++){
          const hit=await line.evaluate((el,{x,y})=>{
            const at=(x,y)=>document.elementFromPoint(x,y);
            const now=at(x,y);
            if(now===el)return {ok:true};
            for(const fraction of [.18,.82,.1,.9,.28,.72]){
              const pt=el.getPointAtLength(fraction*el.getTotalLength()).matrixTransform(el.getScreenCTM());
              if(at(pt.x,pt.y)===el)return {x:pt.x,y:pt.y,previous:now?.outerHTML.slice(0,100)};
            }
            throw Error('Wire is covered');
          },{x,y});
          console.log('Path inspection',hit);
          if(hit.ok){await shot(2,true);break;}
          x=hit.x;y=hit.y;
          await p.mouse.move(x,y);
          await shot();
        }
        assert.ok(await line.evaluate((el,{x,y})=>document.elementFromPoint(x,y)===el,{x,y}));
        await p.mouse.click(x,y);
      }
      for(let i=0;i<2;i++) await shot();
      await shot(hold);
    }
    await shot(10);
    if(map){
      await choose(workflows,5);
      await choose(p.getByRole('radio',{name:'Map',exact:true}),6);
      const line=p.locator('.react-flow__edge[aria-label="Messages from 12345678-0000-7000-8000-0123456789ab to 12345678-0000-7000-8000-0123456789ac"] .react-flow__edge-interaction');
      await line.waitFor({state:'attached'});
      await choose(p.getByRole('button',{name:/fit view/i}),6);
      await p.waitForTimeout(380);
      const panel=p.getByRole('region',{name:'Message exchange'});
      // Wait for the fitted graph to stop moving before aiming at the path.
      await line.evaluate(async el=>{
        let stable=0,prev;
        for(let i=0;i<80&&stable<6;i++) {
          await new Promise(resolve=>requestAnimationFrame(resolve));
          const cur=el.getScreenCTM().toString();
          stable=cur===prev?stable+1:0;prev=cur;
        }
      });
      const point=await line.evaluate(el=>{
        for(const fraction of [.14,.86,.24,.76,.06,.94,.33,.67]){
          const {x,y}=el.getPointAtLength(fraction*el.getTotalLength()).matrixTransform(el.getScreenCTM());
          if([-5,0,5].every(dx=>document.elementFromPoint(x+dx,y)===el))return {x,y};
        }
        throw Error('Cannot reach a visible point on the message path');
      });
      console.log('Clicking the actual path',point);
      await clickAt(point.x,point.y,2,null,line);
      await panel.getByText(ask,{exact:true}).waitFor();
      await panel.getByText('Opened by recipient',{exact:true}).waitFor();
      await shot(21);
      await choose(panel.getByRole('button',{name:'Newer message'}),2);
      await panel.getByText(reply,{exact:true}).waitFor();
      await panel.getByText('Opened by recipient',{exact:true}).waitFor();
      assert.equal(await panel.getByText(ask,{exact:true}).count(),0);
      await shot(32);
      await p.keyboard.press('Escape');
      await panel.waitFor({state:'detached'});
      await shot(5);
    } else if(board) {
      await choose(draw,12);
      await f.agentCount(4,'Four tasks');
      await choose(f.node('Check links'),10);
      const field=f.canvas.getByRole('complementary',{name:'Selected agent'}).getByRole('textbox',{name:'Name',exact:true});
      await choose(field,2);
      await field.selectText();
      for(const letter of 'Verify links'){await p.keyboard.type(letter);await shot()}
      await f.node('Verify links').waitFor();
      await shot(20);
    } else if(ledger){
      await choose(p.locator('.ledger-rows [data-pick="links"]'));
      await choose(p.getByRole('button',{name:'Trace this path'}),12);
      await choose(p.locator('.ledger-dependencies [data-pick="review"]'),22);
      await p.locator('.ledger-details h2').getByText('Review the guide').or(p.locator('.ledger-details h2').filter({hasText:'Review the guide'})).first().waitFor();
    } else if(trajectory) {
      await choose(request,9);
      await choose(timeline.getByRole('tab',{name:'Timing',exact:true}),14);
      await choose(timeline.getByRole('tab',{name:'Usage',exact:true}),28);
      await timeline.locator('#trajectory-detail-usage[aria-selected="true"]').waitFor();
    } else {
      const n=await weeks.count();
      await choose(weeks.nth(n-5));
      await choose(weeks.nth(n-2));
      await choose(frame.getByRole('button',{name:'Churn',exact:true}),10);
      await choose(frame.getByRole('button',{name:'Sort by Size',exact:true}),23);
    }
    console.log(name,count,f.errors);
  } catch(e) {
    await p.screenshot({path:'preview/'+name+'-error.png'});
    throw e;
  } finally { await f.close(); }
}
(async()=>{for(const name of process.argv.slice(2))try{await capture(name)}catch(e){console.error(e);process.exitCode=1}})();
