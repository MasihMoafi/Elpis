// Inspect only the isolated runner display. No account or real history exists here.
import {createRequire} from 'node:module';
import path from 'node:path';
const {chromium}=createRequire(path.join(process.cwd(),'package.json'))('playwright-core');
const b=await chromium.connectOverCDP('http://127.0.0.1:'+Number(process.argv[2]),{timeout:4000});
try {
  const pages=b.contexts().flatMap(c=>c.pages()).filter(p=>/^http:\/\/127\.0\.0\.1:\d+\//.test(p.url()));
  const states=await Promise.all(pages.map(p=>p.evaluate(()=>({
    sidebar:!!document.querySelector('aside.sidebar'),connected:!!document.querySelector('.status-dot.connected'),
    rows:document.querySelectorAll('aside.sidebar .thread-row').length,
    visibleAnimations:document.getAnimations().filter(a=>a.playState==='running').map(a=>(a as CSSAnimation).animationName||'script').slice(0,40)
  }))));
  let chromiumCpu={};
  try {
    const session=await b.newBrowserCDPSession();
    const {processInfo}=await session.send('SystemInfo.getProcessInfo');
    for(const entry of processInfo)chromiumCpu[entry.type]=(chromiumCpu[entry.type]||0)+entry.cpuTime;
    await session.detach();
  } catch { /* OS counters remain available on Electron versions without this method. */ }
  console.log(JSON.stringify({states,chromiumCpu}));
} finally { await b.close(); }
