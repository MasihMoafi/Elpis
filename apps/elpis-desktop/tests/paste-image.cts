import type { Locator } from 'playwright-core';

const { PNG }: { PNG: Buffer } = require('./parity-fixture.cts');

/** Paste a real image without touching the workstation clipboard. Optionally pause only its first byte read. */
async function pasteImage(composer: Locator, name: string, hold = false) {
  await composer.focus();
  const gate = await composer.evaluateHandle((box, { name, bytes, hold }) => {
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const gate = { reading: false, release };
    if (hold) {
      const read = File.prototype.arrayBuffer;
      File.prototype.arrayBuffer = async function () {
        if (this.name === name && !gate.reading) {
          File.prototype.arrayBuffer = read;
          gate.reading = true;
          await pending;
        }
        return read.call(this);
      };
    }
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array(bytes)], name, { type: 'image/png' }));
    const paste = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
    if (box.dispatchEvent(paste)) throw new Error('The composer did not accept the pasted image');
    return gate;
  }, { name, bytes: Array.from(PNG), hold });
  if (hold) await composer.page().waitForFunction(gate => gate.reading, gate);
  else await gate.dispose();
  return async () => {
    if (!hold) return;
    await gate.evaluate(gate => gate.release());
    await gate.dispose();
  };
}

module.exports = { pasteImage };
