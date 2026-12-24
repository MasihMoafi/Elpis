// Exercise the visible shadcn controls, including their portals, rather than
// mutating hidden inputs or retaining native-select-only test operations.
// A87's approved main colour comes from the new-chat logo, never from the token under test.
import type { BrowserContext, Locator, Page } from 'playwright-core';
const fsSync: typeof import('node:fs') = require('node:fs');
const pathSync: typeof import('node:path') = require('node:path');
const accentMatch = fsSync.readFileSync(pathSync.join(__dirname, '../public/branding/elpis-wordmark-amber-light-loop.svg'), 'utf8')
  .match(/<linearGradient\b[^>]*id="elpis-word-light-gold"[^>]*>\s*<stop\b[^>]*stop-color="(#[\da-f]+)"/i);
if (!accentMatch?.[1]) throw Error('Logo accent missing');
const LOGO_ACCENT = accentMatch[1];
export type Controls = { chooseOption: typeof chooseOption; controlValue: typeof controlValue; guardDesktopStore: typeof guardDesktopStore };
/** Optional review evidence from existing asserting cases; names include their theme and layout state. */
async function captureReview(page: Page, name: string) {
  const directory = process.env.ELPIS_REVIEW_SHOTS;
  if (!directory) return;
  const fs = require('node:fs/promises'), path = require('node:path');
  await fs.mkdir(directory, { recursive: true });
  await page.screenshot({ path: path.join(directory, `${name}.png`), animations: 'disabled' });
}
async function openList(locator: Locator) {
  const page = locator.page();
  await locator.click();
  // A select can live inside an open combobox (the advanced model form).
  // Follow its aria-controls after the portal mounts, keeping this exact list
  // for the close assertion instead of matching the outer combobox's list.
  const id = await locator.and(page.locator('[aria-controls]')).getAttribute('aria-controls');
  const content = page.locator(`[id=${JSON.stringify(id)}]`);
  return content.and(page.getByRole('listbox')).or(content.getByRole('listbox'));
}
async function chooseOption(locator: Locator, value: unknown) {
  const page = locator.page();
  const list = await openList(locator);
  const options = list.getByRole('option');
  const option = value && typeof value === 'object' && 'label' in value
    ? list.getByRole('option', { name: value.label as string, exact: true })
    : options.and(page.locator(`[data-value=${JSON.stringify(String(value))}]`));
  await option.click();
  // The next control must not see the previous select's options during its exit animation.
  await list.waitFor({ state: 'detached' });
}
async function controlValue(locator: Locator) {
  // The catalog can replace a fallback input with a select between two awaits.
  return locator.evaluate(element => {
    const selected = element.getAttribute('data-value');
    if (selected !== null) return selected;
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) return element.value;
    throw new Error('Expected a select trigger or a native value control');
  });
}
// Settings replaces the sidebar, as in the ChatGPT app: leave it the way a user does before using the sidebar.
async function leaveSettings(page: Page) {
  const back = page.getByRole('button', { name: 'Back to app', exact: true });
  if (await back.isVisible().catch(() => false)) await back.click();
}
/** Opens Settings the way a user does: the gear at the sidebar's bottom, then the named page ('Models & accounts', ...) when one is given.
 * Settings replaces the sidebar, so a test that is in Settings leaves it first. */
async function openSettings(page: Page, item = 'Settings') {
  await leaveSettings(page);
  await page.locator('aside.sidebar').getByRole('button', { name: 'Settings', exact: true }).click();
  if (item !== 'Settings') await page.getByRole('tab', { name: item, exact: true }).click();
}
/** Switches the theme to 'dark' or 'light' with the theme button beside Settings. */
async function chooseTheme(page: Page, theme: string) { await leaveSettings(page); await page.locator('aside.sidebar').getByRole('button', { name: `Use ${theme} theme`, exact: true }).click(); }
async function sidebar(page: Page) { await leaveSettings(page); return page.locator('aside'); }
/** Drags the open side panel's left edge until the panel is `width` pixels wide, as a person widens it: the panel opens
 * only as wide as the sidebar (A217, "same size of th left pane"), so a case that needs a wide panel widens it first. */
async function widenSidePanel(page: Page, width: number) {
  const handle = page.getByRole('separator', { name: 'Resize side panel', exact: true });
  await handle.hover();
  const from = await page.getByRole('region', { name: 'Side panel', exact: true }).boundingBox();
  const edge = await handle.boundingBox();
  if (!from || !edge) throw Error('Side panel bounds missing');
  const x = edge.x + edge.width / 2, y = edge.y + edge.height / 2;
  await page.mouse.move(x, y); await page.mouse.down();
  await page.mouse.move(x - (width - from.width), y, { steps: 8 }); await page.mouse.up();
  await page.waitForFunction(width => { const panel = document.querySelector('section[aria-label="Side panel"]'); if (!panel) throw Error('Side panel missing'); return panel.getBoundingClientRect().width >= width - 1; }, width);
}
/** Makes the page's stub of the desktop store (window.elpisDesktop.storage) refuse what the real one refuses
 * (STORE_KEYS in desktop/state.cts): a refused key throws, uncaught, as "Unsupported workspace value", so the test's
 * pageerror check fails. Add it before the stub's own init script. */
async function guardDesktopStore(target: Page | BrowserContext) {
  const { STORE_KEYS }: { STORE_KEYS: RegExp } = require('../desktop/state.cts');
  await target.addInitScript((source: string) => {
    const allowed = new RegExp(source); let current: unknown;
    const guard = (inner: (key: string, ...rest: unknown[]) => unknown, key: string, rest: unknown[]) => { if (allowed.test(key)) return inner(key, ...rest); setTimeout(() => { throw Error(`Unsupported workspace value: ${key}`); }); };
    Object.defineProperty(window, 'elpisDesktop', { configurable: true, get: () => current, set: (value: { storage?: Record<string, unknown> }) => {
      const storage = value?.storage;
      if (storage) for (const name of ['setItem', 'removeItem', 'saveItem']) if (typeof storage[name] === 'function') { const inner = storage[name] as (key: string, ...rest: unknown[]) => unknown; storage[name] = (key: string, ...rest: unknown[]) => guard(inner, key, rest); }
      current = value;
    } });
  }, STORE_KEYS.source);
}
/** Unapproved oranges in the light theme (hue 15–50°, saturated, mid lightness), as `selector: property value`.
 * A87 approves one logo colour and its exact interaction mixes. Light text still uses ink.
 * Colours are read back from a canvas pixel, so color-mix(), oklch() and gradients count as what is drawn. */
const oranges = (page: Page, exclude = '', approvedAccents = false) => page.evaluate(({ exclude, approvedAccents, accent }) => {
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
  const context = canvas.getContext('2d', { willReadFrequently: true }); if (!context) throw Error('Canvas context missing');
  const rgba = (value: string) => { context.clearRect(0, 0, 1, 1); context.fillStyle = '#000'; context.fillStyle = value; context.fillRect(0, 0, 1, 1); return context.getImageData(0, 0, 1, 1).data; };
  // A87 approves these exact colours, including the existing focus and message-edge mixes.
  // Resolve the mixes through CSS just as the renderer does; no hue range is exempted.
  const resolve = (value: string) => {
    const probe = document.createElement('span'); probe.style.color = value; document.body.append(probe);
    const pixel = [...rgba(getComputedStyle(probe).color)]; probe.remove(); return pixel;
  };
  const main = resolve(accent);
  const focus = resolve(`color-mix(in srgb, ${accent} 80%, var(--hud-edge))`);
  const message = approvedAccents ? resolve(`color-mix(in oklch, ${accent} 70%, transparent)`) : [];
  const hover = resolve(`color-mix(in srgb, ${accent}, white 8%)`);
  const pressed = resolve(`color-mix(in srgb, ${accent}, white 16%)`);
  const approved = (element: Element, property: string, colour: string) => {
    const pixel = rgba(colour), same = (expected: number[]) => expected.length === pixel.length && expected.every((value, at) => value === pixel[at]);
    // Chart categories have their own bright palette; surrounding controls retain the theme accent.
    if (property === 'background-color' && element.matches('.context-ledger .context-bar-segment[data-category]')) {
      const category = getComputedStyle(element).getPropertyValue('--context-category').trim();
      return !!category && same(resolve(category));
    }
    if (property === 'stroke' && element.matches('.elpis-working-rotor')) return same(main);
    if (property === 'color' && !approvedAccents) return false;
    return same(main)
      || (property === 'background-color' && element.matches('.primary-cut:active:not(:disabled)') && same(pressed))
      || (property === 'background-color' && element.matches('.primary-cut:hover:not(:disabled)') && same(hover))
      || (/^border-.*-color$/.test(property) && element.matches('.composer, .composer-tray') && same(focus))
      || (property === 'border-right-color' && element.matches('.message.user') && same(message));
  };
  const orange = (value: string) => {
    const [r, g, b, a] = rgba(value); if (r === undefined || g === undefined || b === undefined || a === undefined) throw Error('Incomplete pixel'); if (a < 40) return false;
    const [R, G, B] = [r / 255, g / 255, b / 255], max = Math.max(R, G, B), min = Math.min(R, G, B), light = (max + min) / 2, delta = max - min;
    if (!delta) return false;
    const saturation = delta / (1 - Math.abs(2 * light - 1));
    const hue = max === R ? 60 * (((G - B) / delta) % 6) : max === G ? 60 * ((B - R) / delta + 2) : 60 * ((R - G) / delta + 4);
    return hue >= 15 && hue <= 50 && saturation >= 0.5 && light >= 0.25 && light <= 0.85;
  };
  const colours = (text: string) => text.match(/(?:rgba?|color|oklab|oklch|lab|lch|hsla?)\([^()]*\)|#[0-9a-f]{3,8}\b/gi) ?? [];
  const name = (element: Element) => `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ''}${[...element.classList].slice(0, 2).map(c => `.${c}`).join('')}`;
  const hits = new Set<string>();
  for (const element of document.querySelectorAll('body *')) {
    if (exclude && element.closest(exclude)) continue;
    if (!element.getClientRects().length) continue;
    const style = getComputedStyle(element);
    if (style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
    const checks: [string, string][] = [['background-color', style.backgroundColor], ['box-shadow', style.boxShadow], ['background-image', style.backgroundImage]];
    if ([...element.childNodes].some(node => { if (node.nodeType !== 3) return false; if (node.textContent === null) throw Error('Text missing'); return node.textContent.trim(); })) checks.push(['color', style.color]);
    for (const side of ['top', 'right', 'bottom', 'left']) if (parseFloat(style.getPropertyValue(`border-${side}-width`)) > 0) checks.push([`border-${side}-color`, style.getPropertyValue(`border-${side}-color`)]);
    if (style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0) checks.push(['outline-color', style.outlineColor]);
    if (element instanceof SVGElement) checks.push(['fill', style.fill], ['stroke', style.stroke]);
    for (const [property, value] of checks) {
      for (const colour of colours(value ?? '')) if (orange(colour) && !approved(element, property, colour)) {
        hits.add(`${name(element)}: ${property} ${colour}`);
      }
    }
  }
  return [...hits];
}, { exclude, approvedAccents, accent: LOGO_ACCENT });
/** A87: one logo colour; other oranges (including the former Send colour and brown) still fail. */
const unapprovedOranges = (page: Page, exclude = '') => oranges(page, exclude, true);
/** Opens a select and lists every option whose text is cut off: clipped by the menu or the option, or running under
 * the check mark. Measures the glyphs themselves (a Range), so ellipsis and overflow:hidden both count as cut. */
async function optionsCut(trigger: Locator) {
  const page = trigger.page();
  const list = await openList(trigger);
  await list.waitFor();
  const cut = await list.evaluate(listbox => {
    const box = (element: Element) => element.getBoundingClientRect();
    const clips = (element: Element) => { const out = []; for (let node: Element | null = element; node && node !== document.body; node = node.parentElement) if (getComputedStyle(node).overflowX !== 'visible') out.push(box(node)); return out; };
    return [...listbox.querySelectorAll('[role="option"]')].flatMap(option => {
      const text = option.firstElementChild ?? option, range = document.createRange();
      range.selectNodeContents(text);
      if (option.textContent === null) throw Error('Option text missing');
      const glyphs = [...range.getClientRects()].filter(rect => rect.width > 0), name = option.textContent.trim();
      const problems = [];
      if (text.scrollWidth > text.clientWidth + 1 && getComputedStyle(text).overflowX !== 'visible') problems.push(`${name}: text is ${text.scrollWidth}px in ${text.clientWidth}px`);
      for (const clip of clips(text)) if (glyphs.some(rect => rect.right > clip.right + 1 || rect.left < clip.left - 1)) { problems.push(`${name}: runs past the menu`); break; }
      const check = [...option.children].find(child => child !== text && child.querySelector('svg'));
      if (check && check.getClientRects().length) { const mark = box(check); if (glyphs.some(rect => rect.right > mark.left && rect.left < mark.right && rect.bottom > mark.top && rect.top < mark.bottom)) problems.push(`${name}: runs under the check mark`); }
      return problems;
    });
  });
  await page.keyboard.press('Escape');
  await list.waitFor({ state: 'hidden' });
  return cut;
}
/** A disabled primary action must name its missing requirement visibly beside the button, including for keyboard users. */
async function assertDialogActionsExplained(dialog: Locator, expected?: RegExp) {
  const assert: typeof import('node:assert/strict') = require('node:assert/strict');
  const actions = dialog.locator('[data-slot="alert-dialog-footer"] button:disabled').filter({ hasNotText: /^(Cancel|Close)$/ });
  assert.ok(await actions.count(), 'expected an unavailable action');
  for (const action of await actions.all()) {
    const description = await action.getAttribute('aria-describedby');
    assert.ok(description, `${await action.innerText()} is unavailable without an associated reason`);
    const reasons = [];
    for (const id of description.split(/\s+/)) {
      const reason = dialog.locator(`[id="${id}"]`);
      assert.equal(await reason.isVisible(), true, `reason ${id} is not visible`);
      assert.equal(await reason.evaluate(node => !!node.closest('[data-slot="alert-dialog-footer"]')), true, 'reason must be beside the action');
      reasons.push(await reason.innerText());
    }
    if (expected) assert.match(reasons.join(' '), expected);
  }
}
/** Picks a row action (Pin, Bookmark, Archive, ...) from the chat's "…" menu: hover shows only that menu (R83, 27 Oct: no duplicate inline actions). */
async function rowAction(page: Page, row: Locator, chat: string, item: string) {
  await row.hover(); await row.getByRole('button', { name: `Actions for ${chat}`, exact: true }).click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
}
/** Escape backs out one level at a time. Wait for each exiting popup before addressing its parent. */
async function dismissThreadMenu(page: Page) {
  const menus = page.getByRole('menu');
  for (let count = await menus.count(); count > 0; count = await menus.count()) {
    await page.keyboard.press('Escape');
    await menus.nth(count - 1).waitFor({ state: 'hidden' });
  }
}
/** Opens the shared chat menu's named submenu before finding its action. */
async function threadMenuItem(page: Page, name: string | RegExp) {
  const opening: Record<string, string> = { 'Open in Elpis TUI': 'Elpis TUI', 'Open session in split view': 'Split view', 'Open session in new window': 'New window' };
  const organize = typeof name === 'string' && /^(Put under|Unnest chat|Move .*project|New project from)/.test(name);
  const parent = opening[String(name)] ? 'Open in' : organize ? 'Organize' : null;
  if (parent) {
    const trigger = page.getByRole('menuitem', { name: parent, exact: true });
    if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.hover();
    await page.getByRole('menu', { name: parent, exact: true }).waitFor();
  }
  const wanted = name === 'New project from these…' ? /^New project from (?:this chat|\d+ chats)…$/ : opening[String(name)] ?? name;
  return page.getByRole('menuitem', { name: wanted, exact: typeof wanted === 'string' });
}
async function openBoardTools(scope: Locator | Page) {
  const toggle = scope.getByRole('button', { name: 'Board tools', exact: true });
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
  await scope.getByRole('combobox', { name: 'Workflow pattern', exact: true }).waitFor();
}

async function openPatterns(scope: Locator | Page) {
  await openBoardTools(scope);
  await chooseOption(scope.getByRole('combobox', { name: 'Workflow pattern', exact: true }), 'more');
  await scope.getByRole('complementary', { name: 'Architectures', exact: true }).waitFor();
}
/** Lists load more as their edge scrolls into view (components/load-on-scroll.tsx): scroll the chat to its top once and wait for that part. */
async function scrollToLoadEarlier(page: Page, scroller = '.chat-scroll') {
  await page.locator(scroller).evaluate(node => { node.scrollTop = 0; });
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !document.querySelector('.load-on-scroll[data-loading]'));
}
/** Waits up to 5 s for `read` to report true, for a value the app sets late (focus put back a frame, a timer or a message
 * after the action): a single read right after the action races it, and failed on slow runners. */
async function untilTrue(read: () => Promise<unknown>, message: string) {
  for (const deadline = Date.now() + 5000; !(await read()); await new Promise(resolve => setTimeout(resolve, 50)))
    if (Date.now() > deadline) throw new Error(message);
}

/** Leave and reopen the same saved conversation to read its history again. */
async function reopenChat(page: Page) {
  const id = await page.locator('.thread-row.active').first().getAttribute('data-thread-id');
  if (!id) throw new Error('No active chat to reopen');
  await page.locator('aside.sidebar .new-chat').click();
  await page.locator(`.thread-row[data-thread-id="${id}"] .thread-link`).first().click();
}

/** Both Zen controls keep a black outline as the fill changes, even with a custom accent. */
async function checkZenLeaf(control: Locator, enabled: boolean) {
  const { fill, stroke, strokeWidth, strokeOpacity } = await control.locator('svg:visible').evaluate(svg => {
    const shape = svg.querySelector('path') ?? svg;
    const { fill, stroke, strokeWidth, strokeOpacity } = getComputedStyle(shape);
    return { fill, stroke, strokeWidth, strokeOpacity };
  });
  if (stroke !== 'rgb(0, 0, 0)' || !(parseFloat(strokeWidth) > 0) || Number(strokeOpacity) !== 1)
    throw Error(`Expected a solid black Zen leaf outline, got ${stroke} at ${strokeWidth} and opacity ${strokeOpacity}`);
  const [red = 0, green = 0, blue = 0] = (fill.match(/\d+/g) ?? []).map(Number);
  const matches = enabled ? green > red && green > blue : red >= green && green > blue * 2;
  if (!matches || !fill.startsWith('rgb(')) throw Error(`Expected a solid ${enabled ? 'green' : 'yellow'} Zen leaf, got ${fill}`);
}

module.exports = { checkZenLeaf, reopenChat, untilTrue, scrollToLoadEarlier, openBoardTools, openPatterns, rowAction, threadMenuItem, dismissThreadMenu, LOGO_ACCENT, assertDialogActionsExplained, captureReview, chooseOption, chooseTheme, controlValue, guardDesktopStore, leaveSettings, openSettings, optionsCut, oranges, unapprovedOranges, sidebar, widenSidePanel };
