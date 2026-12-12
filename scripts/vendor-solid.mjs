// Vendor Solid 2.0 into src/vendor/solid/ from the npm registry, so the page,
// workers and Node tests load it as plain ES modules with no build step.
//
//   node scripts/vendor-solid.mjs           fetch, check integrity, copy, rewrite
//   node scripts/vendor-solid.mjs --check   check the vendored files against VERSIONS.json (no network)
//
// Kim chose Solid 2.0 with html templates on 12 December 2026
// (docs/design/code-rubric.md, section P). What it copies, per package:
//   solid-js 2.0.5          dist/solid.js, dist/internal.js (the browser build)
//   @solidjs/signals 2.0.5  dist/prod/** (the production build)
//   @solidjs/web 2.0.5      dist/web.js (the browser build)
//   @solidjs/html 2.0.3     dist/html.js
// Two changes, both mechanical: bare specifiers ('solid-js', '@solidjs/signals'
// ...) become relative paths into src/vendor/solid/, because Node has no import
// maps and the page should not need one either; and each file starts with
// // @ts-nocheck, so the type check covers our code, not Solid's builds. The npm tarball's SHA-512 integrity is
// checked before anything is copied.

import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { dirname, join, posix, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'src/vendor/solid');

const PACKAGES = [
  { name: 'solid-js', version: '2.0.5', dir: 'solid-js', files: ['dist/solid.js', 'dist/internal.js'] },
  { name: '@solidjs/signals', version: '2.0.5', dir: 'signals', files: ['dist/prod/'] },
  { name: '@solidjs/web', version: '2.0.5', dir: 'web', files: ['dist/web.js'] },
  { name: '@solidjs/html', version: '2.0.3', dir: 'html', files: ['dist/html.js'] },
];
// Where each bare specifier resolves inside src/vendor/solid/.
const SPECIFIERS = {
  'solid-js': 'solid-js/solid.js',
  'solid-js/internal': 'solid-js/internal.js',
  '@solidjs/signals': 'signals/index.js',
  '@solidjs/web': 'web/web.js',
};

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

async function walk(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...await walk(p));
    else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}

function rewrite(text, fileInOut) {
  return text.replace(/(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])([^'"]+)\2/g, (m, pre, q, spec) => {
    if (spec.startsWith('.')) return m;
    const target = SPECIFIERS[spec];
    if (!target) throw new Error(`${fileInOut}: no vendored file for the bare import '${spec}'; add it to SPECIFIERS`);
    let rel = posix.relative(posix.dirname(fileInOut), target);
    if (!rel.startsWith('.')) rel = `./${rel}`;
    return `${pre}${q}${rel}${q}`;
  });
}

async function vendor() {
  const work = join(tmpdir(), `stemma-solid-${process.pid}`);
  await rm(OUT, { recursive: true, force: true });
  const versions = { generated: 'by scripts/vendor-solid.mjs: do not edit by hand', packages: {}, files: {} };
  for (const pkg of PACKAGES) {
    const doc = await (await fetch(`https://registry.npmjs.org/${pkg.name}`)).json();
    const meta = doc.versions[pkg.version];
    const tgz = Buffer.from(await (await fetch(meta.dist.tarball)).arrayBuffer());
    const [alg, want] = meta.dist.integrity.split('-');
    const got = createHash(alg).update(tgz).digest('base64');
    if (got !== want) throw new Error(`${pkg.name}@${pkg.version}: integrity ${got} is not the registry's ${want}`);
    const dir = join(work, pkg.dir);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'pkg.tgz'), tgz);
    execFileSync('tar', ['xzf', 'pkg.tgz'], { cwd: dir });
    const src = join(dir, 'package');
    versions.packages[pkg.name] = { version: pkg.version, published: doc.time[pkg.version], integrity: meta.dist.integrity, license: meta.license };
    const copies = [];
    for (const f of pkg.files) {
      if (f.endsWith('/')) for (const p of await walk(join(src, f))) copies.push([p, join(pkg.dir, relative(join(src, f), p))]);
      else copies.push([join(src, f), join(pkg.dir, f.replace(/^dist\//, ''))]);
    }
    for (const [from, to] of copies) {
      const outRel = to.split('\\').join('/');
      const text = `// @ts-nocheck (vendored by scripts/vendor-solid.mjs)\n${rewrite(await readFile(from, 'utf8'), outRel)}`;
      await mkdir(dirname(join(OUT, outRel)), { recursive: true });
      await writeFile(join(OUT, outRel), text);
      versions.files[outRel] = sha256(text);
    }
    await writeFile(join(OUT, pkg.dir, 'LICENSE'), await readFile(join(src, 'LICENSE')));
  }
  await writeFile(join(OUT, 'VERSIONS.json'), JSON.stringify(versions, null, 2) + '\n');
  await rm(work, { recursive: true, force: true });
  console.log(`vendored ${Object.keys(versions.files).length} files into src/vendor/solid/`);
}

async function check() {
  const versions = JSON.parse(await readFile(join(OUT, 'VERSIONS.json'), 'utf8'));
  const bad = [];
  for (const [file, hash] of Object.entries(versions.files)) {
    const text = await readFile(join(OUT, file), 'utf8').catch(() => null);
    if (text == null) bad.push(`${file} is missing`);
    else if (sha256(text) !== hash) bad.push(`${file} was edited by hand`);
  }
  for (const p of await walk(OUT)) {
    const rel = relative(OUT, p).split('\\').join('/');
    if (!(rel in versions.files)) bad.push(`${rel} is not in VERSIONS.json`);
  }
  if (bad.length) { console.error(`solid: ${bad.join('; ')}. Run node scripts/vendor-solid.mjs`); process.exit(1); }
  console.log(`solid: ${Object.keys(versions.files).length} vendored files match VERSIONS.json`);
}

await (process.argv.includes('--check') ? check() : vendor());
