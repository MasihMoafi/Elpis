// Public replay of two engineering findings. The times and thread IDs are illustrative.
// The text describes work reports. Never insert a private message, rollout, or account here.
const { fixture, THREADS } = require('../tests/parity-fixture.cts');
const fs = require('node:fs/promises');
const assert = require('node:assert/strict');

const agents = [
  ['access','Nietzsche','Check who can join'],
  ['delivery','Poincare','Test message delivery'],
  ['contrast','Erdos','Improve the progress ring'],
  ['handoff','Lagrange','Check the contrast'],
];
const origin = Date.UTC(2026,11,27,10);
const notes = [];
const reports = [];
function example(at, author, text) {
  reports.push({ author, at: origin + at*1000, item: 'report-'+at, text });
}
function delivery(at,from,to,delay) {
  const agent = id=>agents.find(a=>a[0]===id)[1];
  notes.push({from,to,at:origin+at*1000,item:'sample-'+at,turn:'demo',source:'sibling',text:'',
    sibling:{parent:'chat-a',parentName:'Elpis · Sample review',sender:agent(from),recipient:agent(to)},delay});
}
delivery(0,'handoff','contrast',4);
delivery(8,'contrast','handoff',1);
example(14,'handoff','The teal ring nearly disappeared into its track. The reported contrast was only 1.12 to 1.');
example(39,'contrast','The fix softens the track and makes the progress arc stand out in both light and dark themes.');
for(const [i,t] of [60,66,103,116,132,167,201,223,248,256,284,305].entries()){
  const lead=[0,2,6,9,10].includes(i);
  delivery(t,lead?'access':'delivery',lead?'delivery':'access',i%3+1);
}
example(91,'delivery','Two agents could pair even when their parent started them on different turns.');
example(150,'access','The fix pairs only agents launched together. A third agent cannot join by copying a name.');
example(313,'delivery','The pair closes when either agent finishes. Undelivered notes stay private.');
const threads=[{...THREADS[0],name:'Elpis · Sample review'},...agents.map(([id,name,task])=>({
  ...THREADS[0], id, name, agentNickname:name, workflowTaskTitle:task, parentThreadId:'chat-a',preview:'',
}))];
const graph={nodes:threads.map(t=>({threadId:t.id,id:'thread:'+t.id,title:t.workflowTaskTitle||t.name,
  kind:t.id==='chat-a'?'chat':'agent',state:'done'})),edges:agents.map(([id])=>({source:'thread:chat-a',target:'thread:'+id}))};
async function capture(){
  const f=await fixture({
    width:1220,height:808,deviceScaleFactor:1.55,colorScheme:'light',threads,
    storage:{'elpis-theme':'light','elpis-workflows-view-v1':'map','elpis-preferences-v1':JSON.stringify({
      interfaceSize:'s',interfaceFont:'serif',chatFont:'serif',transcriptSize:'m',cornerStyle:'rounded',
      selectedPalette:'palette-teal',accent:'violet',transcriptWidth:'compact',codeSize:'m',zenMode:true,
    })},
    routes:{
      '/api/sessions-map':()=>graph,
      '/api/workflows/workspace':()=>({cwd:THREADS[0].cwd}),
      '/api/workflows/messages':()=>({messages:[...notes].reverse(),before:null}),
      '/api/workflows/sibling-messages':(_,url)=>{
        const ids=[url.searchParams.get('from'),url.searchParams.get('to')];
        return {messages:notes.filter(m=>ids.includes(m.from)&&ids.includes(m.to)).map(m=>({
          from:m.from,item:m.item,sent:m.at,delivered:m.at+m.delay*1000,encrypted:true,
        })),reports:reports.filter(r=>ids.includes(r.author))};
      },
    },
  });
  const p=f.page;
  try {
    p.setDefaultTimeout(7500);
    await p.emulateMedia({reducedMotion:'reduce'});
    await p.locator('.nav-list').getByRole('button',{name:'Workflows',exact:true}).click();
    const map=p.getByRole('region',{name:'Sessions map'});
    const trigger=map.getByRole('button',{name:'Sibling messages',exact:true});
    await trigger.waitFor();
    assert.match(await trigger.innerText(),/14/);
    await map.getByRole('button',{name:/fit view/i}).click();
    await p.waitForTimeout(500);
    await p.mouse.move(10,8);
    await map.screenshot({path:'preview/paths.png'});
    await trigger.click();
    const panel=map.getByRole('region',{name:'Sibling messages',exact:true});
    const choosePair=panel.getByRole('combobox',{name:'Agent pair'});
    const list=panel.getByRole('region',{name:'Delivery history'});
    const status=panel.getByRole('region',{name:'Work reports'});
    const ready=async (n,phrase)=>{
      await panel.getByText(n+' of '+n+' delivered',{exact:true}).waitFor();
      await status.getByText(phrase).waitFor();
      assert.equal(await list.getByRole('listitem').count(),n);
      await p.evaluate(()=>document.fonts.ready);
      await p.mouse.move(10,8);
      await p.waitForTimeout(180);
      const rect=await panel.boundingBox();
      const last=await status.getByRole('article').last().boundingBox();
      assert.ok(last.y+last.height<rect.y+rect.height);
      assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      console.log('Confirmed sibling totals, visible report and panel width',n,rect);
    };
    await ready(12,/A third agent cannot join/);
    await panel.screenshot({path:'preview/pairing.png'});
    await choosePair.click();
    await p.getByRole('option',{name:/Erdos/}).click();
    await ready(2,/1.12 to 1/);
    const top=await panel.boundingBox();
    const bottom=await status.getByRole('article').last().boundingBox();
    await p.screenshot({path:'preview/contrast.png',clip:{x:top.x,y:top.y,width:top.width,height:Math.min(top.height,bottom.y+bottom.height-top.y+20)}});
    await choosePair.click();
    await p.getByRole('option',{name:/Nietzsche/}).click();
    await ready(12,/A third agent cannot join/);
    await p.keyboard.press('Escape');
    await panel.waitFor({state:'detached'});
    assert.deepEqual(f.errors,[]);
  } catch(e) {await p.screenshot({path:'preview/diagnostic.png'});throw e}
  finally{await f.close()}
}
capture().catch(error=>{console.error(error);process.exitCode=1});
