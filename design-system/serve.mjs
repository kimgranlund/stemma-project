// Serve a frozen, loopback-only review. The browser record lives outside the site and is
// attached to this snapshot only after comparing every file with the tested bytes.
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { KEY_PATTERN } from '../scripts/build-preview.mjs';

const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };

export function snapshot(site) {
  const files = new Map();
  const hashes = {};
  function collect(folder) {
    for (const entry of readdirSync(join(site, folder), { withFileTypes: true })) {
      const name = folder + entry.name;
      if (entry.isDirectory()) { collect(name + '/'); continue; }
      if (!entry.isFile() || !/^(?:src\/|design-system\/[\w-]+\.(?:html|js|css)$|index\.html$|preview\.json$|replay\/[\w-]+\.sse$)/.test(name)) {
        throw new Error('Unexpected review file ' + name);
      }
      const bytes = readFileSync(join(site, name));
      // The editor has two comments illustrating path shortening with a fictitious /Users/me/Work path.
      const text = bytes.toString().replaceAll('/Users/me/Work/', '');
      if (KEY_PATTERN.test(text) || /\/(?:Users|home)\/|[A-Z]:\\Users\\|file:\/\/\//i.test(text)) {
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
  const record = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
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
