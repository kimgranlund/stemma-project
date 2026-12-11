#!/usr/bin/env node
// Build one static preview of the app from a source tree: the page, its
// modules and the recorded model run, with no gateway and never a key. The
// preview workflow (.github/workflows/previews.yml) runs this script from main
// on main and on each open pull request's tree; it only copies files and never
// runs code from the tree it reads.
//
//   node scripts/build-preview.mjs --src TREE --out DIR --scope pr-12 \
//     --label "PR #12 · abc1234" [--href URL] [--ref BRANCH] [--sha SHA]
//
// Copies index.html and src/ (regular files only: a symlink fails the build, so
// a tree can't pull a file from outside itself), copies gateway/replay/*.sse to
// replay/ (recordings only: no gateway code, settings or dotfiles), writes
// preview.json and adds the preview's two meta tags to index.html
// (src/preview.js reads them). Fails if anything in the output looks like an
// Anthropic API key.

import { lstat, mkdir, readdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const KEY_PATTERN = /sk-ant-[A-Za-z0-9_-]{8,}/;
const SCOPE_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

export class BuildError extends Error {}

const escAttr = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Copy a directory of regular files, refusing links and anything else unusual. */
async function copyTree(from, to, written, root) {
  await mkdir(to, { recursive: true });
  for (const name of (await readdir(from)).sort()) {
    if (name.startsWith('.')) continue;
    const src = join(from, name);
    const st = await lstat(src);
    if (st.isSymbolicLink()) throw new BuildError(`${relative(root, src)} is a symbolic link; previews copy regular files only.`);
    if (st.isDirectory()) await copyTree(src, join(to, name), written, root);
    else if (st.isFile()) { await copyFile(src, join(to, name)); written.push(join(to, name)); }
    else throw new BuildError(`${relative(root, src)} is not a regular file.`);
  }
}

async function regularFile(path, root) {
  let st;
  try { st = await lstat(path); } catch { return false; }
  if (st.isSymbolicLink()) throw new BuildError(`${relative(root, path)} is a symbolic link; previews copy regular files only.`);
  return st.isFile();
}

async function* walk(dir) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p); else yield p;
  }
}

/**
 * Build the preview. Returns { files, turns, manifest }. Throws BuildError with
 * a plain reason when the tree can't be previewed.
 */
export async function buildPreview({ src, out, scope, label = '', href = '', ref = '', sha = '', builtAt = new Date().toISOString() }) {
  if (!SCOPE_PATTERN.test(scope ?? '')) throw new BuildError(`Bad scope ${JSON.stringify(scope)}: use lower-case letters, digits and hyphens.`);
  if (href && !/^https:\/\//.test(href)) throw new BuildError('href must be an https URL.');
  if (!(await regularFile(join(src, 'index.html'), src))) throw new BuildError('The tree has no index.html.');
  let srcDir;
  try { srcDir = await lstat(join(src, 'src')); } catch { throw new BuildError('The tree has no src/ folder.'); }
  if (!srcDir.isDirectory() || srcDir.isSymbolicLink()) throw new BuildError('src/ must be a folder.');

  const files = [];
  await mkdir(out, { recursive: true });
  await copyTree(join(src, 'src'), join(out, 'src'), files, src);

  // The recorded run: data only.
  const turns = [];
  const replayDir = join(src, 'gateway', 'replay');
  let names = [];
  try { names = (await readdir(replayDir)).filter((f) => /^[\w-]+\.sse$/.test(f)).sort(); } catch { /* no recording: commands only */ }
  if (names.length) await mkdir(join(out, 'replay'), { recursive: true });
  for (const f of names) {
    if (!(await regularFile(join(replayDir, f), src))) continue;
    await copyFile(join(replayDir, f), join(out, 'replay', f));
    files.push(join(out, 'replay', f));
    turns.push(`replay/${f}`);
  }

  let model = null;
  try {
    if (await regularFile(join(src, 'gateway', 'config.json'), src)) {
      const m = JSON.parse(await readFile(join(src, 'gateway', 'config.json'), 'utf8')).model;
      if (typeof m === 'string' && /^[\w.:-]{1,80}$/.test(m)) model = m;
    }
  } catch { /* the label falls back to "recorded" */ }

  const manifest = { label, href, ref, sha, scope, model, builtAt, turns };
  await writeFile(join(out, 'preview.json'), JSON.stringify(manifest, null, 2) + '\n');
  files.push(join(out, 'preview.json'));

  let html = await readFile(join(src, 'index.html'), 'utf8');
  const metas = `<meta name="stemma-preview" content="preview.json">\n<meta name="stemma-storage-scope" content="${escAttr(scope)}">\n`;
  if (html.includes('name="stemma-preview"')) throw new BuildError('index.html already has a stemma-preview meta tag.');
  const at = html.search(/<meta charset[^>]*>\s*/i);
  if (at < 0) throw new BuildError('index.html has no <meta charset> to put the preview tags after.');
  const end = at + html.slice(at).match(/<meta charset[^>]*>\s*/i)[0].length;
  html = html.slice(0, end) + metas + html.slice(end);
  await writeFile(join(out, 'index.html'), html);
  files.push(join(out, 'index.html'));

  for await (const p of walk(out)) {
    const text = await readFile(p, 'latin1');
    if (KEY_PATTERN.test(text)) throw new BuildError(`${relative(out, p)} contains something that looks like an API key.`);
  }
  return { files, turns, manifest };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: Object.fromEntries(['src', 'out', 'scope', 'label', 'href', 'ref', 'sha'].map((k) => [k, { type: 'string' }])) });
  if (!values.src || !values.out || !values.scope) {
    console.error('usage: node scripts/build-preview.mjs --src TREE --out DIR --scope NAME [--label TEXT] [--href URL] [--ref BRANCH] [--sha SHA]');
    process.exit(2);
  }
  try {
    const { files, turns } = await buildPreview(values);
    console.log(`preview ${values.scope}: ${files.length} files, ${turns.length} recorded turns -> ${values.out}`);
  } catch (err) {
    console.error(`preview ${values.scope} not built: ${err.message}`);
    process.exit(1);
  }
}
