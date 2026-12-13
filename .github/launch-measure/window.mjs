// Only the disposable runner's own debugging port is reachable here.
const port=Number(process.argv[2]);
const pages=(await (await fetch('http://127.0.0.1:'+port+'/json/list',{signal:AbortSignal.timeout(2500)})).json()).filter(t=>t.type==='page' && /^http:\/\/127\.0\.0\.1:\d+\//.test(t.url));
const states=[];
for(const page of pages){
 const socket=new WebSocket(page.webSocketDebuggerUrl);
 await new Promise((ok,fail)=>{socket.onopen=ok;socket.onerror=fail;});
 let id=0;
 const ask=(method,params={})=>new Promise((resolve,reject)=>{
  const seq=++id;const timeout=setTimeout(()=>reject(Error(method+' timeout')),2500);
  socket.onmessage=event=>{const reply=JSON.parse(event.data);if(reply.id===seq){clearTimeout(timeout);reply.error?reject(Error(reply.error.message)):resolve(reply.result);}};
  socket.send(JSON.stringify({id:seq,method,params}));
 });
 try{
  const w=await ask('Browser.getWindowForTarget',{targetId:page.id});
  const dom=await ask('Runtime.evaluate',{expression:"JSON.stringify({sidebar:!!document.querySelector('aside.sidebar'),connected:!!document.querySelector('.status-dot.connected'),rows:document.querySelectorAll('aside.sidebar .thread-row').length})",returnByValue:true});
  states.push({window:w.windowId,...JSON.parse(dom.result.value)});
 }finally{socket.close();}
}
console.log(JSON.stringify({windows:new Set(states.map(s=>s.window)).size,states}));
