// explain: an op, a treatment or a selector shown on a copy of a glyph, before and after, with the
// diff --plan prints (docs/design/cli-ideas.md, section 7). Nothing it does reaches the font: it runs
// in a scratch session on the same font, which is never changed in place (rule P4), and is dropped.
//
//   explain insertNode segment=s7 at.arc=0.5 --on n
//   explain inkTrap --depth 0.5stem --on n --master Bold
//   explain --selector 'corner[concave][sharp]' --on n
//
// The result has the plan's text and diff, and the glyph before and after as SVG; for a selector, the
// selector read in English, its matches, and the glyph with the matches marked.

import { registry } from '../kernel/index.js';
import { vocab } from '../vocab/index.js';
import { treatments } from '../treatments/index.js';
import { parseAddress } from '../core/model.js';
import { createSession } from './session.js';

/**
 * The value of --name in words (a quoted value as one word), and the words without it.
 * @param {string} rest @param {string} name
 * @returns {{ value: string | null, rest: string }}
 */
function takeValue(rest, name) {
  const re = new RegExp(`(^|\\s)--${name}\\s+("[^"]*"|'[^']*'|\\S+)`);
  const m = rest.match(re);
  if (!m) return { value: null, rest };
  return { value: m[2].replace(/^(["'])([^]*)\1$/, '$2'), rest: (rest.slice(0, m.index) + rest.slice(/** @type {number} */ (m.index) + m[0].length)).trim() };
}

/** Circles on the matched points of an SVG from layerToSVG (y up in font units, drawn flipped). */
function markPoints(/** @type {string} */ svg, /** @type {{ x: number, y: number }[]} */ points) {
  const marks = points.map((q) => `<circle cx="${q.x}" cy="${-q.y}" r="12" fill="none" stroke="#e5484d" stroke-width="6"/>`).join('');
  return svg.replace(/<\/svg>$/, `${marks}</svg>`);
}

/**
 * Run explain's words against a scratch session on the session's font.
 * @param {any} session
 * @param {string} rest the words after explain
 * @param {(scratch: any, line: string) => Promise<any>} run runCommand on the scratch session, not recorded
 * @returns {Promise<Record<string, any>>}
 */
export async function explainLine(session, rest, run) {
  const on = takeValue(rest, 'on');
  const master = takeValue(on.rest, 'master');
  const selector = takeValue(master.rest, 'selector');
  const words = selector.rest.trim();
  const glyph = on.value ?? session.state.glyph;
  if (!session.font.glyphs[glyph]) throw new Error(`explain: no glyph ${glyph} in this font. Name one with --on, as in explain insertNode segment=s7 --on n.`);
  const scratch = createSession({ font: session.font, glyph });
  if (master.value) await run(scratch, `master ${master.value}`);
  else if (session.state.master) scratch.canvas.setMaster(session.state.master);
  const masterName = (await run(scratch, 'master')).master;
  const before = scratch.tools.render();
  if (selector.value) {
    const sel = selector.value.includes('/') ? selector.value : `${glyph} / ${masterName} >> ${selector.value}`;
    const found = await run(scratch, `find '${sel}'`);
    const set = scratch.state.sets.get(found.handle);
    const layer = scratch.font.glyphs[glyph].layers[scratch.state.master];
    const points = set.ids.map(parseAddress).filter((a) => a.glyph === glyph).map((a) => layer?.paths.flatMap((/** @type {any} */ p) => p.points).find((/** @type {any} */ q) => q.id === a.id)).filter(Boolean);
    return { explain: 'selector', selector: sel, reading: found.reading, count: found.count, matches: set.ids, on: glyph, master: masterName, svg: markPoints(before, points) };
  }
  if (!words) throw new Error('explain: name an op or a treatment, as in explain insertNode segment=s7 at.arc=0.5 --on n, or a selector with --selector \'corner[sharp]\'.');
  const first = words.split(/\s+/)[0];
  const treatment = treatments[vocab.resolve(first) ?? first] ? 'apply' : null;
  const cmd = treatment ?? (registry.has(first) ? 'edit' : null);
  if (!cmd) throw new Error(`explain: ${first} is neither an op nor a treatment. help lists the ops; man <name> describes one.`);
  const plan = await run(scratch, `${cmd} ${words} --plan --json`);
  if (!plan?.planned) return { explain: first, on: glyph, master: masterName, note: plan?.note ?? 'nothing would change', ...(plan?.skipped ? { skipped: plan.skipped } : {}), before };
  // The same edit as a proposal in the scratch session, to draw the glyph as it would be.
  const shown = await run(scratch, `${cmd} ${words} --propose`);
  const after = shown?.proposal ? scratch.tools.render(shown.proposal) : before;
  // The plan's first line tells how to run it for real; explain never does, so it leaves that line out.
  const text = String(plan.text).split('\n').slice(1).join('\n');
  return { explain: first, on: glyph, master: masterName, text, diff: plan.diff, ...(plan.wouldPropose ? { wouldPropose: plan.wouldPropose } : { wouldApply: true }), before, after };
}
