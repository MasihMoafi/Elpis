import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFileSync, readdirSync, mkdtempSync, writeFileSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {resolve} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {strict as assert} from 'node:assert';
import mock from './lib/mock-provider.cts';

function sample(pid: number) {
  const rows: string[] = [];
  function visit(id: number) {
    const file = (key: string) => readFileSync(`/proc/${id}/${key}`, 'utf8');
    const size = Number(file('smaps_rollup').match(/^Pss:\s+(\d+)/m)?.[1]);
    const cmd = file('cmdline');
    rows.push(cmd.includes('shadcn') ? 'shadcn' : cmd.includes('browser-mcp') ? 'browser' : cmd.includes('schedule-mcp') ? 'scheduler' : 'engine');
    return size;
  }
  let total = visit(pid);
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    try {
      if (Number(readFileSync(`/proc/${name}/status`, 'utf8').match(/^PPid:\s+(\d+)/m)?.[1]) === pid) total += visit(Number(name));
    } catch { /* transient child */ }
  }
  return {mib: Math.round(total / 1024), workers: Object.fromEntries(['shadcn','browser','scheduler'].map(k => [k,rows.filter(x => x === k).length]))};
}
async function trial(build: string) {
  const home = mkdtempSync('/tmp/chat-');
  const provider = new mock.Provider();
  await provider.start();
  writeFileSync(`${home}/config.toml`, `model="gpt-5.5"
model_provider="fixture"
sandbox_mode="workspace-write"
[features]
subagents=false
[model_providers.fixture]
name="Fixture"
base_url="${provider.url}"
wire_api="responses"
requires_openai_auth=false
[mcp_servers.shadcn]
command="${process.execPath}"
args=["${resolve('probe/node_modules/shadcn/dist/index.js')}","mcp"]
`);
  const engine = spawn(resolve(build, 'elpis'), ['app-server'], {cwd:home,env:{PATH:process.env.PATH, HOME:home, ELPIS_HOME:home,CODEX_HOME:home,CODEX_AUTH_HOME:home}});
  engine.stderr.on('data', chunk => { if (/error/i.test(String(chunk))) console.error(String(chunk).slice(0,300)); });
  const lines = createInterface({input:engine.stdout})[Symbol.asyncIterator]();
  let id = 0;
  const send = (method:string, params:object) => engine.stdin.write(JSON.stringify({method,params,id:++id})+'\n');
  async function receive(method?:string) {
    for (;;) {
      const line = await lines.next();
      if (line.done) throw Error('engine ended');
      const msg = JSON.parse(line.value);
      if (msg.error) throw Error(JSON.stringify(msg.error));
      if (method ? msg.method === method : msg.id === id) return method ? msg.params : msg.result;
    }
  }
  try {
    send('initialize',{clientInfo:{name:'elpis-desktop',version:'1.0.0'},capabilities:{experimentalApi:true}}); await receive();
    engine.stdin.write('{"method":"initialized"}\n');
    const begin = performance.now();
    for (let i=0;i<5;i++) {
      const config: Record<string,object> = {};
      for (const [name,file] of [['elpis_browser','browser'],['elpis_automations','schedule']]) {
        config[`mcp_servers.${name}`] = {command:process.execPath,args:[resolve(`apps/elpis-desktop/bridge/${file}-mcp.mts`)],env:{ELPIS_BROWSER_CAPABILITY:`test-${i}`}};
      }
      send('thread/start',{cwd:home, model:'gpt-5.5', config});
      const threadId = (await receive()).thread.id;
      provider.actions.push(mock.message('OK'));
      send('turn/start',{threadId,input:[{type:'text',text:'Say OK',text_elements:[]}]});
      const done = await receive('turn/completed');
      assert.equal(done.threadId,threadId); assert.equal(done.turn.status,'completed');
      assert.equal(provider.requests.length,i+1);
      const tools = JSON.stringify(provider.requests[i].body.tools);
      assert(tools.includes('shadcn'),tools.slice(0,250));
    }
    const elapsedMs = Math.round(performance.now()-begin);
    await sleep(1500);
    const stats = sample(engine.pid!);
    console.log('MEASURE',JSON.stringify({build,elapsedMs,...stats}));
    assert.equal(stats.workers.browser,5); assert.equal(stats.workers.scheduler,5);
    assert.equal(stats.workers.shadcn,build==='before'?5:1);
  } finally {
    engine.stdin.end(); provider.close();
    if (engine.exitCode===null) await once(engine,'exit');
  }
}
for(let i=0;i<3;i++) for(const build of process.argv.slice(2)) await trial(build);
