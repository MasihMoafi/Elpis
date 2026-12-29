const { fixture, THREADS } = require('../tests/parity-fixture.cts');
const fs = require('node:fs/promises');
const assert = require('node:assert/strict');
const screen = {width:1028,height:530,deviceScaleFactor:2,colorScheme:'light'};
const preferences = {
  selectedPalette:'palette-teal', accent:'violet', interfaceSize:'m', interfaceFont:'serif',
  chatFont:'serif', transcriptSize:'m', cornerStyle:'rounded', transcriptWidth:'compact',
  codeSize:'m', zenMode:true,
};
const appearance = {'elpis-theme':'light','elpis-preferences-v1':JSON.stringify(preferences)};
const project = { root: '/work/Atlas', name: 'Atlas', usedAt: 1, hasLedger: true, committedAt: 1 };
const ask='Did both examples pass?';
const reply='The first passed. The second needs sample.csv.';
async function mapFixture() {
  const {sessionMail}=await import('../bridge/session-mail.mts');
  const {messagePage}=await import('../bridge/roadmap-messages.mts');
  const home=await fs.mkdtemp('/tmp/elpis-note-');
  const a='12345678-0000-7000-8000-0123456789ab',b='12345678-0000-7000-8000-0123456789ac';
  const people=[[a,'Ada · Review'],[b,'Lin · Examples']];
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
  const f=await mapFixture();
  const p=f.page;
  try{
    p.setDefaultTimeout(9500);
    await p.emulateMedia({colorScheme:'light',reducedMotion:'reduce'});
    await p.locator('.nav-list').getByRole('button',{name:'Workflows',exact:true}).click();
    await p.getByRole('radio',{name:'Map',exact:true}).click();
    const mapPane=p.locator('.react-flow').first();
    await mapPane.waitFor();
    await p.waitForTimeout(540);
    await p.getByRole('button',{name:/fit view/i}).click();
    await p.waitForTimeout(470);
    const r=await mapPane.boundingBox();
    const clip={x:Math.ceil(r.x),y:Math.ceil(r.y),width:Math.floor(r.width),height:Math.floor(r.height)};
    console.log('Map bounds',clip);
    // Set up the canvas with native panning. Leave room below both connections for the inspector.
    await p.mouse.move(clip.x+clip.width/2,clip.y+clip.height/2);
    await p.mouse.wheel(0,168);
    await p.waitForTimeout(340);
    const startX=clip.x+clip.width*.60,startY=clip.y+clip.height-52;
    await p.mouse.move(startX,startY);
    await p.mouse.down();
    await p.mouse.move(startX+12,startY-clip.height/2+88,{steps:15});
    await p.mouse.up();
    await p.waitForTimeout(300);
    await p.screenshot({path:'preview/workspace.png'});
    await fs.mkdir(name);
    let count=0,x=clip.x+clip.width*.41,y=clip.y+clip.height*.48;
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
      const data=await p.screenshot({clip});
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
    await shot(3);
    {
      const line=p.locator('.react-flow__edge[aria-label="Messages from 12345678-0000-7000-8000-0123456789ab to 12345678-0000-7000-8000-0123456789ac"] .react-flow__edge-interaction');
      await line.waitFor({state:'attached'});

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
      console.log('Question',count,await panel.boundingBox());
      await p.waitForTimeout(240);
      await p.screenshot({clip,path:'preview/ask.png'});
      await shot(20);
      await choose(panel.getByRole('button',{name:'Newer message'}),2);
      await panel.getByText(reply,{exact:true}).waitFor();
      await panel.getByText('Opened by recipient',{exact:true}).waitFor();
      assert.equal(await panel.getByText(ask,{exact:true}).count(),0);
      console.log('Answer',count,await panel.boundingBox());
      await p.waitForTimeout(150);

      for(let i=0;i<5;i++){x-=8;y+=9;await p.mouse.move(x,y);await shot();}
      await p.screenshot({clip,path:'preview/answer.png'});
      const info=await p.evaluate(()=>[...document.querySelectorAll('.react-flow__node,.react-flow__controls,[aria-label="Message exchange"]')].map(el=>{const r=el.getBoundingClientRect();return [el.classList[0],r.x,r.y,r.width,r.height]}));
      console.log('Bounds after reply',JSON.stringify(info));
      const [card,other,controls,inspector]=info;
      assert.ok(card[1]>controls[1]+controls[3]+20,'Zoom controls must clear the return path');
      assert.ok(other[1]+other[3]+16 < clip.x+clip.width);
      assert.ok(card[2]+card[4]+32 < inspector[2]);
      await shot(35);
      await p.keyboard.press('Escape');
      await panel.waitFor({state:'detached'});
      await shot(2);
    }
    console.log(name,count,f.errors);
  } catch(e) {
    await p.screenshot({path:'preview/'+name+'-error.png'});
    throw e;
  } finally { await f.close(); }
}
capture('team-map').catch(e=>{console.error(e);process.exitCode=1});
