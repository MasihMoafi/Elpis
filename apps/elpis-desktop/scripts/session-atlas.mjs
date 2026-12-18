// Run from the desktop package in the film job. No desktop profile or account is involved.
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import { chromium } from 'playwright-core';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const { build } = createRequire(process.env.RUNNER_TEMP + '/film/package.json')('esbuild');
const read = file => readFileSync(file, 'utf8');
const teams = [
  ['Chat', 'Checklist', 'Clear', 'Copy', 'Emoji', 'Hook tests', 'Hooks', 'Math', 'Questions', 'Render tests'],
  ['Controls', 'Focus', 'Gold', 'Icons', 'Inset proof', 'Insets', 'Menu proof', 'Menus', 'Theme proof', 'Width'],
  ['Ledger', 'Behavior', 'Data', 'Details', 'Filters', 'Integration', 'Migration', 'Rows', 'Style', 'Tabs'],
  ['Companion', 'Bubbles', 'Persona', 'Privacy', 'Privacy test', 'Speech test', 'Stream', 'Navigation', 'Chat test', 'Voice'],
  ['Workflows', 'Board', 'Board cases', 'Dependencies', 'Evidence', 'Isolation', 'Quota', 'Retry', 'Review', 'Scheduling'],
];
const scene = `
import React from "react";
import {createRoot} from "react-dom/client";
import {ReactFlow} from "@xyflow/react";
import {layoutSessions} from "./lib/sessions-map.ts";
import {SessionNode} from "./components/sessions-map/session-node.tsx";
const nodes=[{id:"root",kind:"chat",title:"Elpis",state:"idle"}], edges=[];
window.groups.forEach((group,i)=>group.forEach((title,j)=>{
  const id=i+"-"+j;
  nodes.push({id,title,kind:"agent",state:"idle"});
  edges.push({id:"e"+id,source:j?i+"-0":"root",target:id});
}));
const cards=layoutSessions({nodes,edges});
window.positions=cards.map(n=>n.position);
createRoot(document.querySelector("#map")).render(<ReactFlow nodes={cards} edges={edges}
  nodeTypes={{session:SessionNode}} nodesDraggable={false} minZoom={0.05} fitView />);
`;
const bundle = await build({stdin:{contents:scene,loader:'jsx',resolveDir:process.cwd()},
  bundle:true,write:false,jsx:'automatic',tsconfig:'tsconfig.json',define:{'process.env.NODE_ENV':'"production"'},
  loader:{'.svg':'dataurl','.css':'empty'},platform:'browser',format:'iife'});
const browser = await chromium.launch({executablePath:'/usr/bin/google-chrome',args:['--disable-dev-shm-usage']});
try {
  const page = await browser.newPage({viewport:{width:1920,height:1080},reducedMotion:'reduce'});
  page.on('pageerror',e=>console.error(e.message));
  await page.route('**/*',route=>route.abort());
  await page.setContent('<style>body{margin:0}#map{width:1920px;height:1080px}</style><div id="map"></div>');
  await page.addStyleTag({content:read('node_modules/@xyflow/react/dist/style.css')});
  await page.addStyleTag({content:read('components/agents-canvas.css')});
  await page.addStyleTag({content:`
    :root{--space-1:3px;--space-3:12px;--foreground:#162839;--muted-foreground:#475963;
      --text-base:17px;--text-sm:13px;--border:#b2babc;--card:#faf9f2;--kind:#928575}
    *{box-sizing:border-box}body{font-family:"Liberation Sans",sans-serif;background:#f8f6f0;overflow:hidden}
    .agent-node{border-radius:11px}.agent-node .agent-node-title{min-height:0}
    .agent-node-kind{font:11px monospace;letter-spacing:1.55px}
  `});
  await page.evaluate(groups=>{window.groups=groups},teams);
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.waitForFunction(()=>document.querySelectorAll('.agent-node').length===51);
  const proof=await page.evaluate(()=>{
    const cards=[...document.querySelectorAll('.agent-node')].map(e=>e.cloneNode(true));
    const poses=window.positions;
    const colors=['#90501a','#167864','#574bab','#a2416a','#1a6a9c'];
    const root='#292a32';
    const paper='#f8f6f0';
    const canvas=document.createElement('canvas');
    canvas.width=1920;canvas.height=1080;
    document.body.replaceChildren(canvas,...cards);
    const pen=canvas.getContext('2d');
    const clamp=n=>Math.min(1,Math.max(0,n));
    const ease=x=>{const t=clamp(x);return t*t*t*(10+t*(-15+6*t))};
    const mix=(a,b,u)=>a+(b-a)*u;
    cards.forEach((el,k)=>{
      const color=k?colors[Math.floor((k-1)/10)]:root;
      el.querySelectorAll('.react-flow__handle,.agent-node-meta,.agent-node-mark').forEach(e=>e.remove());
      el.style.cssText='position:absolute;top:0;left:0;transform-origin:0 0;background:color-mix(in srgb,'+color+' 8%, white);border-color:'+color+'60;border-left-color:'+color+';box-shadow:0 4px 12px #2420310b';
      el.querySelector('.agent-node-kind').style.color=color;
    });
    function label(text,x,y,font,color=root,align='left'){
      pen.fillStyle=color;pen.textAlign=align;pen.font=font;pen.fillText(text,x,y);
    }
    function ink(x,y,xx,yy,col,t,w=2,vertical=false){
      if(t<=0)return;
      const a=new Path2D();a.moveTo(x,y);
      if(vertical)a.bezierCurveTo(x,(y+yy)/2,xx,(y+yy)/2,xx,yy);
      else a.bezierCurveTo(mix(x,xx,.48),y,mix(x,xx,.52),yy,xx,yy);
      const len=Math.abs(xx-x)+Math.abs(yy-y)+8;
      pen.strokeStyle=col;pen.lineWidth=w;pen.setLineDash([len*clamp(t),len+1]);pen.stroke(a);pen.setLineDash([]);
    }
    window.frame=(time)=>{
      const fold=ease((time-4.1)/2.3),expand=ease((time-7.3)/2.6),isolate=ease((time-11)/1.65)-ease((time-14.4)/1.8);
      pen.fillStyle=paper;pen.fillRect(0,0,1920,1080);
      pen.fillStyle='#dedbd4';
      for(let x=14;x<1920;x+=27)for(let y=190;y<1030;y+=27)pen.fillRect(x,y,1.35,1.35);
      label('Elpis',78,89,'bold 44px "Liberation Sans"');
      label('SESSIONS MAP    /    REPLAY',1840,79,'22px monospace',root,'right');
      pen.fillStyle='#c9c8c0';pen.fillRect(80,125,1760,1);
      const title=time<4.9?'One chat':time<8.5?'Five leads':time<11.9?'Nine helpers per lead':time<15.2?'Inside the workflow team':'Fifty agents';
      label(title,80,209,'italic 60px "Liberation Serif"');
      label(time<4.9?'01':time<8.5?'05':time<11.9?'05 × 09':time<15.2?'01 + 09':'05 + 45',1838,204,'bold 38px monospace','#444344','right');
      const cx=poses[0].x,cy=poses[0].y;
      const points=cards.map((el,k)=>{
        const i=Math.floor((k-1)/10),j=(k-1)%10;
        const show=k===0?1:j===0?ease((time-1.6-.23*i)/.63):ease((time-7.55-j*.18-i*.055)/.55);
        const zoom=1.46-.18*ease(time/4);
        const ox=430+(poses[k].x-cx)*zoom,oy=642+(poses[k].y-cy)*.133;
        const mx=k===0?960:290+i*335,my=k===0?320:mix(674,438,expand)+j*63;
        let x=mix(ox,mx,fold),y=mix(oy,my,fold),s=mix(zoom,k===0?1.06:j===0?1:.808,fold);
        if(i===4){
          x=mix(x,j===0?523:1290,isolate);y=mix(y,j===0?635:303+(j-1)*83,isolate);s=mix(s,j===0?1.68:1.11,isolate);
        } else x-=isolate*210;
        const a=show*(i===4?1:1-isolate);
        const w=el.offsetWidth*s,h=el.offsetHeight*s;
        el.style.opacity=a;el.style.transform='translate('+(x-w/2)+'px,'+(y-h/2+(1-show)*16)+'px) scale('+s+')';
        return {x,y,w,h,a,i,j};
      });
      for(let k=1;k<points.length;k++){
        const {x,y,a,i,j,w,h}=points[k],base=points[j===0?0:1+10*i];
        const shade=colors[i];
        pen.globalAlpha=.78*Math.min(base.a,a);
        if(j===0){
          ink(mix(base.x+base.w/2,base.x,fold),base.y+fold*base.h/2,mix(x-w/2,x,fold),y-fold*h/2,shade,1,2.7,fold>.5);
        }else{
          pen.globalAlpha*=1-isolate;
          const rail=x-w/2-26;
          ink(base.x-base.w/2,base.y,rail,y,shade,1,1.7,true);
          ink(rail,y,x-w/2,y,shade,1,1.7);
          pen.globalAlpha=a*isolate;
          ink(base.x+base.w/2,base.y,x-w/2,y,shade,1,2.8);
        }
        pen.globalAlpha=1;
      }
      if(isolate>.99){
        const t=ease((time-12.65)/1.22);
        ink(296,717,727,713,colors[4],t,4);
        ink(305,724,689,721,colors[4],t,.95);
      }
      if(time>16.5){
        const t=ease((time-16.5)/1.25);
        pen.globalAlpha=t;label('5 teams   /   50 agents',960,1060,'21px monospace','#444344','center');pen.globalAlpha=1;
      }
      return points.filter(p=>p.a>.99).length;
    };
    return cards.map(e=>e.querySelector('.agent-node-title').textContent);
  });
  assert.deepEqual(proof,['Elpis',...teams.flat()]);
  for(const [t,n] of [[0,1],[7,6],[10.5,51],[13.5,10],[19,51]]){
    assert.equal(await page.evaluate(t=>window.frame(t),t),n);
  }
  for(let f=0;f<480;f++){
    await page.evaluate(t=>window.frame(t),f/24);
    const frame=await page.screenshot({type:'jpeg',quality:96});
    if(!process.stdout.write(frame))await once(process.stdout,'drain');
  }
} finally { await browser.close(); }
