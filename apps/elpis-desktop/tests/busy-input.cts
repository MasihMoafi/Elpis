import type { Locator, Page } from 'playwright-core';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./parity-fixture.cts');

type KeySample = { t: number; handled: number; first: number; second: number };
type TypingPage = typeof window & { timings: KeySample[]; firstGlyphs: Element[] };

test('compare visible draft interaction with different formula counts', async () => {
  const f = await fixture({ staticDir: process.env.ELPIS_TEST_STATIC_DIR, desktop: true, width: 1440, height: 900, chat: [['ready','Review','Ready.']] });
  const { page, composer }: { page: Page; composer: Locator } = f;
  try {
    await f.open('chat-a');
    await page.evaluate(() => {
      (window as TypingPage).timings = [];
      const times = new Map();
      document.addEventListener('input', event => {
        if (!(event.target instanceof HTMLTextAreaElement) || !event.target.matches('.composer textarea')) return;
        const t = performance.now();
        const a = (window as TypingPage).timings;
        const row = {t, handled: 0, first: 0, second: 0};
        times.set(event, row);
        a.push(row);
        requestAnimationFrame(() => { row.first = performance.now()-t;requestAnimationFrame(() => row.second=performance.now()-t); });
      }, true);
      document.addEventListener('input', event => {
        const sample=times.get(event); if(sample)sample.handled = performance.now()-sample.t;
        times.delete(event);
      });
    });
    for (const n of [0, 4, 24, 48]) {
      const phrase = 'Explain each step before starting the next one. ';
      const lead = Array.from({length:48},(_,i) => phrase + (i<n ? 'a**2 / b**2 = '+(i+2) : 'plain text '+(i+2)) + '  ').join('\n');
      const suffix = 'check my answer now';
      await composer.fill(lead);
      await page.waitForTimeout(290);
      const rendered = await page.locator('.draft-ink [data-sent-source]').count();
      assert.equal(rendered,n);
      await page.evaluate(()=>{
        (window as TypingPage).firstGlyphs=Array.from(document.querySelectorAll('.draft-ink .katex'));
        (window as TypingPage).timings=[];
      });
      await page.keyboard.type(suffix, {delay: 35});
      await page.waitForTimeout(250);
      assert.equal(await composer.inputValue(),lead+suffix);
      const kept=await page.evaluate(()=>Array.from(document.querySelectorAll('.draft-ink .katex')).filter((el,i)=>(window as TypingPage).firstGlyphs[i]===el).length);
      assert.equal(await page.locator('.draft-ink [data-sent-source]').count(),n);
      const samples=await page.evaluate(()=>(window as TypingPage).timings);
      assert.equal(samples.length,suffix.length);
      assert(samples.every(s=>s.handled>0 && s.second>0));
      const stats=(k:keyof KeySample)=>samples.map(x=>Math.round(x[k]*10)/10).sort((a,b)=>a-b).filter((_,i)=>[0,9,17,18].includes(i));
      console.log('DRAFT', JSON.stringify({n,rendered,kept,keys:samples.length,handled:stats('handled'),frame:stats('first'),paint:stats('second')}));
    }
    assert.deepEqual(f.errors,[]);
  } finally {await f.close();}
});
