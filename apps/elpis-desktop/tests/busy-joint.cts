import type { Locator, Page } from 'playwright-core';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');
const { widenSidePanel } = require('./controls.cts');

type StreamingPage = typeof window & { paints: number[]; slow: [number, number][] };

test('plain text while a long chat streams with Files beside it', {timeout: 100000}, async () => {
  const threadId='chat-a',turnId='typing-live',itemId='typing-reply';
  const chat=Array.from({length:300},(_,i)=>['turn-'+i,'Review file '+i,'Response '+i+'. '+ 'This change needs review. '.repeat(5).trim()]);
  const data=Array.from({length:500},(_,i)=>({name:'neighbor-'+i+'.ts',dir:false}));
  const f=await fixture({staticDir:process.env.ELPIS_TEST_STATIC_DIR,desktop:true,width:1570,height:950,chat,
    routes:{'/api/files/dir':()=>({data})}});
  const { page, composer }: { page: Page; composer: Locator } = f;
  try {
    await f.open(threadId);
    await page.getByRole('button',{name:'Show side panel',exact:true}).click();
    await page.getByRole('button',{name:'New side panel tab',exact:true}).click();
    await page.getByRole('menuitem',{name:'Files',exact:true}).click();
    await widenSidePanel(page,590);
    const tree=page.getByRole('tree',{name:'Project files'});
    const first = tree.getByRole('treeitem',{name:'neighbor-0.ts',exact:true});
    const last = tree.getByRole('treeitem',{name:'neighbor-499.ts',exact:true});
    await first.press('End');
    await last.waitFor({timeout:3000});
    assert.ok(await last.evaluate(el=>el === document.activeElement));
    await last.press('Home');
    assert.ok(await first.evaluate(el=>el === document.activeElement));
    await composer.focus();
    await page.waitForTimeout(460);
    await page.evaluate(()=>{
      (window as StreamingPage).paints=[];(window as StreamingPage).slow=[];
      const obs=new PerformanceObserver(entries=>(window as StreamingPage).slow.push(...entries.getEntries().map((e): [number, number] => [e.startTime, e.duration])));
      obs.observe({type:'longtask'});
      document.addEventListener('input',e=>{
        if(!(e.target instanceof HTMLTextAreaElement) || !e.target.matches('.composer textarea'))return;
        const t=performance.now();
        requestAnimationFrame(()=>requestAnimationFrame(()=>(window as StreamingPage).paints.push(performance.now()-t)));
      },true);
    });
    const suffix='Please send the file when ready.';
    f.emit('message',{method:'turn/started',params:{threadId,turn:{id:turnId}}});
    f.emit('message',{method:'item/started',params:{threadId,turnId,item:{id:itemId,type:'agentMessage',text:'',status:'inProgress'}}});
    let sent=0,body='';
    const update = () => {
      const delta = 'word' + (++sent) + ' ';
      body += delta;
      f.emit('message', { method:'item/agentMessage/delta', params:{ threadId,turnId,itemId,delta } });
    };
    update();
    await page.locator('.message.agent').last().filter({hasText:'word1'}).waitFor();
    const start=await page.evaluate(()=>performance.now());
    for(const letter of suffix) {
      update();
      await page.keyboard.type(letter,{delay:35});
    }
    assert.equal(sent,suffix.length+1);
    const end=await page.evaluate(()=>performance.now());
    await page.waitForFunction(count=>(window as StreamingPage).paints.length===count,suffix.length);
    assert.equal(await composer.inputValue(),suffix);
    const samples=await page.evaluate(()=>({times:(window as StreamingPage).paints,slow:(window as StreamingPage).slow}));
    const sorted=samples.times.sort((a,b)=>a-b);
    const ms=samples.slow.filter(([t,d])=>t+d>=start && t<=end).map(([,d])=>d);
    f.emit('message',{method:'item/completed',params:{threadId,turnId,item:{id:itemId,type:'agentMessage',text:body,status:'completed'}}});
    f.emit('message',{method:'turn/completed',params:{threadId,turn:{id:turnId,status:'completed'}}});
    await page.getByText(body.trim(),{exact:true}).waitFor();
    assert.equal(await composer.inputValue(),suffix);
    assert.ok(await first.isVisible());
    await first.press('End');
    await last.waitFor({timeout:3000});
    assert.ok(await last.evaluate(el=>el === document.activeElement));
    assert.equal(await composer.inputValue(),suffix);
    assert.deepEqual(f.errors,[]);
    assert.equal(sorted.length, suffix.length);
    console.log("JOINT", JSON.stringify({
      keys: sorted.length, deltas: sent, elapsed: Math.round(end-start),
      p95: sorted[Math.ceil(.95*sorted.length)-1], max: sorted.at(-1),
      longTasks: ms.length, maxLong: Math.max(0,...ms),
    }));
  } finally {await f.close()}
});
