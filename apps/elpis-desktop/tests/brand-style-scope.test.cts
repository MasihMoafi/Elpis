// The wordmark's own <style> stays inside the wordmark (1 Nov: its `.light { opacity:0 }` hid the whole light-theme
// Workflows board, whose React Flow root has the class `light`; the agents were there and clickable but invisible).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openCanvas } = require('./canvas-fixture.cts');

test('in the light theme the flat Workflows board is drawn while the wordmark is on screen; the wordmark keeps its sweep', async () => {
  const f = await openCanvas(); const { page, canvas } = f;
  try {
    await canvas.locator('.react-flow__node-agent').first().waitFor();
    const seen = await page.evaluate(() => {
      const flow = document.querySelector('.react-flow'), sweep = document.querySelector('.size-wordmark .light');
      if (!flow) throw new Error('Workflows board is missing');
      return { light: flow.classList.contains('light'), flow: getComputedStyle(flow).opacity, wordmark: !!document.querySelector('.size-wordmark'),
        sweep: sweep ? sweep.getAnimations().length : -1 };
    });
    assert.equal(seen.light, true, 'the board is in its light mode');
    assert.equal(seen.wordmark, true, 'the wordmark is on screen');
    assert.equal(seen.flow, '1', 'the board is visible');
    assert.ok(seen.sweep >= 1, 'the wordmark still plays its light sweep');
  } finally { await f.close(); }
});

test('switching themes keeps the sidebar name visible without restarting its reveal or sweep', async () => {
  const f = await openCanvas(); const { page } = f;
  try {
    const mark = page.locator('.brand .size-wordmark');
    const sweep = await mark.evaluateHandle(async (svg: Element) => {
      const reveal = [...svg.querySelectorAll('.ribbon, .letter')].flatMap(part => part.getAnimations());
      if (!reveal.length) throw Error('Missing startup reveal');
      await Promise.all(reveal.map(animation => animation.finished));
      return svg.querySelector('.light')!.getAnimations()[0];
    });
    const dark = await page.locator('html').evaluate((root: Element) => root.classList.contains('dark'));
    for (const theme of dark ? ['light', 'dark', 'light'] : ['dark', 'light', 'dark']) {
      await page.getByRole('button', { name: `Use ${theme} theme`, exact: true }).click();
      await mark.locator(`[id$="-word-${theme}-title"]`).waitFor({ state: 'attached' });
      const result = await mark.evaluate((svg: Element, original: Animation) => {
        const parts = [...svg.querySelectorAll('.ribbon, .letter')];
        return {
          visible: parts.filter(part => getComputedStyle(part).opacity === '1').length,
          replaying: parts.some(part => part.getAnimations().some(animation => animation.playState !== 'finished')),
          continuous: svg.querySelector('.light')!.getAnimations().includes(original),
        };
      }, sweep);
      assert.deepEqual(result, { visible: 7, replaying: false, continuous: true }, theme);
    }
  } finally { await f.close(); }
});

test('the light on the new-chat and sidebar wordmarks keeps moving after its first sweep', async () => {
  const f = await openCanvas(); const { page } = f;
  try {
    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    const sweep = page.locator('.empty-state .empty-mark .light');
    await sweep.waitFor({ state: 'attached' });
    for (const theme of ['light', 'dark']) {
      const isDark = await page.locator('html').evaluate((element: Element) => element.classList.contains('dark'));
      if (isDark !== (theme === 'dark')) await page.getByRole('button', { name: `Use ${theme} theme` }).click();
      await page.locator(`.empty-mark [id$="-word-${theme}-title"]`).waitFor({ state: 'attached' });
      const visible = await page.locator('.empty-mark :is(.ribbon, .letter)').evaluateAll((parts: Element[]) =>
        parts.every(part => {
          for (const animation of part.getAnimations()) animation.currentTime = 0;
          return getComputedStyle(part).opacity === '1';
        }));
      assert.ok(visible, `${theme}: the complete name is visible on the first frame`);
      const frames = await sweep.evaluate(async (element: Element) => {
        const animation = element.getAnimations().find((item: Animation) => (item as CSSAnimation).animationName.endsWith('-sweep'));
        if (!animation) return null;
        animation.pause();
        animation.currentTime = 7350;
        await new Promise(requestAnimationFrame);
        const first = { opacity: getComputedStyle(element).opacity, transform: getComputedStyle(element).transform };
        animation.currentTime = 7850;
        await new Promise(requestAnimationFrame);
        return { iterations: animation.effect?.getTiming().iterations, first,
          second: { opacity: getComputedStyle(element).opacity, transform: getComputedStyle(element).transform } };
      });
      assert.ok(frames, `${theme}: the sweep exists`);
      assert.equal(frames.iterations, Infinity, `${theme}: the sweep repeats`);
      assert.ok(Number(frames.first.opacity) > 0, `${theme}: the light is visible on its second pass (${JSON.stringify(frames)})`);
      assert.notEqual(frames.first.transform, frames.second.transform, `${theme}: the light moves on its second pass`);
    }
    assert.equal(await page.locator('.brand .size-wordmark .light').evaluate((element: Element) =>
      getComputedStyle(element).animationIterationCount), 'infinite', 'the sidebar wordmark keeps its light moving too (10 Nov)');
  } finally { await f.close(); }
});
