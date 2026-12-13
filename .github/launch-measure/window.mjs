import {createRequire} from 'node:module';
import path from 'node:path';
const {chromium}=createRequire(path.join(process.cwd(),'package.json'))('playwright-core');
const b=await chromium.connectOverCDP('http://127.0.0.1:'+Number(process.argv[2]),{timeout:4000});
try{
 const pages=b.contexts().flatMap(c=>c.pages()).filter(p=>/^http:\/\/127\.0\.0\.1:\d+\//.test(p.url()));
 const states=await Promise.all(pages.map(p=>p.evaluate(()=>({sidebar:!!document.querySelector('aside.sidebar'),connected:!!document.querySelector('.status-dot.connected'),rows:document.querySelectorAll('aside.sidebar .thread-row').length}))));
 console.log(JSON.stringify({states}));
}finally{await b.close();}
