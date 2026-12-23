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
import { parseAddress, layerInView, masterOfTarget, glyphNamed } from '../core/model.js';
import { quoteWord, wordsOf, isFlag } from '../core/words.js';
import { createSession } from './session.js';
import { takeFlags } from './commandSpecs.js';
import { splitWhy } from './pipeline.js';

/**
 * The value of --name among the words before the why, outside quoted runs (a quoted value is one
 * word), and the words without it. A value that is itself a flag is refused.
 * @param {string} rest @param {string} name
 * @returns {{ value: string | null, rest: string }}
 */
function takeValue(rest, name) {
  const { body, why, has } = splitWhy(rest);
  const toks = wordsOf(body);
  const k = toks.findIndex((w) => isFlag(w) && w.text === `--${name}`);
  if (k < 0) {
    if (toks.some((w) => isFlag(w) && w.text.startsWith(`--${name}=`))) throw new Error(`explain: write --${name}=… as --${name} …, with a space.`);
    return { value: null, rest };
  }
  const v = toks[k + 1];
  if (!v || isFlag(v)) throw new Error(`explain: --${name} needs a value, as in explain insertNode segment=s7 --on n.`);
  const kept = body.slice(0, toks[k].from) + body.slice(v.to);
  return { value: v.text, rest: kept.replace(/\s+/g, ' ').trim() + (has ? ` -- ${why}` : '') };
}

/**
 * Circles on the matches of one master's drawing (an SVG from layerToSVG: font units, drawn y-flipped).
 * A node or handle is marked where it is; a segment at the node that ends it; a path or an ink junction is not drawn.
 * @param {string} svg @param {any} layer @param {string[]} ids local ids matched in this layer
 */
function markPoints(svg, layer, ids) {
  const points = new Map((layer?.paths ?? []).flatMap((/** @type {any} */ p) => p.points.map((/** @type {any} */ q) => [q.id, q])));
  const at = ids.map((id) => points.get(id) ?? points.get(id.replace(/^s(\d+)$/, 'n$1'))).filter(Boolean);
  const marks = at.map((q) => `<circle cx="${q.x}" cy="${-q.y}" r="12" fill="none" stroke="#e5484d" stroke-width="6"/>`).join(''); // raw colour: a red ring in a picture for the model, not the chrome
  return svg.replace(/<\/svg>$/, `${marks}</svg>`);
}

/**
 * Run explain's words against a scratch session on the session's font.
 * @param {any} session
 * @param {string} rest the words after explain
 * @param {(scratch: any, line: string) => Promise<any>} run runCommand on the scratch session, not recorded
 * @param {(rest: string) => any[]} treatmentOf apply's own parser (cli.js parseApply): its first value is the treatment as typed
 * @returns {Promise<Record<string, any>>}
 */
export async function explainLine(session, rest, run, treatmentOf) {
  const on = takeValue(rest, 'on');
  const master = takeValue(on.rest, 'master');
  const selector = takeValue(master.rest, 'selector');
  const { body: words, why, has } = splitWhy(selector.rest.trim());
  if (/(^|\s)--(plan|propose|json)(\s|$)/.test(words)) throw new Error('explain: it always plans on a copy and keeps nothing; leave out --plan, --propose and --json.');
  if (/(^|\s)--glyph(\s|=|$)/.test(words)) throw new Error('explain: name the glyph with --on, as in explain inkTrap --on o; explain draws that glyph.');
  if (selector.value && (words || has)) throw new Error('explain: --selector shows matches only; explain an op or a treatment on its own line, without --selector.');
  const glyph = on.value ?? session.state.glyph;
  if (!glyphNamed(session.font, glyph)) throw new Error(`explain: no glyph ${glyph} in this font. Name one with --on, as in explain insertNode segment=s7 --on n.`);
  // The same font (never changed in place), the session's sets and word queue, and its selection when it is in this glyph.
  const scratch = createSession({ font: session.font, glyph, unknownWords: session.words, toolNeeds: session.toolNeeds ?? {} });
  for (const [k, v] of session.state.sets?.entries?.() ?? []) scratch.state.sets.set(k, v);
  if (master.value) await run(scratch, `master ${quoteWord(master.value)}`);
  // An intermediate layer in view is kept only for a glyph that has it; otherwise its master.
  else if (session.state.master) scratch.canvas.setMaster(layerInView(session.font.glyphs[glyph], session.state.master) ? session.state.master : masterOfTarget(session.state.master));
  if (glyph === session.state.glyph && scratch.state.master === session.state.master && session.state.selection?.size) scratch.canvas.setSelection([...session.state.selection]);
  const masterName = (await run(scratch, 'master')).master;
  const before = scratch.tools.render();
  if (selector.value) {
    // A selector with its own scope (n >> …, n / Bold >> …, glyphs(…).…) runs as written; an element part alone runs on this glyph and master.
    const scoped = selector.value.includes('>>') || /^glyphs\(/i.test(selector.value.trim());
    const sel = scoped ? selector.value : `${glyph} / ${masterName} >> ${selector.value}`;
    const found = await run(scratch, `find '${sel.replace(/'/g, '"')}'`);
    const set = scratch.state.sets.get(found.handle);
    const here = set.ids.map(parseAddress).filter((a) => a.glyph === glyph && a.master === masterName).map((a) => a.id ?? a.path);
    return { explain: 'selector', selector: sel, reading: found.reading, count: found.count, matches: set.ids, on: glyph, master: masterName, svg: markPoints(before, layerInView(scratch.font.glyphs[glyph], scratch.state.master), here) };
  }
  if (!words) throw new Error('explain: name an op or a treatment, as in explain insertNode segment=s7 at.arc=0.5 --on n, or a selector with --selector \'corner[sharp]\'.');
  // A JSON step body goes to edit as written; a treatment is found as apply finds it (several words, as in ink traps); else an op.
  const json = /^[[{]/.test(words);
  const named = json ? null : String(treatmentOf(words)[0]);
  const first = json ? 'steps' : words.split(/\s+/)[0];
  const isTreatment = named !== null && Boolean(treatments[vocab.resolve(named) ?? named]);
  const cmd = json ? 'edit' : isTreatment ? 'apply' : registry.has(first) ? 'edit' : null;
  if (!cmd) throw new Error(`explain: ${first} is neither an op nor a treatment. help lists the ops; man <name> describes one.`);
  if (cmd === 'edit' && takeFlags(words, ['this-master', 'every-master']).found.size > 1) throw new Error('explain: give --this-master or --every-master, not both');
  const label = isTreatment ? /** @type {string} */ (named) : first;
  const line = (/** @type {string} */ flags) => `${cmd} ${words} ${flags}${has ? ` -- ${why}` : ''}`;
  const plan = await run(scratch, line('--plan --json'));
  if (!plan?.planned) return { explain: label, on: glyph, master: masterName, note: plan?.note ?? 'nothing would change', ...(plan?.skipped ? { skipped: plan.skipped } : {}), before };
  // The same edit kept in the scratch session only, so the glyph named with --on is drawn as it would be.
  const shown = await run(scratch, line('--propose'));
  if (shown?.proposal) await run(scratch, `accept ${shown.proposal}`);
  const after = scratch.tools.render();
  const others = (plan.diff?.glyphs ?? []).map((/** @type {any} */ g) => g.glyph).filter((/** @type {string} */ g) => g !== glyph);
  // The plan's first line tells how to run it for real; explain never does, so it leaves that line out.
  const text = String(plan.text).split('\n').slice(1).join('\n');
  return { explain: label, on: glyph, master: masterName, text, diff: plan.diff, ...(plan.wouldPropose ? { wouldPropose: plan.wouldPropose } : { wouldApply: true }), before, after, ...(others.length ? { alsoChanges: others } : {}) };
}
