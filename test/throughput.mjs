// node test/throughput.mjs <local port> [second port] ... (one pair per port)
import puppeteer from 'puppeteer-core';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir, loadavg } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import net from 'node:net';

const size = Number(process.env.MIB || 32) * 2 ** 20;
assert(Number.isSafeInteger(size) && size > 0 && size % 4 === 0);
assert(process.argv.length > 2, 'provide a local dev server port');
const dir = mkdtempSync(join(tmpdir(), 'across-'));
const peers = [];
const hash = b => createHash('sha256').update(b).digest('hex');
function fixture(kind) {
  const buf = Buffer.alloc(size);
  let seed = 123456789;
  for (let i = 0; i < size;) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    if (kind === 'random') {
      buf.writeUInt32LE(seed >>> 0, i);
      i += 4;
    } else {
      i += buf.write(JSON.stringify({ event: 'download', id: seed >>> 0, status: 200, path: '/assets/image.png' }) + '\n', i);
    }
  }
  if (kind === 'mixed') {
    // Compressible, compressible, incompressible, short tail.
    for (let i = 16 << 20; i < Math.min(size, 24 << 20); i += 4) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      buf.writeUInt32LE(seed >>> 0, i);
    }
  }
  const file = join(dir, kind + '.bin');
  writeFileSync(file, buf);
  return { file, want: hash(buf) };
}

async function tcp() {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const client = net.connect(server.address().port, '127.0.0.1');
  const [other] = await once(server, 'connection');
  server.close();
  const block = Buffer.alloc(1 << 20, 123);
  for (const [from, to] of [[client, other], [other, client]]) {
    let bytes = 0;
    const start = performance.now();
    const done = new Promise(resolve => to.on('data', b => {
      bytes += b.length;
      if (bytes === block.length * 256) resolve();
    }));
    for (let i = 0; i < 256; i++) if (!from.write(block)) await once(from, 'drain');
    await done;
    console.log('TCP MB/s', Math.round(bytes / (performance.now() - start) / 1000));
  }
  client.end();
  other.end();
}

async function peer(id) {
  const out = join(dir, id);
  mkdirSync(out, { recursive: true });
  const browser = await puppeteer.launch({
    headless: true, executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  });
  peers.push(browser);
  const cdp = await browser.target().createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: out, eventsEnabled: true });
  const page = await browser.newPage();
  page.on('dialog', dialog => dialog.accept());
  page.on('pageerror', err => console.error(err));
  await page.evaluateOnNewDocument(mode => {
    // Refuse STUN/TURN. This benchmark should never send payloads to a provider.
    const Peer = RTCPeerConnection;
    window.RTCPeerConnection = class extends Peer {
      constructor(config) {
        if (config?.iceServers?.length) throw Error('Use a local server with relay disabled');
        super(config);
      }
    };
    const m = window.sample = { wire: 0, peak: 0, messages: 0, empty: 0, zipped: 0 };
    if (mode === 'old') delete window.CompressionStream;
    if (mode === 'disabled') delete window.Worker;
    const post = window.Worker?.prototype.postMessage;
    m.jobs = 0;
    if (post) Worker.prototype.postMessage = function (...args) {
      m.jobs++;
      if (mode === 'error') {
        this.dispatchEvent(new Event('error'));
        return;
      }
      return post.apply(this, args);
    };
    const send = RTCDataChannel.prototype.send;
    RTCDataChannel.prototype.send = function (data) {
      if (typeof data === 'string') {
        const t = JSON.parse(data).t;
        if (t === 'z') m.zipped++;
        if (t === 'got') m.got = performance.now();
      } else {
        if (!this.bufferedAmount) m.empty++;
        m.wire += data.byteLength;
        m.messages++;
      }
      send.call(this, data);
      m.peak = Math.max(m.peak, this.bufferedAmount);
    };
  }, process.env.MODE);
  return { id, out, page, cdp };
}

async function run(port, kind, { file, want }, a, b) {
  const base = 'http://127.0.0.1:' + Number(port);
  const start = performance.now();
  await a.page.goto(base);
  await (await a.page.$('#file')).uploadFile(file);
  await a.page.waitForFunction(() => document.querySelector('#link').value.includes('#'));
  const link = await a.page.$eval('#link', el => el.value);
  assert.equal(new URL(link).origin, base);
  await b.page.goto(link);
  await b.page.waitForSelector('#go:not([hidden])', { timeout: 15000 });
  const metrics = () => Promise.all([a, b].map(p => p.page.metrics()));
  const before = await metrics();
  const finish = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('download timeout')), 60000);
    function progress(e) {
      if (e.state === 'inProgress') return;
      clearTimeout(timer);
      b.cdp.off('Browser.downloadProgress', progress);
      if (e.state === 'completed') resolve(performance.now());
      else reject(Error(e.state));
    }
    b.cdp.on('Browser.downloadProgress', progress);
  });
  const ready = performance.now();
  await b.page.click('#go');
  const end = await finish.catch(async error => {
    console.error(await b.page.$eval('#msg', el => el.textContent));
    throw error;
  });
  await b.page.waitForFunction(() => window.sample.got);
  await a.page.waitForSelector('#again:not([hidden])');
  const after = await metrics();
  const saved = join(b.out, kind + '.bin');
  assert.equal(hash(readFileSync(saved)), want);
  rmSync(saved);
  const ms = Math.round(end - ready);
  const sample = await a.page.evaluate(() => window.sample);
  if (process.env.MODE === 'old' || kind === 'random') assert.equal(sample.zipped, 0);
  if (process.env.MODE === 'error') assert.equal(sample.jobs, 1);
  if (process.env.MODE === 'disabled') assert.equal(sample.jobs, 0);
  console.log(JSON.stringify({ port, kind, size, from: a.id, ms, setup: Math.round(ready - start),
    MBps: +(size / ms / 1000).toFixed(2), load: loadavg()[0],
    taskMs: after.map((p,i) => Math.round((p.TaskDuration - before[i].TaskDuration)*1000)),
    heapMiB: after.map(p => Math.round(p.JSHeapUsedSize / 2**20)),
    ...sample }));
}

try {
  await tcp();
  for (const kind of (process.env.KINDS || 'random,logs').split(',')) {
    const fixtureData = fixture(kind);
    for (const port of process.argv.slice(2)) {
      // Isolate downloads and service worker state across versions.
      const a = await peer('A'), b = await peer('B');
      console.log(await peers[0].version());
      await run(port, kind, fixtureData, a, b);
      await run(port, kind, fixtureData, b, a);
      await Promise.all(peers.splice(0).map(p => p.close()));
    }
  }
} finally {
  await Promise.all(peers.map(p => p.close()));
  rmSync(dir, { recursive: true, force: true });
}
