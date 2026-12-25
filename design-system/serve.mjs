// Serve a frozen, loopback-only review. The browser record lives outside the site and is
// attached to this snapshot only after comparing every file with the tested bytes.
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { KEY_PATTERN } from '../scripts/build-preview.mjs';

export const runtime = [
  'index.html', 'guide.js', 'guide.css', 'identity.js', 'identity.css', 'cell.js', 'specimens.js', 'review.js',
  'type-tools.js', 'type-tools.css', 'tool-catalog.js', 'tool-studies.js',
  'font-entries.js', 'outline-entries.js', 'balance-entries.js',
  'inspect.js', 'inspect.css', 'trace.js', 'trace.css', 'inventory.js', 'inventory.css',
  'geometry.js', 'geometry.css', 'surfaces.js', 'surfaces.css', 'ownership.js', 'ownership.css',
  'materials.js', 'plates.js', 'materials.css', 'kit.js', 'kit.css', 'kit-index.js', 'kit-controls.js',
  'spacing.js', 'spacing.css', 'kerning.js', 'kerning.css',
  'alternate-sample.js', 'alternates.js', 'alternates.css',
  'accent-sample.js', 'accents.js', 'accents.css', 'shared.js', 'shared.css',
  'tension.js', 'tension.css', 'tension-proof.js',
  'continuity.js', 'continuity.css', 'continuity-proof.js',
  'drag.js', 'drag.css', 'drag-proof.js',
  'editors.html', 'editors.js', 'editors.css',
  'keys.js', 'keys.css', 'key-sample.html', 'key-sample.js',
  'states.js', 'states.css', 'key-routes.js', 'key-routes.css', 'state-proofs.js', 'state-matrix.js',
  'kit-inputs.js', 'kit-inputs.css', 'kit-shell.js', 'kit-shell.css', 'kit-drawing.js', 'kit-drawing.css',
  'coordinates.js', 'coordinates.css', 'evidence.js', 'evidence.css',
];
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };

export function snapshot(site) {
  const files = new Map();
  const hashes = {};
  function collect(folder) {
    for (const entry of readdirSync(join(site, folder), { withFileTypes: true })) {
      const name = folder + entry.name;
      if (entry.isDirectory()) { collect(name + '/'); continue; }
      const guide = name.startsWith('design-system/') && runtime.includes(name.slice('design-system/'.length));
      const editor = /^(?:src\/(?:[\w.-]+\/)*(?:[\w.-]+\.(?:js|mjs|css|json|svg)|LICENSE)|index\.html|preview\.json|replay\/[\w-]+\.sse)$/.test(name);
      if (!entry.isFile() || (!guide && !editor)) {
        throw new Error('Unexpected review file ' + name);
      }
      const bytes = readFileSync(join(site, name));
      // The editor has two comments illustrating path shortening with a fictitious /Users/me/Work path.
      const sample = name === 'src/agent/scriptCommitted.js' || name === 'src/core/shortPaths.js';
      const text = sample ? bytes.toString().replaceAll('/Users/me/Work/', '') : bytes.toString();
      if (KEY_PATTERN.test(text) || /\/(?:Users|home)\/|[A-Z]:\\Users\\|file:\/\/\//.test(text)) {
        throw new Error('Private path or key in ' + name);
      }
      hashes[name] = createHash('sha256').update(bytes).digest('hex');
      files.set(name, bytes);
    }
  }
  collect('');
  return { files, hashes };
}

export async function serve(dir, port = 0) {
  const { files, hashes } = snapshot(join(dir, 'site'));
  const { sha, builtAt } = JSON.parse(files.get('preview.json'));
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('Invalid preview revision');
  const path = join(dir, 'checked.json');
  let record;
  if (existsSync(path)) {
    try { record = JSON.parse(readFileSync(path, 'utf8')); } catch { /* An unreadable result gives no evidence. */ }
  }
  let status = { state: 'unverified', sha, builtAt };
  if (record) {
    const same = sha === record.sha && builtAt === record.builtAt && isDeepStrictEqual(hashes, record.hashes);
    status = same ? { ...status, state: 'checked', checkedAt: record.checkedAt, browsers: record.browsers }
      : { ...status, state: 'stale' };
  }
  files.set('design-system/review.json', Buffer.from(JSON.stringify(status)));
  const prefix = '/stemma-project/' + sha + '/';
  const server = createServer((req, res) => {
    if (!['127.0.0.1:' + port, 'localhost:' + port].includes(req.headers.host)) return res.writeHead(403).end();
    if (!['GET', 'HEAD'].includes(req.method)) return res.writeHead(405).end();
    const url = new URL('http://localhost' + req.url);
    if (url.pathname === '/' || url.pathname === '/design-system/') {
      return res.writeHead(302, { Location: prefix + url.pathname.slice(1) + url.search }).end();
    }
    if (!url.pathname.startsWith(prefix)) return res.writeHead(404).end();
    let name = url.pathname.slice(prefix.length);
    if (!name || name.endsWith('/')) name += 'index.html';
    if (!files.has(name)) return res.writeHead(404).end();
    const type = types[extname(name)] ?? 'text/plain';
    res.writeHead(200, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : files.get(name));
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
  port = server.address().port;
  return { base: 'http://127.0.0.1:' + port + prefix, server, hashes };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { port: { type: 'string' } } });
  if (positionals.length !== 1) throw new Error('Usage: node design-system/serve.mjs DIRECTORY [--port 5280]');
  const { base } = await serve(positionals[0], Number(values.port ?? 0));
  console.log(base + 'design-system/');
}
