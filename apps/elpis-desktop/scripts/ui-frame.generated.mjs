// Canonical browser checks. Run sync.py to refresh portable project copies.
export async function inspectFrame(page, rule = {}) {
  if (rule.ready) await page.locator(rule.ready).first().waitFor({timeout: 10000});
  await page.evaluate(() => document.fonts.ready);
  const issues = await page.evaluate(rule => {
    const problems = [];
    const scope = rule.scope ? document.querySelector(rule.scope) : document.body;
    if (!scope?.getClientRects().length) return ['Missing visible frame ' + rule.scope];
    const visible = selector => [...scope.querySelectorAll(selector)].filter(el => el.getClientRects().length);
    if (document.documentElement.scrollWidth > innerWidth + 1) problems.push('Horizontal page overflow');
    if (rule.forbidden && document.querySelector(rule.forbidden)) problems.push('Forbidden control ' + rule.forbidden);
    for (const selector of rule.required || []) if (!visible(selector).length) problems.push('Missing control ' + selector);
    for (const selector of rule.inViewport || []) {
      const rect = visible(selector)[0]?.getBoundingClientRect();
      if (!rect || rect.top < -1 || rect.bottom > innerHeight + 1 || rect.left < -1 || rect.right > innerWidth + 1)
        problems.push('Outside viewport ' + selector);
    }
    for (const [container,item] of rule.contained || []) {
      const parent = visible(container)[0]?.getBoundingClientRect();
      const child = visible(item)[0]?.getBoundingClientRect();
      if (!parent || !child || child.top < parent.top-1 || child.bottom > parent.bottom+1 ||
          child.left < parent.left-1 || child.right > parent.right+1) problems.push('Clipped ' + item);
    }
    for (const [a,b] of rule.sameRows || []) {
      const left = visible(a), right = visible(b);
      if (!left.length || left.length !== right.length || left.some((el,i) =>
          Math.abs(el.getBoundingClientRect().top - right[i].getBoundingClientRect().top) > 1))
        problems.push('Rows out of alignment ' + a + ' and ' + b);
    }
    for (const [left, right] of rule.samePage || []) {
      const [a,b] = [left,right].map(s => visible(s)[0]?.getBoundingClientRect());
      if (!a || !b || Math.abs(a.left-b.left)>1 || Math.abs(a.right-b.right)>1)
        problems.push('Frame edges differ: ' + left + ' and ' + right);
    }
    for (const selector of [rule.singleLine && rule.reference, rule.singleLineItems].filter(Boolean)) {
      const items = visible(selector);
      if (!items.length) problems.push('Missing text ' + selector);
      for (const el of items) {
        const range = document.createRange();
        range.selectNodeContents(el);
        const lines = [...range.getClientRects()].filter(r => r.width && r.height);
        if (lines.some(r => r.top >= lines[0].bottom - 1) || el.scrollWidth > el.clientWidth + 1 && el.clientWidth)
          problems.push('Wrapped or clipped ' + selector);
      }
    }
    for (const el of visible('button, [role=button], [contenteditable]:not([contenteditable=false])')) {
      const css = getComputedStyle(el);
      if (css.textOverflow === 'ellipsis' || !el.clientWidth) continue;
      if ((['hidden','clip'].includes(css.overflowX) && el.scrollWidth > el.clientWidth + 1) ||
          (['hidden','clip'].includes(css.overflowY) && el.scrollHeight > el.clientHeight + 1))
        problems.push('Clipped control ' + (el.id || el.className || el.tagName));
    }
    return problems;
  }, rule);
  if (issues.length) throw Error(page.url() + ' ' + page.viewportSize().width + 'px: ' + issues.join(', '));
}
