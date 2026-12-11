#!/usr/bin/env node
// The local dev server: serves the app (no build step; the browser loads the ES
// modules and JSON modules directly) and the model gateway under /api/.
//
//   npm start                                   http://localhost:5173, live if ANTHROPIC_API_KEY is set
//   npm start -- --replay gateway/replay        replays recorded model turns: no key, no network
//   npm start -- --record gateway/recordings    live, and saves each upstream stream
//   PORT=8080 npm start
//
// It binds to 127.0.0.1 only and answers only to Host 127.0.0.1:PORT or
// localhost:PORT. It never serves dotfiles (.env, .git) or the gateway's folder.

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadConfig, createGateway, apiHandler } from '../gateway/gateway.mjs';
import { readKey, KEY_NAME, WORKSPACE_NAME } from '../gateway/upstream.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

/** A path the static server may answer: inside the repo, no dot segment, not the gateway. */
export function servable(rootDir, urlPath) {
  let decoded;
  try { decoded = decodeURIComponent(urlPath); } catch { return null; }
  if (decoded.includes('\0')) return null;
  const segments = decoded.split(/[\\/]+/).filter(Boolean);
  if (segments.some((s) => s.startsWith('.'))) return null;
  // Case-insensitive, and without trailing dots or spaces, because macOS and
  // Windows file systems treat /Gateway/ and /gateway./ as the gateway folder.
  if (segments[0]?.toLowerCase().replace(/[. ]+$/, '') === 'gateway') return null;
  const path = normalize(join(rootDir, decoded));
  if (path !== rootDir && !path.startsWith(rootDir + sep)) return null;
  return path;
}

export function createAppServer({ port = 5173, replay = null, record = null, env = process.env, gatewayOptions = {} } = {}) {
  const cfg = loadConfig();
  const envFile = join(root, '.env');
  const key = replay ? null : readKey(envFile, env, KEY_NAME);
  const workspace = replay ? null : readKey(envFile, env, WORKSPACE_NAME);
  const gw = createGateway(cfg, { key, workspace, replay, record, ...gatewayOptions });
  let boundPort = port;
  const allowedHosts = () => [`127.0.0.1:${boundPort}`, `localhost:${boundPort}`];
  const api = apiHandler(gw, { allowedHosts, maxRequestBytes: cfg.limits.maxRequestBytes });

  const server = createServer(async (req, res) => {
    if (!allowedHosts().includes(req.headers.host)) {
      res.writeHead(403, { 'content-type': 'text/plain' }).end('Wrong Host.');
      return;
    }
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) return api(req, res);
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
    try {
      let path = servable(root, url.pathname);
      if (!path) { res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found'); return; }
      if ((await stat(path)).isDirectory()) path = join(path, 'index.html');
      const body = await readFile(path);
      res.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
    }
  });
  const listen = () => new Promise((ok) => server.listen(port, '127.0.0.1', () => { boundPort = server.address().port; ok(boundPort); }));
  return { server, gateway: gw, listen, get port() { return boundPort; } };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { replay: { type: 'string' }, record: { type: 'string' }, port: { type: 'string' } } });
  const app = createAppServer({ port: Number(values.port ?? process.env.PORT ?? 5173), replay: values.replay ?? null, record: values.record ?? null });
  const port = await app.listen();
  const mode = { live: 'model gateway live', replay: `model gateway replaying ${values.replay}`, 'no-key': 'model gateway off: no ANTHROPIC_API_KEY' }[app.gateway.mode];
  console.log(`Stemma prototype at http://localhost:${port} (${mode})`);
}
