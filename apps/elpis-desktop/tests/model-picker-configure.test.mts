import { compileFunction } from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import type { ReactElement, ReactNode } from 'react';

type ElementProps = { children: ReactNode; onClick(): void; onOpenChange(open: boolean): void; items: { model: string }[]; open: boolean; role: string; title: string; 'aria-label': string; 'data-value': string };
type Element = ReactElement<ElementProps>;
type View<T> = { render(): T; effects(): void; dispose(): void };
type EffectSlot = { deps: unknown[]; cleanup?: (() => void) | undefined };
type MockResponse = { ok: boolean; json(): Promise<object> };
type MockFetch = (url: string) => Promise<MockResponse>;
const setMockFetch = (mock: MockFetch) => { Reflect.set(globalThis, 'fetch', mock); };
const require = createRequire(import.meta.url), React: typeof import('react') = require('react');
const { transpileModule, ModuleKind, JsxEmit, ScriptTarget }: typeof import('@typescript/typescript6') = require('@typescript/typescript6');
const root = fileURLToPath(new URL('../', import.meta.url));
function fixture<T = Element>(relative: string, name: string, props: object | string, seed: Record<number, unknown> = {}): View<T> {
  const slots: unknown[] = [], pending: (() => void)[] = [], cache = new Map<string, { exports: Record<string, (props: object | string) => T> }>(); let cursor = 0;
  const hooks = { ...React,
    useMemo(make: () => unknown, deps: unknown[]) {
      const key = cursor++, old = slots[key] as { deps: unknown[]; value: unknown } | undefined;
      if (old && deps.every((value, index) => Object.is(value, old.deps[index]))) return old.value;
      const value = make();
      slots[key] = { deps, value };
      return value;
    },
    useState(initial: unknown) { const key = cursor++; if (!(key in slots)) slots[key] = key in seed ? seed[key] : typeof initial === 'function' ? initial() : initial; return [slots[key], (next: unknown) => { slots[key] = typeof next === 'function' ? next(slots[key]) : next; }]; },
    useRef(initial: unknown) { const key = cursor++; if (!(key in slots)) slots[key] = { current: initial }; return slots[key]; },
    useEffect(effect: () => undefined | (() => void), deps: unknown[]) { const key = cursor++, old = slots[key] as EffectSlot | undefined; if (!old || deps.some((value, index) => !Object.is(value, old.deps[index]))) { const slot: EffectSlot = { deps, cleanup: old?.cleanup }; slots[key] = slot; pending.push(() => { old?.cleanup?.(); slot.cleanup = effect(); }); } },
  };
  function load(file: string): Record<string, (props: object | string) => T> {
    const cached = cache.get(file); if (cached) return cached.exports;
    const module: { exports: Record<string, (props: object | string) => T> } = { exports: {} }; cache.set(file, module); const local = createRequire(file);
    const imports = (id: string) => {
      if (id === 'react') return hooks;
      if (!id.startsWith('@/')) return local(id);
      const target = path.join(root, id.slice(2));
      const found = ['.tsx', '.ts', ''].map(extension => target + extension).find(existsSync); assert.ok(found); return load(found);
    };
    const { outputText } = transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ModuleKind.CommonJS, jsx: JsxEmit.ReactJSX, target: ScriptTarget.ES2022 } });
    compileFunction(outputText, ['require', 'module', 'exports'])(imports, module, module.exports);
    return module.exports;
  }
  const Component = load(path.join(root, relative))[name]; assert.ok(Component);
  return { render() { cursor = 0; return Component(props); }, effects() { for (const effect of pending.splice(0)) effect(); }, dispose() { for (const slot of slots) (slot as EffectSlot | null | undefined)?.cleanup?.(); } };
}
function elements(node: ReactNode): Element[] { if (React.isValidElement<ElementProps>(node)) return [node, ...React.Children.toArray(node.props.children).flatMap(elements)]; return Array.isArray(node) ? node.flatMap(elements) : []; }

const button = (tree: Element, label: string) => elements(tree).find(element => element.props.children === label && typeof element.props.onClick === 'function');
const models = [{ id: 'sol', model: 'sol', displayName: 'Sol' }];

const choice = { id: 'local', provider: 'local', label: 'Local server', models: [] };
const pickerProps = { choices: [choice], models: [], model: 'saved', choiceId: 'local', disabled: false, onChange() { assert.fail('Configuration must not change the selected model'); } };
// The engine's shared list (lib/model-catalog.ts), which every open also refreshes; these tests are about connections.
const ENGINE = '/api/models?refresh=true';
const connectionsOnly = (handler: MockFetch): MockFetch => async url => url === ENGINE ? { ok: true, json: async () => ({ data: [] }) } : handler(url);
async function open(view: View<Element>) { view.render().props.onOpenChange(true); view.render(); view.effects(); await new Promise(setImmediate); return view.render(); }

test('catalog error offers connection setup and closes the popup before navigation', async () => {
  const previous = globalThis.fetch, calls: string[] = []; let configured = 0;
  setMockFetch(connectionsOnly(async url => { calls.push(url); return { ok: false, json: async () => ({ error: 'Set up the connection address.' }) }; }));
  const view = fixture('components/model-picker.tsx', 'ModelPicker', { ...pickerProps, onConfigure() { assert.equal(view.render().props.open, false); configured++; } });
  try {
    const tree = await open(view);
    const status = elements(tree).find(element => element.props.role === 'status' && element.props.title); assert.ok(status);
    assert.equal(status.props.children, 'Set up the connection address.', 'an actionable message stays, quietly');
    assert.equal(elements(tree).filter(element => element.props.role === 'alert').length, 0);
    assert.ok(button(tree, 'Try again'));
    const configure = button(tree, 'Manage connections'); assert.ok(configure, 'catalog error needs a path to connection setup');
    configure.props.onClick();
    assert.equal(configured, 1); assert.equal(view.render().props.open, false);
    assert.deepEqual(calls, ['/api/models?provider=local&refresh=true']);
  } finally { view.dispose(); globalThis.fetch = previous; }
});

test('optional setup callback is absent safely; retry recovers without changing the selected model', async () => {
  const previous = globalThis.fetch; let calls = 0;
  setMockFetch(connectionsOnly(async () => ++calls === 1 ? { ok: false, json: async () => ({ error: 'Unavailable' }) } : { ok: true, json: async () => ({ data: [{ id: 'saved', model: 'saved' }] }) }));
  const view = fixture('components/model-picker.tsx', 'ModelPicker', pickerProps);
  try {
    let tree = await open(view); assert.equal(button(tree, 'Manage connections'), undefined);
    const retry = button(tree, 'Try again'); assert.ok(retry); retry.props.onClick(); view.render(); view.effects(); await new Promise(setImmediate);
    tree = view.render(); assert.equal(button(tree, 'Manage connections'), undefined); assert.equal(button(tree, 'Try again'), undefined);
    assert.equal(calls, 2); assert.equal(tree.props.open, true);
  } finally { view.dispose(); globalThis.fetch = previous; }
});

test('inherited subscription defaults retain their provider identity while exact route matches take precedence', () => {
  const choices = [{ id: '', label: 'OpenAI', models }];
  for (const [defaultModel, provider] of [
    ['claude/opus', 'Anthropic'],
    ['agy/gpt-oss', 'Antigravity'],
    ['openai-credits/gpt-6.2-sol', 'OpenAI API credits'],
    ['sol', 'OpenAI'],
  ]) {
    const view = fixture('components/model-picker.tsx', 'ModelPicker', { ...pickerProps, choices, models, choiceId: '', model: '', defaultModel });
    const trigger = elements(view.render()).find(element => element.props['aria-label'] === 'Model');
    assert.ok(trigger); assert.ok(trigger.props.title.endsWith(` · ${provider}`), trigger.props.title);
  }
  const explicit = fixture('components/model-picker.tsx', 'ModelPicker', { ...pickerProps, choices: [{ ...choice, models: [{ id: 'own', model: 'claude/opus', displayName: 'Own model' }] }], model: 'claude/opus' });
  const trigger = elements(explicit.render()).find(element => element.props['aria-label'] === 'Model'); assert.ok(trigger); assert.equal(trigger.props.title, 'Own model · Local server');
});

test('the model and its credit route appear once, even while the catalog loads', () => {
  const model = 'openai-credits/gpt-6.3-astra', label = 'OpenAI API credits';
  const entry = { model, id: model, displayName: `gpt-6.3-astra (${label})` };
  for (const data of [[], [entry]]) {
    const credits = { id: 'openai-credits/', label, models: data };
    const view = fixture('components/model-picker.tsx', 'ModelPicker', {
      ...pickerProps, choices: [credits], models: data, choiceId: credits.id, model,
    });
    const trigger = elements(view.render()).find(node => node.props['aria-label'] === 'Model');
    assert.ok(trigger);
    assert.equal(trigger.props.title, 'gpt-6.3-astra · OpenAI API credits');
    assert.equal(trigger.props['data-value'], model);
    assert.ok(elements(trigger).some(node => node.props.children === 'Credits'));
    view.dispose();
  }
});

test('a saved connection revision replaces its catalog without remounting or changing the selected model', async () => {
  const previous = globalThis.fetch; let calls = 0;
  setMockFetch(connectionsOnly(async () => ({ ok: true, json: async () => ({ data: [{ id: 'model-' + ++calls, model: 'model-' + calls, displayName: 'Reported model ' + calls }] }) })));
  const props = { ...pickerProps, choices: [{ ...choice, catalogVersion: 'v1' }] };
  const view = fixture('components/model-picker.tsx', 'ModelPicker', props);
  try {
    assert.deepEqual((await open(view)).props.items.map(item => item.model), ['model-1']);
    props.choices = [{ ...choice, catalogVersion: 'v2' }];
    assert.deepEqual(view.render().props.items, [], 'models from the old connection must stop being offered immediately');
    view.effects(); await new Promise(setImmediate);
    assert.deepEqual(view.render().props.items.map(item => item.model), ['model-2']);
    assert.equal(calls, 2);
    const trigger = elements(view.render()).find(element => element.props['aria-label'] === 'Model'); assert.ok(trigger); assert.equal(trigger.props['data-value'], 'saved');
  } finally { view.dispose(); globalThis.fetch = previous; }
});

test('a late catalog from the previous connection revision cannot replace the new one', async () => {
  const previous = globalThis.fetch; let calls = 0, release: (() => void) | undefined;
  setMockFetch(connectionsOnly(async () => {
    const request = ++calls;
    if (request === 1) await new Promise<void>(resolve => { release = resolve; });
    return { ok: true, json: async () => ({ data: [{ id: request === 1 ? 'old' : 'new', model: request === 1 ? 'old' : 'new' }] }) };
  }));
  const props = { ...pickerProps, choices: [{ ...choice, catalogVersion: 'v1' }] };
  const view = fixture('components/model-picker.tsx', 'ModelPicker', props);
  try {
    await open(view);
    props.choices = [{ ...choice, catalogVersion: 'v2' }];
    view.render(); view.effects(); await new Promise(setImmediate);
    assert.deepEqual(view.render().props.items.map(item => item.model), ['new']);
    assert.ok(release); release(); await new Promise(setImmediate);
    assert.deepEqual(view.render().props.items.map(item => item.model), ['new']);
    assert.equal(calls, 2);
  } finally { release?.(); view.dispose(); globalThis.fetch = previous; }
});

test('every open lists the engine and the connection again; a model added since appears and the selection stays', async () => {
  const previous = globalThis.fetch, calls: string[] = []; let listed = ['model-a'];
  setMockFetch(async url => { calls.push(url); return { ok: true, json: async () => ({ data: listed.map(model => ({ id: model, model })) }) }; });
  const view = fixture('components/model-picker.tsx', 'ModelPicker', pickerProps);
  try {
    assert.deepEqual((await open(view)).props.items.map(item => item.model), ['model-a']);
    view.render().props.onOpenChange(false);
    listed = ['model-a', 'model-b'];
    assert.deepEqual((await open(view)).props.items.map(item => item.model), ['model-a', 'model-b']);
    assert.deepEqual(calls.filter(url => url === ENGINE).length, 2, 'the engine list is asked for on each open');
    assert.deepEqual(calls.filter(url => url !== ENGINE), ['/api/models?provider=local&refresh=true', '/api/models?provider=local&refresh=true']);
    const trigger = elements(view.render()).find(element => element.props['aria-label'] === 'Model'); assert.ok(trigger); assert.equal(trigger.props['data-value'], 'saved');
  } finally { view.dispose(); globalThis.fetch = previous; }
});

test('a failed engine refresh with a last list says nothing; the list and the selection stay (4 Nov)', async () => {
  const previous = globalThis.fetch;
  let down = false;
  setMockFetch(async url => url === ENGINE
    ? (down ? { ok: false, json: async () => ({ error: 'Could not fetch the model list from `openai`: request timed out (ELPIS_RUNTIME_ERROR; request 9515c544)' }) } : { ok: true, json: async () => ({ data: [{ id: 'engine-a', model: 'engine-a' }] }) })
    : { ok: true, json: async () => ({ data: [{ id: 'saved', model: 'saved' }] }) });
  const view = fixture('components/model-picker.tsx', 'ModelPicker', pickerProps);
  try {
    await open(view); view.render().props.onOpenChange(false);
    down = true;
    const tree = await open(view);
    const words = elements(tree).flatMap(element => [element.props.children].flat()).filter(child => typeof child === 'string').join(' ');
    assert.equal(elements(tree).filter(element => element.props.role === 'alert').length, 0, 'no error is shown');
    assert.ok(!/ELPIS_RUNTIME_ERROR|request timed out|Could not/.test(words), `no error text, code or request id: ${words}`);
    assert.equal(button(tree, 'Try again'), undefined, 'the last list is there, so there is nothing to retry by hand');
    assert.ok(tree.props.items.length > 0, 'the last list stays');
    const trigger = elements(tree).find(element => element.props['aria-label'] === 'Model'); assert.ok(trigger); assert.equal(trigger.props['data-value'], 'saved');
  } finally { view.dispose(); globalThis.fetch = previous; }
});

test('a connection failure is said in plain words, without codes or request ids', () => {
  const plain = (error: string) => fixture<string>('components/model-picker.tsx', 'plainCatalogError', error).render();
  assert.equal(plain('Could not fetch the model list from `openai`: request timed out (ELPIS_RUNTIME_ERROR; request 9515c544-1fff)'), 'Could not reach this connection. Try again in a moment.');
  assert.equal(plain('Set up the connection address.'), 'Set up the connection address.', 'an actionable message stays');
});
