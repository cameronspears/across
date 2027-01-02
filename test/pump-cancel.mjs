// node test/pump-cancel.mjs <local base URL>
// A failed send can unwind pump while the next slice is still being read.
import assert from 'node:assert/strict';
import { browser } from './lib.mjs';

const chrome = await browser();
try {
  const page = await chrome.newPage();
  await page.goto(process.argv[2]);
  const result = await page.evaluate(async () => {
    Object.defineProperty(navigator, 'hardwareConcurrency', { value: 4 });
    let created = 0, resume, probed;
    const gate = new Promise(resolve => { resume = resolve; });
    const probeDone = new Promise(resolve => { probed = resolve; });
    window.Worker = class { constructor() { created++; } };
    const raw = new Uint8Array(BLOCK);
    crypto.getRandomValues(raw.subarray(0, PROBE)); // leave the first block raw
    const first = new Blob([raw]);
    const second = new Blob([new Uint8Array(BLOCK)]);
    const file = {
      size: 3 * BLOCK,
      slice(at) {
        if (!at) return first;
        return {
          size: BLOCK,
          async arrayBuffer() {
            await gate;
            return second.arrayBuffer();
          },
        };
      },
    };
    const dc = { bufferedAmount: 0, send() { throw Error('cancelled'); } };
    const error = await pump(dc, file, CHUNK, { n: 0 }, true).catch(e => e.message);
    // Observe the next task after the compression probe's promise chain.
    window.Response = class extends Response {
      async arrayBuffer() {
        const bytes = await super.arrayBuffer();
        setTimeout(probed, 0);
        return bytes;
      }
    };
    resume();
    await probeDone;
    return { created, error };
  });
  assert.deepEqual(result, { created: 0, error: 'cancelled' });
  console.log('PASS cancellation during read-ahead');
} finally {
  await chrome.close();
}
