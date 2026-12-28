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

// A public example only. Every card is rendered by the released Map, including the poster.
const teams=[
 ['Documentation','Check links','Run examples'],
 ['Desktop','Test keyboard controls','Check narrow windows'],
 ['Terminal','Restore a draft','Interrupt a reply'],
 ['Permissions','Deny a write','Confirm approval'],
 ['Agent messages','Check the sender','Verify the reply'],
 ['Performance','Measure startup','Compare five chats'],
 ['Compatibility','Install on Ubuntu','Install on Debian'],
 ['Packaging','Check the AppImage','Verify checksums'],
 ['Review','Inspect the changes','Read the test report'],
 ['Release','Prepare notes','Check downloads'],
];
const nodes=[],edges=[];
function add(id,title,parent,state='done'){
 nodes.push({id:'thread:'+id,threadId:id,title,kind:parent?'agent':'router',state,model:'GPT-6.1'});
 if(parent)edges.push({source:'thread:'+parent,target:'thread:'+id});
}
add('chat-a','Elpis 0.5.5',null,'working');
teams.forEach(([lead,...children],i)=>{
 const id='lead-'+i;
 add(id,lead,'chat-a',i<7?'done':i===7?'working':'idle');
 children.forEach((title,j)=>add(id+'-'+j,title,id,i<7?'done':i===7?'working':'idle'));
});
async function recordMap(){
 const f=await fixture({...screen,storage:{...appearance,'elpis-workflows-view-v1':'map'},
   threads:[{...THREADS[0],name:'Elpis 0.5.5',preview:'Release checks'}],routes:{
     '/api/workflows/workspace':()=>({cwd:THREADS[0].cwd}),
     '/api/sessions-map':()=>({nodes,edges}),
     '/api/workflows/messages':()=>({messages:[],before:null}),
   }});
 const p=f.page;
 try{
  p.setDefaultTimeout(9000);
  await p.emulateMedia({reducedMotion:'reduce',colorScheme:'light'});
  await p.locator('.nav-list').getByRole('button',{name:'Workflows',exact:true}).click();
  const map=p.getByRole('region',{name:'Sessions map'});
  const pane=map.locator('.react-flow__pane'), cards=map.locator('.react-flow__node');
  await map.getByText('Check downloads',{exact:true}).waitFor();
  await p.waitForTimeout(500);
  assert.equal(await cards.count(),31);
  assert.equal(await map.locator('.react-flow__edge').count(),30);
  await verifyTheme(p,'tour');
  const bounds=()=>cards.evaluateAll(els=>{
   const rects=els.map(el=>el.getBoundingClientRect());
   return {left:Math.min(...rects.map(r=>r.left)),top:Math.min(...rects.map(r=>r.top)),
    right:Math.max(...rects.map(r=>r.right)),bottom:Math.max(...rects.map(r=>r.bottom))};
  });
  const drag=async(dx,dy)=>{
    const b=await pane.boundingBox();
    const x=b.x+12,y=b.y+b.height/2;
    await p.mouse.move(x,y);await p.mouse.down();await p.mouse.move(x+dx,y+dy,{steps:6});await p.mouse.up();
    await p.waitForTimeout(130);
  };
  // Zoom by one step, then center the first branch using the board's normal pan gesture.
  await map.getByRole('button',{name:/zoom in/i}).click();
  await p.waitForTimeout(460);
  const b=await pane.boundingBox(),panel=await map.boundingBox();
  let r=await bounds();
  if (r.right-r.left>b.width-48){
    await map.getByRole('button',{name:/zoom out/i}).click();
    await p.waitForTimeout(440);r=await bounds();
  }
  console.log('Zoomed',b,r);
  await drag(b.x+b.width/2-(r.left+r.right)/2,b.y+30-r.top);
  r=await bounds();
  console.log('Initial map',b,r);
  assert.ok(r.left>=b.x&&r.right<=b.x+b.width&&r.top>=b.y&&r.top<b.y+70);
  const travel=r.bottom-(b.y+b.height-30);
  assert.ok(travel>850);
  await fs.mkdir('tour');
  let number=0;
  async function frame(n=1){
    const data=await p.screenshot({clip:panel});
    for(let i=0;i<n;i++)await fs.writeFile('tour/'+String(number++).padStart(4,'0')+'.png',data);
  }
  await frame(21);
  const sections=Math.ceil(travel/(b.height-108));
  const frames=Math.ceil(285/sections);
  const distance=t=>travel*(t<.09?t*t/.18:t>.91 ? .91-(1-t)*(1-t)/.18:t-.045)/.91;
  for(let group=0;group<sections;group++){
    const x=b.x+b.width-14,y=b.y+b.height-35;
    await p.mouse.move(x,y);await p.mouse.down();
    for(let i=1;i<=frames;i++){
      const t=(group+i/frames)/sections;
      // Smooth the entry and exit without stopping between groups.
      const moved=distance(t)-distance(group/sections);
      await p.mouse.move(x,y-moved);
      await frame();
    }
    await p.mouse.up();
    const actual=await bounds();
    assert.ok(Math.abs((r.top-actual.top)-distance((group+1)/sections))<4,JSON.stringify(actual));
  }
  const end=await bounds();
  console.log('Last branch',end,number);
  assert.ok(end.bottom<=b.y+b.height&&end.bottom>b.y+b.height-68);
  await frame(35);
  await p.setViewportSize({width:1550,height:2810});
  await p.waitForTimeout(340);
  await map.getByRole('button',{name:/fit view/i}).click();
  await p.waitForTimeout(700);
  const all=await bounds();
  const clip={x:Math.floor(all.left-26),y:Math.floor(all.top-30),width:Math.ceil(all.right-all.left+52),height:Math.ceil(all.bottom-all.top+60)};
  console.log('Poster',clip);
  assert.ok(clip.x>=0&&clip.y>=0&&clip.y+clip.height<=2810&&clip.x+clip.width<=1550);
  await p.screenshot({path:'full.png',clip});
  assert.deepEqual(f.errors,[]);
 }catch(e){await p.screenshot({path:'preview/error.png'});throw e}finally{await f.close()}
}
recordMap().catch(error=>{console.error(error);process.exitCode=1});
