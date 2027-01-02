// Local stand-in for Vercel. Same page, same headers, same /api handlers.
import http from 'node:http';
import { readFileSync, readdirSync } from 'node:fs';
import { Readable } from 'node:stream';
import { headerRules } from './lib/headers.js';
import * as signal from './api/signal.js';
import * as ice from './api/ice.js';
import * as guard from './api/guard.js';
import * as code from './api/code.js';
import * as event from './api/event.js';

const PORT = Number(process.env.PORT) || 8080;
const read = (file) => readFileSync(new URL(file, import.meta.url));
// every public/*.html, at its clean URL like Vercel's cleanUrls (index.html at /)
const html = Object.fromEntries(readdirSync(new URL('./public', import.meta.url)).filter((f) => f.endsWith('.html'))
  .map((f) => [f === 'index.html' ? '/' : `/${f.slice(0, -5)}`, read(`./public/${f}`)]));
const pages = {
  ...Object.fromEntries(Object.entries(html).map(([path, body]) => [path, { type: 'text/html; charset=utf-8', body }])),
  '/favicon.ico': { type: 'image/x-icon', body: read('./public/favicon.ico') },
  '/deflate.js': { type: 'text/javascript; charset=utf-8', body: read('./public/deflate.js') },
  '/sw.js': { type: 'text/javascript; charset=utf-8', body: read('./public/sw.js') },
  '/logo.svg': { type: 'image/svg+xml', body: read('./public/logo.svg') },
  '/apple-touch-icon.png': { type: 'image/png', body: read('./public/apple-touch-icon.png') },
  '/icon-192.png': { type: 'image/png', body: read('./public/icon-192.png') },
  '/icon-512.png': { type: 'image/png', body: read('./public/icon-512.png') },
  '/og.png': { type: 'image/png', body: read('./public/og.png') },
  '/site.webmanifest': { type: 'application/manifest+json', body: read('./public/site.webmanifest') },
  '/robots.txt': { type: 'text/plain; charset=utf-8', body: read('./public/robots.txt') },
  '/sitemap.xml': { type: 'application/xml', body: read('./public/sitemap.xml') },
};
const functions = { '/api/signal': signal, '/api/ice': ice, '/api/guard': guard, '/api/code': code, '/api/event': event };
const rules = headerRules(...Object.values(html).map((b) => b.toString('utf8'))).map((r) => ({ ...r, match: new RegExp(`^${r.source}$`) }));
const headersFor = (path) => rules.filter((r) => r.match.test(path)).flatMap((r) => r.headers.map((h) => [h.key, h.value]));

async function api(fn, path, req, res) {
  const handler = fn[req.method];
  if (!handler) return res.writeHead(405).end();
  const aborted = new AbortController();
  res.on('close', () => aborted.abort());
  // like Vercel, the client's own x-real-ip is replaced with the address it connected from
  const headers = { ...req.headers, 'x-real-ip': req.socket.remoteAddress };
  const request = new Request(new URL(req.url, `http://${req.headers.host}`), {
    method: req.method,
    headers,
    signal: aborted.signal,
    ...(req.method !== 'GET' && req.method !== 'HEAD' && { body: Readable.toWeb(req), duplex: 'half' }),
  });
  // like Vercel, handlers get a second argument (its request context)
  const response = await handler(request, { waitUntil() {} }).catch((err) => {
    console.error(err);
    return new Response(null, { status: 500 });
  });
  res.writeHead(response.status, [...headersFor(path), ...response.headers].flat());
  res.end(Buffer.from(await response.arrayBuffer()));
}

http.createServer((req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  if (Object.hasOwn(functions, path)) return api(functions[path], path, req, res);
  const page = pages[path];
  if (!page || (req.method !== 'GET' && req.method !== 'HEAD')) return res.writeHead(404, headersFor(path).flat()).end();
  res.writeHead(200, [...headersFor(path), ['Content-Type', page.type], ['Content-Length', page.body.length]].flat());
  res.end(req.method === 'HEAD' ? undefined : page.body);
}).listen(PORT, () => console.log(`Across on http://localhost:${PORT}`));
