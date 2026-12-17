// The real Files tree and chat links against the bridge's file reader. Measure from the
// dispatched click through a painted content frame, including layout and deferred highlighting.
import type { Page } from 'playwright-core';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs/promises') = require('node:fs/promises');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const { fixture } = require('./parity-fixture.cts');
const { widenSidePanel } = require('./controls.cts');
type Sample = { name: string; paintMs: number; longestTaskMs: number; rows: number; heapBytes: number };
type Probe = { start: number; paint: number; tasks: { start: number; duration: number }[]; observer: PerformanceObserver };
type ProbeWindow = Window & { fileProbe?: Probe };

async function arm(page: Page, action: 'open' | 'click' | 'keydown' = 'open') {
  await page.evaluate(({action,trace}) => {
    const target = window as ProbeWindow;
    target.fileProbe?.observer.disconnect();
    const observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) target.fileProbe?.tasks.push({ start: entry.startTime, duration: entry.duration });
    });
    const probe = { start: 0, paint: 0, tasks: [], observer };
    target.fileProbe = probe;
    observer.observe({ type: 'longtask' });
    document.addEventListener(action === 'open' ? 'click' : action, () => {
      performance.mark("first.click");
      probe.start = performance.now();
      if (trace) {
      const mounted = new MutationObserver(() => {
        if (document.querySelector('.cm-content')) {
          performance.mark('first.contents');
          mounted.disconnect();
        }
      });
      mounted.observe(document.body,{childList:true,subtree:true});
      }
      if (action !== 'open') return;
      const frame = () => {
        const text = document.querySelector<HTMLTextAreaElement>('.fe-text');
        const preview = document.querySelector('.cm-content, [aria-label="Read-only file contents"]');
        if ((text?.value || preview?.textContent) && (text ?? preview)?.getBoundingClientRect().height) {
          requestAnimationFrame(() => { performance.mark("first.painted"); probe.paint = performance.now(); });
        } else requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    }, { capture: true, once: true });
  }, {action,trace:!!process.env.ELPIS_PERF_TRACE});
}

async function finish(page: Page) {
  return page.evaluate(async () => {
    const probe = (window as ProbeWindow).fileProbe!;
    if (!probe.start) throw new Error('File interaction did not dispatch');
    // For interactions, allow a paint after the expected state before draining pending entries.
    if (!probe.paint) await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const end = probe.paint || performance.now();
    for (const entry of probe.observer.takeRecords()) probe.tasks.push({ start: entry.startTime, duration: entry.duration });
    probe.observer.disconnect();
    const resource = performance.getEntriesByType('resource').find(entry => entry.name.includes('/api/file?'));
    if (!resource || resource.startTime < probe.start || resource.startTime > end) throw new Error('missing file read during open');
    const tasks = probe.tasks.filter(task => task.start + task.duration >= probe.start && task.start < end);
    return {
      elapsedMs: end - probe.start,
      toRequest: resource.startTime - probe.start,
      transfer: resource.duration,
      after: probe.tasks.filter(task => task.start >= end).map(t=>t.duration),
      stalls: tasks.map(t=>[t.start-probe.start,t.duration]),
      longestTaskMs: Math.max(0, ...tasks.map(task => task.duration)),
      rows: document.querySelectorAll('.fe-line,.fe-gutter-line,.cm-line').length,
    };
  });
}

for (const siblings of [500, 2200, 4900]) test('record the first Rust open through visible text and verify file contents', async () => {
  const progress = (phase: string) => process.env.ELPIS_PERF_REPORT ? fs.appendFile(`${process.env.ELPIS_PERF_REPORT}.log`, `${Date.now()} ${phase}\n`) : Promise.resolve();
  await progress('preparing');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'elpis-file-open-'));
  const files = await import('../bridge/files.mts');
  const sourceFiles = [
    'core/src/session/tests.rs', 'tui/src/bottom_pane/chat_composer.rs',
    'core/src/config/config_tests.rs', 'tui/src/app/tests.rs', 'core/tests/suite/code_mode.rs',
  ];
  const names: string[] = [];
  await fs.mkdir(path.join(root, 'src'));
  for (const [index, file] of sourceFiles.entries()) {
    const name = `real-${index}.rs`; names.push(name);
    await fs.copyFile(path.resolve(__dirname, '../../../codex-rs', file), path.join(root, 'src', name));
  }
  const generated = Array.from({ length: 20_000 }, (_, line) => `// Rust line ${line + 1}`).join('\n');
  await fs.writeFile(path.join(root, 'src/generated.rs'), generated); names.push('generated.rs');
  const paged = Array.from({ length: 40_000 }, (_, line) => `// Paged Rust line ${line + 1}`).join('\n');
  await fs.writeFile(path.join(root, 'src/paged.rs'), paged); names.push('paged.rs');
  for (let i=0;i<siblings;i++) await fs.writeFile(path.join(root,'src','z-neighbor-'+i+'.ts'),'const n = 1;');
  const reads: number[] = [];
  const f: { page: Page; errors: string[]; open(id: string): Promise<void>; close(): Promise<void> } = await fixture({
    cwd: root, width: 1440, height: 900,
    ...(process.env.ELPIS_TEST_STATIC_DIR ? { staticDir: process.env.ELPIS_TEST_STATIC_DIR } : {}),
    chat: [['file-perf', 'Show the Rust', '`src/generated.rs:19000` and `src/paged.rs:39000`'], ['tail', 'Ready', 'Ready.']],
    routes: {
      '/api/files/dir': (_body: unknown, url: URL) => files.listDirectory(root, url.searchParams.get('dir') ?? ''),
      '/api/file': async (body: unknown, url: URL) => {
        if (body && typeof body === 'object') {
          const edit = body as { path?: unknown; content?: unknown; mtimeMs?: unknown };
          return files.writeFile(root, edit.path, edit.content, edit.mtimeMs);
        }
        const result = await files.readFile(root, url.searchParams.get('path'), {
          ...(url.searchParams.has('page') ? { page: Number(url.searchParams.get('page')) } : {}),
          ...(url.searchParams.has('line') ? { line: Number(url.searchParams.get('line')) } : {}),
          ...(url.searchParams.has('mtimeMs') ? { mtimeMs: Number(url.searchParams.get('mtimeMs')) } : {}),
        });
        reads.push(Buffer.byteLength(JSON.stringify(result))); return result;
      },
    },
  });
  await progress('fixture ready');
  const samples: Sample[] = [];
  try {
    await f.open('chat-a');
    await progress('chat ready');
    await f.page.getByRole('button', { name: 'Show side panel', exact: true }).click();
    const side = f.page.getByRole('region', { name: 'Side panel', exact: true });
    await side.getByRole('button', { name: 'New side panel tab', exact: true }).click();
    await f.page.getByRole('menuitem', { name: 'Files', exact: true }).click();
    await widenSidePanel(f.page, 700);
    const tree = side.getByRole('tree', { name: 'Project files' });
    await tree.getByRole('treeitem', { name: 'src', exact: true }).click();
    const cdp = await f.page.context().newCDPSession(f.page);
    type Span = {name:string; ts:number; dur:number; tid:number; pid:number};
    const trace: Span[] = [];
    if (process.env.ELPIS_PERF_TRACE) {
      cdp.on('Tracing.dataCollected', ({value}) => {
        for (const event of value) {
          const fields: Record<string, unknown> = event;
          const { name,ts,tid,pid,dur,args } = fields;
          if (typeof name !== 'string' || typeof ts !== 'number' || typeof tid !== 'number' || typeof pid !== 'number') continue;
          const data = args && typeof args === 'object' && 'data' in args ? args.data : null;
          const type = data && typeof data === 'object' && 'type' in data ? data.type : null;
          trace.push({name:typeof type === 'string' ? name + type : name,ts,tid,pid,dur:typeof dur === 'number' ? dur : 0});
        }
      });
      await cdp.send('Tracing.start', { categories: 'devtools.timeline,disabled-by-default-devtools.timeline,v8,blink.user_timing' });
    }
    await cdp.send('HeapProfiler.collectGarbage');
    const initial = (await cdp.send('Runtime.getHeapUsage')).usedSize;
    await tree.getByRole('treeitem',{name:'generated.rs',exact:true}).waitFor();
    await f.page.waitForTimeout(420);
    const count=await tree.locator('[role="treeitem"]').count();
    console.log("TREE",siblings,count);
    if (!siblings) assert.equal(count,names.length + 1);
    else {
      const row = (name:string) => tree.getByRole('treeitem',{name,exact:true});
      const last = row('z-neighbor-'+(siblings-1)+'.ts');
      await row('src').press('End');
      await last.waitFor({timeout:3000});
      assert.ok(await last.evaluate(el=>el === document.activeElement));
      {
        assert.equal(await last.getAttribute('aria-setsize'),String(siblings + names.length));
        assert.ok(count < 100);
      }
      await last.press('Home');
      assert.ok(await row('src').evaluate(el=>el === document.activeElement));
      await row('generated.rs').waitFor({timeout:3000});
      await tree.hover();
      await f.page.mouse.wheel(0,240000);
      await f.page.waitForFunction(()=> {
        const tree=document.querySelector('[aria-label="Project files"][role="tree"]')!;
        return tree.scrollHeight - tree.clientHeight - tree.scrollTop < 2;
      },null,{timeout:3500});
      await last.waitFor({timeout:3000});
      await f.page.mouse.wheel(0,-240000);
      await f.page.waitForFunction(()=>document.querySelector('[aria-label="Project files"][role="tree"]')!.scrollTop===0,null,{timeout:3500});
      await row('generated.rs').waitFor({timeout:3000});
      await f.page.waitForTimeout(420);
    }
    for (const name of ['real-0.rs']) {
      await progress(`opening ${name}`);
      // Close the previous document so the probe cannot mistake it for the new file.
      const close = side.getByRole('button', { name: /^Close .*\.rs$/ });
      if (await close.count()) await close.first().click();
      await cdp.send('HeapProfiler.collectGarbage');
      await cdp.send('Emulation.setCPUThrottlingRate',{rate:Number(process.env.ELPIS_CPU_RATE || 1)});
      if (process.env.ELPIS_PERF_TRACE) await f.page.evaluate(() => {
        let n=0;
        const mo=new MutationObserver(records=>{
          if(n++ < 10) performance.mark('first.change'+n+':'+records.length);
        });
        document.addEventListener('click',()=>mo.observe(document.body,{attributes:true,childList:true,subtree:true}),{capture:true,once:true});
      });
      await f.page.evaluate(() => {
        type Item = {name?:string;kind?:string;path?:string};
        const inspect = (list: Item[]) => list.length >= 500 && list[0]?.name === 'generated.rs';
        const now = () => performance.now();
        const store: [string,number,number][] = [];
        Object.defineProperty(window,'__reads',{value:store});
        // Only wrap this disposable page. Count the directory walk and work on the derived rows separately.
        const proto = Array.prototype;
        const entries=proto.entries;
        Object.defineProperty(proto,'entries',{configurable:true,writable:true,value:function(this:Item[]){
          if(!inspect(this)) return entries.call(this);
          const start = now(), length=this.length;
          function* time(list:Item[]){
            try {yield* entries.call(list)}
            finally {store.push(['directory',length,now()-start])}
          }
          return time(this);
        }});
        for (const key of ['filter','forEach','map'] as const) {
          const method=proto[key];
          Object.defineProperty(proto,key,{configurable:true,writable:true,value:function(this:Item[],...args:unknown[]){
            if(this.length<500 || this[0]?.kind!=='entry' || this[0]?.path!=='src')return Reflect.apply(method,this,args);
            const start=now();
            try {return Reflect.apply(method,this,args)}
            finally {store.push([key,this.length,now()-start])}
          }});
        }
      });
      await arm(f.page);
      await tree.getByRole('treeitem', { name, exact: true }).click();
      await f.page.waitForFunction(() => (window as ProbeWindow).fileProbe?.paint);
      await f.page.waitForTimeout(500);
      await side.locator('.cm-content [class*="hljs-"]').first().waitFor();
      const { elapsedMs: paintMs, ...measured } = await finish(f.page);
      samples.push({ name, paintMs, ...measured, heapBytes: (await cdp.send('Runtime.getHeapUsage')).usedSize - initial });
      assert.equal(reads.length,1);
      const firstLine=(await fs.readFile(path.join(root,'src',name),'utf8')).split('\n').find(line=>line.trim())!;
      assert.ok((await side.locator('.cm-content').innerText()).includes(firstLine.trim()));
      console.log("FILE",siblings,JSON.stringify(samples.at(-1)));
      const report=async (action:string)=>console.log("LIST",siblings,action,JSON.stringify(await f.page.evaluate(()=>Reflect.get(window,'__reads').splice(0))));
      await report("open");
      const editor=side.locator('.cm-content');
      await editor.click();
      await f.page.keyboard.press("Control+End");
      await f.page.keyboard.type('precise');
      await f.page.waitForTimeout(350);
      assert.ok((await editor.innerText()).includes('precise'));
      await report('seven keys');
      await progress(`painted ${name}: ${JSON.stringify(samples.at(-1))}`);
    }
    if (process.env.ELPIS_PERF_TRACE) {
      const completed = new Promise<void>(resolve => cdp.once('Tracing.tracingComplete', () => resolve()));
      await cdp.send('Tracing.end');
      await completed;
      const click = trace.find(t => t.name === 'first.click');
      assert.ok(click);
      const events = trace.filter(t => t.tid === click.tid && t.pid === click.pid &&
        t.ts + t.dur >= click.ts && t.ts - click.ts < 420000);
      const spans = events.filter(t=> t.dur > 2700 || t.name.startsWith('first.') ||
        /Resource(SendRequest|Finish|ReceiveResponse)/.test(t.name)).map(t=>[t.name,
          Math.round((t.ts-click.ts)/100)/10,Math.round(t.dur/100)/10]);
      const network = await f.page.evaluate(() => {
        const base=performance.getEntriesByName('first.click')[0]!.startTime;
        return performance.getEntriesByType('resource').filter(r=>r.name.includes('/api/file?')).map(r=>[r.startTime-base,r.startTime+r.duration-base]);
      });
      console.log("TRACE",siblings,JSON.stringify({network,spans}));
    }
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); await fs.rm(root, { recursive: true, force: true }); }
});
