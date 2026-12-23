// Pipes, sequences and set algebra on the command line (docs/design/cli-ideas.md, section 2).
//
//   find 'n / all >> corner[concave][sharp]' | apply inkTrap --depth 0.5stem | check -- Traps on n
//   find a-z / all >> corner[sharp] --as $sharp ; find a-z / all >> corner[convex] --as $outer ; inspect $sharp & $outer
//
// `;` runs each part as its own line. `|` passes the previous stage's result set to the next as `$_`,
// a handle of stable ids, never text; a stage that does not name `$_` takes it where its command takes
// a set (commandSpecs takesSet). `$a & $b`, `$a + $b` and `$a - $b` (spaces around the operator, so
// a-z and hyphenated words still parse) make a set for the one line.
//
// A pipeline is one transaction, staged as a proposal is: an edit stage followed by a check stage is
// built as a proposal, checked, and committed as one undo step only when the check is clean and the
// edit would have applied directly without the pipe (the review threshold holds for the whole line).
// One edit stage per line, and a stage that fails after it takes it back (undo, or reject its proposal),
// and nothing anyone else did meanwhile: an edit with a later step on top of it stays, and the error says so.
// `$_` and the sets algebra makes live for the line only, so two lines at once never read each other's; a
// find stage keeps its own $c handle, so its highlight stays. `|` and `;` separate stages only with a space on each side.
//
// Splitting happens only outside quotes and brackets and before the first lone -- (the why), so whys,
// proof text and JSON keep their pipes and semicolons.

import { commandSpec, COMMAND_SPECS } from './commandSpecs.js';
import { ALGEBRA } from '../tools/modelTools.js';
import { LINE_END } from '../core/words.js';
import { callerLabel } from '../core/policy.js';
import { asksDesigner } from './commitTools.js';

/**
 * Walk a line outside quotes and brackets, calling visit(i, depth) at each other character until it
 * returns true; the index it stopped at, or the line's length. A quote opens only at the start of a
 * word (Kim's is a word); a quote with no partner is an ordinary character. quoted(open, close) is
 * told of each quoted run it steps over.
 * @param {string} text @param {(i: number, depth: number) => boolean | void} visit
 */
function walk(text, visit, quoted = (/** @type {number} */ open, /** @type {number} */ close) => {}) {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if ((c === '"' || c === "'") && (i === 0 || /[\s=(,[{]/.test(text[i - 1]))) {
      const end = text.indexOf(c, i + 1);
      if (end > 0) { quoted(i, end); i = end; continue; }
    }
    if (c === '[' || c === '{' || c === '(') depth++;
    else if ((c === ']' || c === '}' || c === ')') && depth > 0) depth--;
    else if (visit(i, depth)) return i;
  }
  return text.length;
}

/** Whether a lone -- (the why) starts at i. @param {string} text @param {number} i */
const whyAt = (text, i) => text.startsWith('--', i) && /\s/.test(text[i - 1] ?? ' ') && /^--(\s|$)/.test(text.slice(i));

/**
 * The words before the first lone `--` outside quotes and brackets, and the why after it ('' when there is none).
 * @param {string} text
 * @returns {{ body: string, why: string, has: boolean }}
 */
export function splitWhy(text) {
  const at = walk(text, (i, depth) => depth === 0 && whyAt(text, i));
  if (at >= text.length) return { body: text, why: '', has: false };
  return { body: text.slice(0, at).replace(/\s+$/, ''), why: text.slice(at + 2).trim(), has: true };
}

/**
 * Split a line on one character with a space on each side, outside quotes and brackets and only before
 * the first lone `--`: the why, and everything after it, stays with the last part.
 * @param {string} text @param {string} ch
 * @returns {string[]}
 */
export function splitTop(text, ch) {
  const parts = [];
  let start = 0;
  walk(text, (i, depth) => {
    if (depth !== 0) return false;
    if (whyAt(text, i)) return true;
    if (text[i] === ch && /\s/.test(text[i - 1] ?? '') && /\s/.test(text[i + 1] ?? '')) { parts.push(text.slice(start, i).trim()); start = i + 1; }
    return false;
  });
  parts.push(text.slice(start).trim());
  return parts;
}

/**
 * Replace each set expression in a command's words ($a & $b, $a + $b, $a - $b, read left to right) with a
 * set made for the line. Quoted words and the why are left alone.
 * @param {any} sets the session's result sets (resultSets.js)
 * @param {string} rest the words after the command
 * @param {() => string} nextName a fresh line-scoped handle
 * @returns {{ rest: string, made: string[] }}
 */
export function expandSetAlgebra(sets, rest, nextName) {
  const { body } = splitWhy(rest);
  const made = [];
  // Only outside quoted runs, found as walk finds them: a quoted word is a value as typed.
  const pieces = [];
  let from = 0;
  walk(body, () => false, (open, close) => { pieces.push(body.slice(from, open), body.slice(open, close + 1)); from = close + 1; });
  pieces.push(body.slice(from));
  for (let k = 0; k < pieces.length; k += 2) {
    pieces[k] = pieces[k].replace(new RegExp(ALGEBRA, 'g'), (expr) => {
      const words = expr.trim().split(/\s+/);
      const get = (/** @type {string} */ h) => {
        const set = sets.get(h);
        if (!set) throw new Error(`${h}: no such set. Sets: ${[...sets.keys()].filter((x) => !String(x).startsWith('$_')).join(', ') || 'none yet'}. Make one with find … --as ${h}.`);
        return set.ids;
      };
      let ids = [...new Set(get(words[0]))];
      for (let j = 1; j < words.length; j += 2) {
        const other = new Set(get(words[j + 1]));
        ids = words[j] === '&' ? ids.filter((a) => other.has(a)) : words[j] === '-' ? ids.filter((a) => !other.has(a)) : [...new Set([...ids, ...other])];
      }
      const name = nextName();
      const glyphs = new Set(ids.map((a) => a.split('/')[0]));
      sets.set(name, { ids, count: ids.length, glyphCount: glyphs.size, selector: words.join(' ') });
      made.push(name);
      return name;
    });
  }
  if (!made.length) return { rest, made };
  return { rest: pieces.join('') + rest.slice(body.length), made };
}

/** Put flags before the why of a stage's words. @param {string} rest @param {string} flags */
function withFlags(rest, flags) {
  const { body, why, has } = splitWhy(rest);
  return `${body.trim()} ${flags}`.trim() + (has ? ` -- ${why}` : '');
}

/**
 * The parts of a line split on ch, when there is more than one and each starts with a command word;
 * otherwise null, so a proof text or a value with an unquoted | or ; is read as it always was.
 * @param {string} text @param {string} ch
 * @returns {string[] | null}
 */
export function commandParts(text, ch) {
  const head = (text.split(/\s/)[0] ?? '').toLowerCase();
  if (Object.hasOwn(COMMAND_SPECS, head) && commandSpec(head).freeText) return null;
  const parts = splitTop(text, ch).filter((x, i, all) => x || i < all.length - 1);
  if (parts.length < 2) return null;
  return parts.every((x) => Object.hasOwn(COMMAND_SPECS, (x.split(/\s/)[0] ?? '').toLowerCase())) ? parts : null;
}

/**
 * Whether a line runs as one command and nothing else, for a line that spells one tool call: not two lines, a
 * comment, a sequence, a pipeline or words with set algebra in them.
 * @param {string} line
 */
export function runsAsOne(line) {
  if (LINE_END.test(line) || line.trimStart().startsWith('#') || commandParts(line, ';') || commandParts(line, '|')) return false;
  const { body } = splitWhy(line);
  let bare = '', from = 0;
  walk(body, () => false, (open, close) => { bare += `${body.slice(from, open)} '' `; from = close + 1; });
  return !ALGEBRA.test(bare + body.slice(from));
}

/** Whether words name a set handle ($_ or any other), outside quotes and the why. @param {string} rest */
const namesSet = (rest) => splitWhy(rest).body.split(/"[^"]*"|'[^']*'/).some((x) => /(^|[\s=,])\$[A-Za-z_]\w*/.test(x));

/**
 * Why an edit with later steps on top stays, and what its caller can do about it. The agent's undo takes the designer's
 * step back too (docs/design/undo-authors.md), so it is told to ask first.
 * @param {{ label: string, by: import('../core/policy.js').CallerKind }[]} later @param {import('../core/policy.js').CallerKind} by the line's caller
 */
function laterSteps(later, by) {
  const other = later.findLast((e) => e.by !== by);
  if (!other) return `"${later[later.length - 1].label}" was made after it. Undo that step first to take it back.`;
  if (!asksDesigner(by)) return `${callerLabel(other.by)} made "${other.label}" after it. Undo that step first to take it back.`;
  return `${callerLabel(other.by)} made "${other.label}" after it. Taking the edit back takes that step back too, so ask the designer first, or leave both.`;
}

/** What became of an edit whose proposal was decided while its line ran. @param {any} session @param {string} id */
function decidedMeanwhile(session, id) {
  const last = session.state.log.findLast((/** @type {any} */ e) => e.tool === 'commit' && e.proposal === id);
  if (!last) return `Its edit, ${id}, is not waiting any more.`;
  return last.rejected ? `Its edit, ${id}, was closed while the line ran, so it is not in the font.` : `Its edit, ${id}, was accepted while the line ran, so this line did not take it back.`;
}

/**
 * Run a pipeline: stages split on |, each run through run (runCommand with the line not recorded).
 * Every stage is checked before any runs; a stage that fails after the edit takes the edit back (undo,
 * or reject its proposal), so a failed line leaves the font as it was and is recorded as failed.
 * @param {any} session
 * @param {string[]} stages
 * @param {(line: string) => Promise<any>} run runs a stage as the line's caller, reading its set before it first waits
 * @param {{ by?: import('../core/policy.js').CallerKind, changedName?: string }} [opts] by: the line's caller, whose step a failed line takes back; changedName: a set name no other line has
 * @returns {Promise<Record<string, any>>}
 */
export async function runPipeline(session, stages, run, { by = 'person', changedName = '$_changed' } = {}) {
  const { sets } = session.state;
  // The line's why is written once, at its end; it labels the edit, wherever the edit stands.
  const last = splitWhy(stages[stages.length - 1]);
  const why = last.why;
  const parsed = stages.map((st, i) => {
    const text = i === stages.length - 1 ? last.body.trim() : st;
    if (!text) throw new Error(`Stage ${i + 1} of the pipeline is empty. Write a command on each side of |, as in find n / all >> corner | inspect.`);
    const sp = text.indexOf(' ');
    const cmd = (sp < 0 ? text : text.slice(0, sp)).toLowerCase();
    const spec = commandSpec(cmd);
    if (spec.effect === 'browser') throw new Error(`${cmd}: a browser step cannot be a stage of a pipeline; run it on its own line.`);
    if (spec.effect === 'file') throw new Error(`${cmd}: a step on the project store cannot be a stage of a pipeline; run it on its own line.`);
    // Only an edit the pipeline can plan, propose and take back is a stage: accept, undo, tune, spacing … run alone.
    if (spec.effect === 'edit' && !spec.flags?.plan) throw new Error(`${cmd}: only edit, apply, draw and recipes can be the edit of a pipeline, so a failed line can take it back; run ${cmd} on its own line.`);
    return { cmd, spec, rest: sp < 0 ? '' : text.slice(sp + 1).trim() };
  });
  const editAt = parsed.findIndex((p) => p.spec.effect === 'edit');
  const edits = parsed.filter((p) => p.spec.effect === 'edit');
  if (edits.length > 1) throw new Error(`One edit per pipeline: this one has ${edits.map((p) => p.cmd).join(' and ')}. Run each edit on its own line, or join the lines with ;.`);
  const checkAt = parsed.findIndex((p, i) => p.cmd === 'check' && editAt >= 0 && i > editAt);
  // Checked before anything runs, so a refused stage never leaves an earlier one done.
  // Whether a set flows into each stage: only a find makes one; an edit passes on what it read.
  let flowing = false;
  parsed.forEach((p, i) => {
    const hasSet = flowing;
    if (p.cmd === 'find') flowing = true;
    if (i === 0) return;
    if (i === checkAt) {
      if (i !== parsed.length - 1) throw new Error(`check: in a pipeline the check is the last stage, so nothing after it could fail once the edit is committed.`);
      if (edits[0].cmd === 'propose') throw new Error(`propose: a pipeline with a check proposes the edit itself; write edit instead of propose.`);
      if (p.rest) throw new Error(`check: in a pipeline it checks the edit before it; give it no words (… | check -- why).`);
      if (!edits[0].spec.flags?.plan) throw new Error(`${edits[0].cmd}: a check stage commits only an edit it can plan first (edit, apply, draw, recipes). Run ${edits[0].cmd} on its own line, then check.`);
      if (/(^|\s)--(plan|propose)(\s|$)/.test(splitWhy(edits[0].rest).body)) throw new Error(`${edits[0].cmd}: a pipeline with a check plans and proposes the edit itself; leave out --plan and --propose.`);
      return;
    }
    const named = namesSet(p.rest);
    const readsPiped = !named || /(^|[\s=,])\$_(?![\w])/.test(splitWhy(p.rest).body);
    if (readsPiped && !hasSet) throw new Error(`${p.cmd}: the stage before it passes no set. Start the pipeline with find, as in find n / all >> corner | ${p.cmd}.`);
    if (named || p.spec.takesSet) return;
    throw new Error(`${p.cmd}: takes no set, so it cannot read $_. Pipe into ${Object.entries(COMMAND_SPECS).filter(([, x]) => x.takesSet).map(([k]) => k).join(', ')}, or name $_ in its words.`);
  });
  // The surface is asked about every stage's tools after the line's shape is checked and before any stage runs, so a pipeline it cannot
  // serve is refused whole rather than failing after its edit (src/surfaces/).
  const refused = session.toolRefusal?.([...new Set(parsed.flatMap((p) => p.spec.tools ?? []))]);
  if (refused) throw refused;
  const out = /** @type {Record<string, any>} */ ({ stages: [] });
  let prev = /** @type {string | null} */ (null); // the handle the next stage reads as $_
  let proposal = /** @type {string | null} */ (null);
  let landed = /** @type {any} */ (null); // the undo step the edit landed
  let plan = /** @type {any} */ (null);
  // $_ is there only while a stage starts, which is when it reads it: another pipeline has a $_ of its own.
  const start = (/** @type {string} */ line) => {
    if (prev) sets.set('$_', sets.get(prev));
    try { return run(line); } finally { sets.delete('$_'); }
  };
  try {
    for (let i = 0; i < parsed.length; i++) {
      const { cmd, spec } = parsed[i];
      let rest = parsed[i].rest;
      if (i > 0 && i !== checkAt && !namesSet(rest)) {
        if (!prev) throw new Error(`${cmd}: the stage before it passes no set. Start the pipeline with find, as in find n / all >> corner | ${cmd}.`);
        rest = spec.takesSet === 'first' ? `$_ ${rest}`.trim() : withFlags(rest, '$_');
      }
      if (i === checkAt) {
        // check is the last stage, so stopping here skips nothing.
        if (!proposal) { out.note = 'the edit changed nothing, so there was nothing to check'; break; }
        rest = proposal;
      }
      if (spec.effect === 'edit') {
        if (why) rest = `${rest} -- ${why}`;
        if (checkAt > 0) {
          // The plan first: whether the edit would apply directly without the pipe, and every target it skips.
          plan = await start(`${cmd} ${withFlags(rest, '--plan --json')}`);
          rest = withFlags(rest, '--propose');
        }
      }
      const had = spec.effect === 'edit' ? new Set(session.state.undoStack) : null;
      const result = await start(`${cmd} ${rest}`);
      out.stages.push({ command: `${cmd} ${rest}`.trim(), result });
      if (result && typeof result === 'object' && typeof result.handle === 'string') prev = result.handle;
      if (spec.effect === 'edit') {
        proposal = result?.proposal ?? null;
        landed = result?.applied && result.undoLabel ? session.state.undoStack.findLast((/** @type {any} */ e) => !had?.has(e) && e.by === by && e.label === result.undoLabel) : null;
        // After an edit, $_ is the targets it changed: the set it read, less the targets it skipped.
        const read = prev ? sets.get(prev) : null;
        const skippedList = plan?.diff?.skipped ?? result?.skipped;
        if (read && skippedList) {
          // A skipped target names its master at the start of its reason ("Light: n2 is an outside corner"); one with none is skipped in every master.
          const key = (/** @type {string} */ g, /** @type {string} */ m, /** @type {string} */ t) => `${g}|${m}|${t}`;
          const skipped = new Set(skippedList.map((/** @type {any} */ x) => key(x.glyph, String(x.reason ?? '').match(/^([^:]+):/)?.[1] ?? '*', x.target)));
          const ids = read.ids.filter((/** @type {string} */ a) => { const w = a.split('/'); return !skipped.has(key(w[0], w[1], w[w.length - 1])) && !skipped.has(key(w[0], '*', w[w.length - 1])); });
          sets.set(changedName, { ids, count: ids.length, glyphCount: new Set(ids.map((x) => x.split('/')[0])).size, selector: `${read.selector ?? prev}, changed by ${cmd}` });
          prev = changedName;
        }
      }
      if (i === checkAt) {
        const warnings = Array.isArray(result) ? result : result?.warnings ?? [];
        if (!warnings.length && plan?.wouldApply) {
          const accepted = await run(`accept ${proposal}`);
          Object.assign(out, { committed: true, proposal, undoLabel: accepted?.undoLabel ?? null });
        } else {
          Object.assign(out, { committed: false, proposal, open: true, reason: warnings.length ? `check found ${warnings.length} warning${warnings.length === 1 ? '' : 's'}: ${warnings.slice(0, 3).map((/** @type {any} */ w) => `${w.glyph} ${w.code}`).join(', ')}` : plan?.wouldPropose, warnings });
        }
        proposal = null;
        landed = null;
      }
    }
  } catch (err) {
    // One transaction: a later stage that fails takes the edit back, so the failed line changed nothing. A proposal
    // decided or a step undone meanwhile is settled; one with another step on top cannot go without that step.
    const steps = session.state.undoStack;
    if (proposal && session.state.proposals.has(proposal)) await run(`reject ${proposal}`);
    else if (proposal && err instanceof Error) err.message += ` ${decidedMeanwhile(session, proposal)}`;
    else if (landed && steps[steps.length - 1] === landed) await run('undo');
    else if (landed && steps.includes(landed) && err instanceof Error) err.message += ` The edit "${landed.label}" stays: ${laterSteps(steps.slice(steps.indexOf(landed) + 1), by)}`;
    throw err;
  } finally {
    sets.delete(changedName);
  }
  const final = out.stages[out.stages.length - 1]?.result;
  if (out.committed === undefined && final && typeof final === 'object' && !Array.isArray(final)) Object.assign(out, final, { stages: out.stages });
  return out;
}
