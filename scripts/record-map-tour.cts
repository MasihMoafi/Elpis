// Run from apps/elpis-desktop on the Linux worker. Use the product mailbox,
// graph, edge labels and click handlers. Only the sample project is synthetic.
const { fixture, THREADS } = require('../apps/elpis-desktop/tests/parity-fixture.cts');
const fs = require('node:fs/promises');
const assert = require('node:assert/strict');
const names = [
  ['Documentation', 'Check links', 'Run examples'],
  ['Desktop', 'Test keyboard controls', 'Check narrow windows'],
  ['Terminal', 'Restore a draft', 'Interrupt a reply'],
  ['Permissions', 'Deny a write', 'Confirm approval'],
  ['Agent messages', 'Check the sender', 'Verify the reply'],
  ['Performance', 'Measure startup', 'Compare five chats'],
  ['Compatibility', 'Install on Ubuntu', 'Install on Debian'],
  ['Packaging', 'Check the AppImage', 'Verify checksums'],
  ['Review', 'Inspect the changes', 'Read the test report'],
  ['Release', 'Prepare notes', 'Check downloads'],
];
const people = new Map<string, string>();
const nodes: any[] = [], edges: any[] = [];
function add(key:string, title:string, parent?:string) {
  const threadId = '12345678-0000-7000-8000-' + String(people.size+1).padStart(12,'0');
  people.set(key, threadId);
  nodes.push({ id:'thread:'+threadId, threadId, title, kind:parent?'agent':'router',
    state: !parent || key.startsWith('7') ? 'working' : Number(key[0])>7 ? 'idle' : 'done', model:'GPT-6.1' });
  if (parent) edges.push({source:'thread:'+people.get(parent),target:'thread:'+threadId});
}
add('main','Elpis 0.5.5');
names.forEach(([lead,first,second],index)=>{
  add(String(index),lead,'main');
  add(index+'a',first,String(index));
  add(index+'b',second,String(index));
});
const notes = [
  ['main','0','Please check the installation guide.'],
  ['0a','0b','Can you run both examples?'],
  ['0b','0a','Both ran after I restored sample.csv.'],
  ['1','1a','Try opening the menu with the keyboard.'],
  ['1a','1','Enter opens it. Escape returns focus.'],
  ['2a','2b','Stop the active reply before closing.'],
  ['main','3','Check that a denied edit leaves the file intact.'],
  ['3','3b','Check the one-time permission.'],
  ['4a','4b','Can a third agent send a note as me?'],
  ['4b','4a','No. The mailbox rejected the third agent.'],
  ['4b','4a','The original pair can still exchange notes.'],
  ['main','5','Measure the whole app with five chats open.'],
  ['5a','5b','Use the same five commands in both runs.'],
  ['6','6b','Check the Debian package in a clean profile.'],
  ['6b','6','Installed and reopened the saved chat.'],
  ['main','7','Verify the download before publishing.'],
  ['7a','7b','Do the two checksums match?'],
  ['7b','7a','Yes. Both copies match the release file.'],
  ['8','8a','Review the changes to the installer.'],
  ['main','9','Prepare the release notes.'],
  ['9a','9b','Please verify the download links.'],
];
async function deliver() {
  const {sessionMail}=await import('../apps/elpis-desktop/bridge/session-mail.mts');
  const {messagePage}=await import('../apps/elpis-desktop/bridge/roadmap-messages.mts');
  const home=await fs.mkdtemp('/tmp/elpis-tour-');
  try {
    const mail=sessionMail({readThreadMetadata:async (id:string)=>({id,archived:false,status:{type:'idle'}})},home);
    for (const [a,b,text] of notes) {
      const from=people.get(a)!, to=people.get(b)!;
      const sent=await mail(from,'session_message',{to,text});
      assert.equal(sent.startedTurn,false);
      const receipt=await mail(to,'session_inbox',{});
      assert.equal(receipt.messages[0].from,from);
      assert.equal(receipt.messages[0].text,text);
    }
    const { messages }=await messagePage(home);
    assert.equal(messages.length,notes.length);
    for (const m of messages) {
      const i=notes.findIndex(([a,b,text])=>people.get(a)===m.from && people.get(b)===m.to && text===m.text);
      assert.ok(i>=0 && m.opened);
      // Give the walkthrough a stable sample clock independent of the CI run.
      m.at=Date.UTC(2026,11,28,9,15+i*2);
    }
    return messages;
  } finally {await fs.rm(home,{recursive:true,force:true});}
}

async function capture(theme:string, messages:any[]) {
  const width=1200, dpr=3.2, height=675;
  const f=await fixture({width:1461,height:2390,deviceScaleFactor:dpr,colorScheme:theme,
    storage:{'elpis-workflows-view-v1':'map','elpis-theme':theme,
      'elpis-preferences-v1':JSON.stringify({selectedPalette:'palette-teal',accent:'violet',interfaceSize:'s',
      interfaceFont:'serif',chatFont:'serif',transcriptSize:'m',cornerStyle:'rounded',transcriptWidth:'compact',codeSize:'m',zenMode:true})},
    threads:nodes.map(n=>({...THREADS[0],id:n.threadId,name:n.title,preview:n.title})),
    readyThreadId:nodes[0].threadId,
    routes:{
      '/api/workflows/workspace':()=>({cwd:THREADS[0].cwd}),
      '/api/sessions-map':()=>({nodes,edges}),
      '/api/workflows/messages':()=>({messages,before:null}),
    }});
  const p=f.page;
  try {
    p.setDefaultTimeout(9000);
    await p.locator('.nav-list').getByRole('button',{name:'Workflows',exact:true}).click();
    const map=p.getByRole('region',{name:'Sessions map'});
    const pane=map.locator('.react-flow__pane'), cards=map.locator('.react-flow__node');
    await map.getByText('Check downloads',{exact:true}).waitFor();
    await map.getByRole('group',{name:'Map connections'}).getByText('Agent to agent').waitFor();
    await p.evaluate(()=>document.fonts.ready);
    const first=await map.boundingBox();
    await p.setViewportSize({width:1461+width-Math.round(first.width),height:2390});
    await p.waitForTimeout(450);
    const area=await map.boundingBox(), canvas=await pane.boundingBox();
    const bounds=async()=>cards.evaluateAll((els:Element[])=>{
      const rects=els.map(el=>el.getBoundingClientRect());
      return {left:Math.min(...rects.map(r=>r.left)),top:Math.min(...rects.map(r=>r.top)),
        right:Math.max(...rects.map(r=>r.right)),bottom:Math.max(...rects.map(r=>r.bottom))};
    });
    const initial=await bounds();
    const x=canvas.x+66,y=canvas.y+20;
    await p.mouse.move(x,y);await p.mouse.down();
    await p.mouse.move(x+canvas.x+width/2-(initial.left+initial.right)/2,y+canvas.y+32-initial.top,{steps:5});
    await p.mouse.up();await p.mouse.move(1,1);
    await p.waitForTimeout(220);
    const box=await bounds(),header=Math.round(canvas.y-area.y);
    const view={x:Math.round(area.x),y:Math.round(area.y),width,height:5*Math.ceil((box.bottom-area.y+34)/5)};
    console.log('MAP bounds',theme,area,canvas,box,view,header);
    assert.equal(await cards.count(),31);
    assert.ok(Math.abs(area.width-width)<=1 && view.height<area.height-120 && box.left>area.x && box.right<area.x+width);
    const key=map.getByRole('group',{name:'Map connections'});
    for (const label of ['Team','Chat','Agent to agent']) await key.getByText(label,{exact:true}).waitFor();
    const labels=map.getByRole('button',{name:/^Inspect messages from/});
    const links=new Set(notes.map(([from,to])=>from+'-'+to));
    assert.equal(await labels.count(),links.size);
    const rects=await labels.evaluateAll((items:HTMLElement[])=>items.map(el=>{
      const b=el.getBoundingClientRect();
      return {x:b.left,y:b.top,w:b.width,h:b.height,name:el.getAttribute('aria-label'),stroke:getComputedStyle(el).color,
        accessible:el.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2))};
    }));
    console.log('MAP links', JSON.stringify(rects));
    await p.screenshot({path:'preview/'+theme+'-map.png',clip:view});
    const duration=7.8, fps=60, pad=0.33, ramp=0.86, travel=(view.height-height)*dpr/2;
    const frames=Array.from({length:Math.round((duration+2*pad)*fps)},(_,n)=>{
      const t=Math.max(0,Math.min(duration,n/fps-pad));
      const advance=(v:number)=>v*v*v/(ramp*ramp) - v**4/(2*ramp**3);
      const distance=t<ramp?advance(t):t>duration-ramp?duration-ramp-advance(duration-t):t-ramp/2;
      return {y:Math.round(2*travel*distance/(duration-ramp))/2};
    });
    const top=2*Math.round((header+1)*dpr/4);
    await fs.writeFile('preview/'+theme+'.json', JSON.stringify({width:1920,height:1080,fps,top,bottom:1080,frames}));
    // Each camera offset is in the original oversampled frame. Keep the toolbar stationary.
    const commands=frames.map(({y},n)=>Math.max(0,(n-.25)/fps).toFixed(6)+' crop@graph y '+(top*2+2*y)+';');
    await fs.writeFile('preview/'+theme+'.motion',commands.join('\n')+'\n');
    assert.equal(new Set(rects.map((r:any)=>r.stroke)).size,2);
    assert.ok(rects.every((r:any)=>r.accessible), 'Every message label must be reachable');
    for (let i=0;i<rects.length;i++) for (const b of rects.slice(0,i)) {
      const a=rects[i];
      assert.ok(Math.abs(a.x-b.x)>=Math.max(a.w,b.w)-1 || Math.abs(a.y-b.y)>=Math.max(a.h,b.h)-1,
        JSON.stringify({overlap:[a,b]}));
    }
    const inspect=async(from:string,to:string)=>{
      const n=(key:string)=>nodes.find(node=>node.threadId===people.get(key)).title;
      const button=map.getByRole('button',{name:'Inspect messages from '+n(from)+' to '+n(to),exact:true});
      await button.click();
      const panel=map.getByRole('region',{name:'Message exchange'});
      const texts=notes.filter(([a,b])=>a===from&&b===to).map(x=>x[2]);
      await panel.getByText(texts.at(-1),{exact:true}).waitFor();
      await p.keyboard.press('Escape');
      await panel.waitFor({state:'detached'});
    };
    await inspect('main','0');
    await inspect('4a','4b');
    assert.deepEqual(f.errors,[]);
  } catch(e) {
    await p.screenshot({path:'preview/'+theme+'-failure.png',scale:'css'});
    throw e;
  } finally {await f.close();}
}
(async()=>{
  const messages=await deliver();
  for(const theme of ['light','dark']) await capture(theme,messages);
})().catch(error=>{console.error(error);process.exitCode=1;});
