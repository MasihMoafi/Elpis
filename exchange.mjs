import mock from './scripts/lib/mock-provider.cts';
const {Provider,call,message}=mock;
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {messagePage} from './apps/elpis-desktop/bridge/roadmap-messages.mts';
import WS from './tools/elpis-claude/node_modules/ws/wrapper.mjs';
const p=new Provider(); await p.start();
const home=fs.mkdtempSync('/tmp/roadmap-');
const cwd=process.cwd(), sock=home+'/bridge.sock';
fs.writeFileSync(home+'/config.toml', 'model="gpt-5.5"\nmodel_provider="fixture"\n[features]\ncode_mode=false\n[model_providers.fixture]\nname="offline fixture"\nbase_url="'+p.url+'"\nwire_api="responses"\nrequires_openai_auth=false\nrequest_max_retries=0\nstream_max_retries=0\n');
const bridge=spawn(process.execPath,['tools/elpis-claude/acp-bridge.mts'],{env:{PATH:process.env.PATH,HOME:home,ELPIS_HOME:home,CODEX_HOME:home,CODEX_AUTH_HOME:home,ELPIS_SHARED_BRIDGE:'1',ELPIS_BRIDGE_SOCKET:sock,ELPIS_NO_AGY:'1',ACP_BRIDGE_LOG:home+'/bridge.log',ELPIS_ENGINE_BIN:process.env.RUNNER_TEMP+'/engine/codex',ACP_BRIDGE_NO_AGENTS:'1'},stdio:['ignore','ignore','inherit']});
async function wait(check){for(let i=0;i<300;i++){if(await check())return;await new Promise(r=>setTimeout(r,100))}throw Error('timeout '+check)}
let ws;
try {
  await wait(()=>fs.existsSync(sock));
  ws=new WS('ws+unix://'+sock+':/');await once(ws,'open');
  let serial=0; const pending=new Map(),events=[];
  ws.on('message',raw=>{const m=JSON.parse(raw.toString());if(!m.method){const pair=pending.get(m.id);if(pair){pending.delete(m.id);m.error?pair.reject(Error(m.error.message)):pair.resolve(m.result)}}else{events.push(m);if(m.method==='error')console.log(m.params);if(m.id!==undefined)ws.send(JSON.stringify({id:m.id,result:{decision:'decline'}}))}});
  const req=(method,params)=>new Promise((resolve,reject)=>{pending.set(++serial,{resolve,reject});ws.send(JSON.stringify({method,id:serial,params}))});
  await req('initialize',{clientInfo:{name:'codex-tui',version:'1'},capabilities:{experimentalApi:true}});ws.send(JSON.stringify({method:'initialized'}));
  async function chat(){return (await req('thread/start',{cwd,model:'gpt-5.5',approvalPolicy:'never',permissions:':danger-full-access'})).thread.id}
  const a=await chat(),b=await chat();
  const turn=async(threadId,text)=>(await req('turn/start',{threadId,input:[{type:'text',text,text_elements:[]}]})).turn.id;
  p.actions.push({hang:true});const active=await turn(b,'Hold for the next checkpoint');
  await wait(()=>p.hanging.size===1);
  const prompt='Please check milestone 7 against the recorded evidence.';
  const cmd="cd "+cwd+"/apps/elpis-desktop && ELPIS_HOME="+home+" ELPIS_BRIDGE_SOCKET="+sock+" node --input-type=module <<'JS'\nimport { DesktopClient } from './bridge/client.mts';\nconst c=await DesktopClient.connect();\ntry{const result=await c.steer('"+b+"',{text:"+JSON.stringify(prompt)+",expectedTurnId:'"+active+"'},{fallback:false});console.log(JSON.stringify(result))}finally{c.close()}\nJS";
  p.actions.push(call('pass_checkpoint','exec_command',{cmd,yield_time_ms:10000}),message('Checkpoint request sent.'),message('Observed checkpoint 7.'));
  const first=await turn(a,'Forward the checkpoint request');
  await wait(()=>events.some(m=>m.method==='turn/completed'&&m.params.turn.id===first));
  if(p.hanging.size===1) p.finishHeld('Received.');
  await wait(()=>events.some(m=>m.method==='turn/completed'&&m.params.turn.id===active));
  await new Promise(r=>setTimeout(r,500));
  const filename=home+'/thread_history_1.sqlite';
  const db=new DatabaseSync(filename,{readOnly:true});
  console.log(db.prepare("select thread_id,turn_id,created_at_ms,started_at_ms,completed_at_ms,item_type,json_extract(item_json,'$.aggregatedOutput') as output,substr(item_json,1,850) as record from thread_items where item_type in ('userMessage','commandExecution')").all());db.close();
  const page=await messagePage(home);console.log(page);
  assert.equal(page.messages.length,1);const [sent]=page.messages;
  assert.equal(sent.from,a);assert.equal(sent.to,b);assert.equal(sent.text,prompt);assert.equal(sent.receipt.turn,active);
  assert.deepEqual(await messagePage(home),page);
  fs.writeFileSync(process.env.RUNNER_TEMP+'/proof.json',JSON.stringify(page));
} finally { ws?.close();bridge.kill();p.close() }
