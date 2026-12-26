// Exercise the actual desktop panel without credentials or a paid request.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { setTimeout as pause } from 'node:timers/promises';
import { _electron } from 'playwright-core';

const model = 'gpt-6.2-astra';
const home = fs.mkdtempSync('/tmp/elpis-context-');
const socket = path.join(home, 'bridge.sock');
const api = createServer((req, res) => {
  if (req.url === '/v1/models') return res.writeHead(200, {'content-type':'application/json'}).end(JSON.stringify({object:'list',data:[{id:model,object:'model'}]}));
  if (req.url !== '/v1/responses') return res.writeHead(404).end();
  const text = 'answer '.repeat(200);
  const output = [{type:'message',role:'assistant',id:'msg_test',status:'completed',content:[{type:'output_text',text,annotations:[]}]}];
  const response = {id:'resp_test',status:'completed',output,usage:{input_tokens:20000,output_tokens:350,total_tokens:20350}};
  res.writeHead(200, {'content-type':'text/event-stream'}).end(
    `data: ${JSON.stringify({type:'response.output_text.delta',delta:text})}\n\ndata: ${JSON.stringify({type:'response.completed',response})}\n\ndata: [DONE]\n\n`);
});
api.listen(0,'127.0.0.1');
await once(api, 'listening');
const address = api.address();
assert.ok(address && typeof address !== 'string');
const env = {PATH: process.env.PATH!, DISPLAY: process.env.DISPLAY!, XAUTHORITY: process.env.XAUTHORITY!, HOME:home, LANG:'C.UTF-8',
  ELPIS_HOME:home, CODEX_HOME:home, ELPIS_ENGINE_BIN:path.resolve(process.argv[2]!), ELPIS_NODE_BIN:process.execPath,
  XDG_RUNTIME_DIR:home, XDG_CONFIG_HOME:path.join(home,'cfg'), TMPDIR:home, OPENAI_CREDITS_API_KEY:'test-only',
  OPENAI_CREDITS_BASE_URL:`http://127.0.0.1:${address.port}/v1`};
fs.writeFileSync(path.join(home,'config.toml'), `openai_base_url="http://127.0.0.1:${address.port}/native"\n`);
let id = '';
try {
  for (const phase of ['live','restart']) {
    const service = spawn(process.execPath,['--optimize-for-size',path.resolve('../../tools/elpis-claude/acp-bridge.mts')],{
      cwd:home,stdio:'inherit',env:{...env,ELPIS_SHARED_BRIDGE:'1',ELPIS_BRIDGE_SOCKET:socket}});
    let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
    try {
      for (let n=0;n<200 && !fs.existsSync(socket);n++) await pause(50);
      assert.ok(fs.existsSync(socket));
      app = await _electron.launch({executablePath:path.resolve('node_modules/electron/dist/electron'),
        args:[process.cwd(),'--no-sandbox','--disable-gpu','--ozone-platform=x11','--js-flags=--optimize-for-size',...(id ? [`--open-thread=${id}`] : [])],
        env:{...env,ELPIS_APP_BRIDGE_SOCKET:socket}});
      const page = await app.firstWindow();
      page.setDefaultTimeout(15000);
      await page.getByRole('textbox',{name:'Message Elpis',exact:true}).waitFor();
      await page.locator('.startup-splash').waitFor({state:'detached'});
      if (!id) {
        id = await page.evaluate(async ({home,model}) => {
          const post = async (route:string,body:object) => {
            const res = await fetch('/api/threads'+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
            if (!res.ok) throw Error(await res.text());
            return res.json();
          };
          const {thread} = await post('',{name:'Credit ledger check',cwd:home,permissions:'ask'});
          await post(`/${thread.id}/turns`,{text:'hello',model:`openai-credits/${model}`});
          return thread.id;
        }, {home,model});
        await app.evaluate(({app}, thread) => app.emit('second-instance', {}, ['elpis','--open-thread',thread], '', {openThread:thread}), id);
      }
      await page.getByText(/answer answer answer/).first().waitFor().catch(async error => {
        console.log('isolated desktop', (await page.locator('body').innerText()).slice(-900));
        throw error;
      });
      await page.addLocatorHandler(page.getByRole('alertdialog'), async dialog => {
        console.log('isolated startup dialog', (await dialog.innerText()).slice(0,300));
        const dismiss = dialog.getByRole('button', {name:/^(Cancel|Close|Not now|Dismiss|OK|Skip|Later)$/i});
        if (await dismiss.count()) await dismiss.first().click();
        else await page.keyboard.press('Escape');
      });
      await page.locator('.composer .context-ring').click();
      const panel = page.getByRole('dialog',{name:'Context window usage'});
      const head = panel.locator('.context-ledger-head:enabled').filter({hasText:'Context window'});
      await head.waitFor();
      if (await head.getAttribute('aria-expanded') !== 'true') await head.click();
      const row = panel.locator('li[data-category="agentMessages"]');
      await row.waitFor();
      assert.match(await row.innerText(),/Agent messages\s+≈350/);
      console.log(phase, 'credits panel:', await row.innerText());
    } finally {
      await app?.close();
      if (service.exitCode === null && service.signalCode === null) {
        const exited = once(service,'exit',{signal:AbortSignal.timeout(10000)});
        service.kill();
        await exited;
      }
    }
  }
} finally {
  api.closeAllConnections(); api.close();
  fs.rmSync(home,{recursive:true,force:true,maxRetries:5});
}
