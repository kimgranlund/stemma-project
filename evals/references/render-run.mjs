// Opt-in live comparison, or replay of an independent designer's proposals, outside CI.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomInt } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { httpTransport } from '../../src/agent/chat.js';
import { encodeRGBPNG } from '../../src/reference/index.js';
import { modelView } from '../modelView.mjs';
import { openInventory } from './character-sets.mjs';
import { study, cells, attempt, brief, pick, arms, simulate } from './render-study.mjs';
import { reference, side, summarize } from './render-score.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const pin = '2e254c65169811ce73b8dd5eab401dfc5f4c28666ed1a01ce314f9f3302831ca';

export async function checkedCells() {
  const bytes = readFileSync(new URL('./render-study.json', import.meta.url));
  if (createHash('sha256').update(bytes).digest('hex') !== pin) throw Error('Study changed');
  const index = await openInventory();
  for (const t of study.tasks) {
    const font = index.get(t.source);
    const g = font.glyph(t.gid);
    if (font.byChar.get(t.character.codePointAt(0)) !== t.gid || g.empty ||
        g.fileDigest !== t.fileDigest || g.family !== t.family) throw Error('Unverified cell ' + t.id);
  }
  return cells();
}

function shuffle() {
  const deck = arms.slice();
  for (let i = deck.length - 1; i; i--) {
    const j = randomInt(i + 1);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

async function plate(masks) {
  const width = side * masks.length;
  const rgb = new Uint8Array(width * side * 3).fill(255);
  for (const [column, mask] of masks.entries()) {
    mask?.forEach((ink, i) => {
      const k = 3 * (Math.floor(i / side) * width + column * side + i % side);
      if (ink) rgb.fill(0, k, k + 3);
    });
  }
  return encodeRGBPNG(width, side, rgb);
}

export function proposals(rows) {
  if (!Array.isArray(rows) || rows.length !== study.tasks.length * arms.length) throw Error('Expected 36 proposals');
  const map = new Map();
  for (const { id } of study.tasks) for (const arm of arms) {
    const found = rows.filter(r => r.id === id && r.arm === arm);
    if (found.length !== 1 || !('input' in found[0])) throw Error('Expected one proposal for ' + id + '/' + arm);
    map.set(id + '/' + arm, found[0].input);
  }
  return (id, arm) => simulate(map.get(id + '/' + arm));
}

async function run(mode, dir, file) {
  const live = mode === '--live';
  if (!dir || !(live ? !file : mode === '--proxy' && file)) throw Error('Expected --live OUT or --proxy OUT PROPOSALS.json');
  const pics = await checkedCells();
  const proxy = live ? null : proposals(JSON.parse(readFileSync(file)));
  const model = live ? pick.model : 'proxy';
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const meta = { model, effort: live ? pick.effort : null, pin, view: await modelView(root, live ? pick.model : undefined),
    revision: git('rev-parse', 'HEAD'), dirty: !!git('status', '--porcelain'), maxRounds: 2, maxSteps: 24 };
  const rows = [];
  const save = (name, value) => writeFileSync(join(dir, name + '.json'), JSON.stringify(value, null, 1) + '\n');
  let app;
  try {
    if (live) {
      const { createAppServer } = await import('../../scripts/serve.mjs');
      app = createAppServer({ port: 0 });
      if (app.gateway.mode !== 'live') throw Error('Sonnet requires a live gateway with an API key');
      await app.listen();
    }
    mkdirSync(dir);
    const blind = join(dir, 'blind');
    mkdirSync(blind);
    save('run', meta);
    for (const [i, t] of study.tasks.entries()) {
      const masks = [await reference(pics[i])];
      for (const arm of shuffle()) {
        const transport = live ? httpTransport('http://127.0.0.1:' + app.port + '/api/messages', globalThis.fetch, () => pick) : proxy(t.id, arm);
        const { mask, ...record } = await attempt(t, arm, pics[i], transport, model);
        masks.push(mask);
        rows.push({ ...record, prompt: brief(t, arm) });
        save('attempts', rows);
      }
      writeFileSync(join(blind, t.id + '.png'), await plate(masks));
    }
    const result = summarize(rows, study.tasks);
    save('summary', result);
    console.log(JSON.stringify(result, null, 2));
    if (result.failures) process.exitCode = 1;
  } finally {
    if (app?.server.listening) app.server.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await run(...process.argv.slice(2));
