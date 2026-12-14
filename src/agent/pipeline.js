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
// One edit stage per line. `$_` and the sets algebra makes live for the line only.
//
// Splitting happens only outside quotes and brackets and before the first lone -- (the why), so whys,
// proof text and JSON keep their pipes and semicolons.

import { commandSpec, COMMAND_SPECS } from './commandSpecs.js';

/**
 * Split a line on one character, outside quotes and brackets, and only before the first lone `--`:
 * the why, and everything after it, stays with the last part. A quote opens only at the start of a word
 * (Kim's is a word); a quote with no partner is an ordinary character.
 * @param {string} text @param {string} ch
 * @returns {string[]}
 */
export function splitTop(text, ch) {
  const parts = [];
  let depth = 0, start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if ((c === '"' || c === "'") && (i === 0 || /[\s=(,[{]/.test(text[i - 1]))) {
      const end = text.indexOf(c, i + 1);
      if (end > 0) { i = end; continue; }
    }
    if (c === '[' || c === '{' || c === '(') depth++;
    else if ((c === ']' || c === '}' || c === ')') && depth > 0) depth--;
    else if (depth === 0 && c === '-' && text.startsWith('--', i) && /\s/.test(text[i - 1] ?? ' ') && /^--(\s|$)/.test(text.slice(i))) break;
    else if (depth === 0 && c === ch) { parts.push(text.slice(start, i).trim()); start = i + 1; }
  }
  parts.push(text.slice(start).trim());
  return parts;
}

/** The text before the first lone `--` and the why after it ('' when there is none). @param {string} text */
function splitWhy(text) {
  const m = /(^|\s)--(\s|$)/.exec(text);
  if (!m) return { body: text, why: '' };
  return { body: text.slice(0, m.index), why: text.slice(m.index + m[0].length).trim() };
}

const HANDLE = /\$[A-Za-z_]\w*/;
const ALGEBRA = new RegExp(`(${HANDLE.source})((?:\\s+[&+-]\\s+${HANDLE.source})+)`, 'g');

/**
 * Replace each set expression in a command's words ($a & $b, $a + $b, $a - $b, read left to right) with a
 * set made for the line. Quoted words and the why are left alone.
 * @param {any} sets the session's result sets (resultSets.js)
 * @param {string} rest the words after the command
 * @param {() => string} nextName a fresh line-scoped handle
 * @returns {{ rest: string, made: string[] }}
 */
export function expandSetAlgebra(sets, rest, nextName) {
  const { body, why } = splitWhy(rest);
  const made = [];
  // Only outside quoted runs: a quoted word is a value as typed.
  const pieces = body.split(/("[^"]*"|'[^']*')/);
  for (let k = 0; k < pieces.length; k += 2) {
    pieces[k] = pieces[k].replace(ALGEBRA, (expr) => {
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
  return { rest: pieces.join('') + (why ? ` -- ${why}` : ''), made };
}

/** Put flags before the why of a stage's words. @param {string} rest @param {string} flags */
function withFlags(rest, flags) {
  const { body, why } = splitWhy(rest);
  return `${body.trim()} ${flags}`.trim() + (why ? ` -- ${why}` : '');
}

/**
 * The parts of a line split on ch, when there is more than one and each starts with a command word;
 * otherwise null, so a proof text or a value with an unquoted | or ; is read as it always was.
 * @param {string} text @param {string} ch
 * @returns {string[] | null}
 */
export function commandParts(text, ch) {
  const parts = splitTop(text, ch).filter((x, i, all) => x || i < all.length - 1);
  if (parts.length < 2) return null;
  return parts.every((x) => Object.hasOwn(COMMAND_SPECS, (x.split(/\s/)[0] ?? '').toLowerCase())) ? parts : null;
}

/**
 * Run a pipeline: stages split on |, each run through run (runCommand with the line not recorded).
 * @param {any} session
 * @param {string[]} stages
 * @param {(line: string) => Promise<any>} run
 * @returns {Promise<Record<string, any>>}
 */
export async function runPipeline(session, stages, run) {
  const sets = session.state.sets;
  // The line's why is written once, at its end; it labels the edit, wherever the edit stands.
  const last = splitWhy(stages[stages.length - 1]);
  const why = last.why;
  const parsed = stages.map((st, i) => {
    const text = i === stages.length - 1 ? last.body.trim() : st;
    if (!text) throw new Error(`Stage ${i + 1} of the pipeline is empty. Write a command on each side of |, as in find n / all >> corner | inspect.`);
    const sp = text.indexOf(' ');
    const cmd = (sp < 0 ? text : text.slice(0, sp)).toLowerCase();
    if (!Object.hasOwn(COMMAND_SPECS, cmd)) throw new Error(`${cmd}: not a command, so it cannot be a stage of a pipeline.`);
    const spec = commandSpec(cmd);
    if (spec.effect === 'browser' || spec.once || spec.effect === 'file') throw new Error(`${cmd}: a ${spec.effect === 'browser' ? 'browser step' : 'step on the project store'} cannot be a stage of a pipeline; run it on its own line.`);
    return { cmd, spec, rest: sp < 0 ? '' : text.slice(sp + 1).trim() };
  });
  const edits = parsed.filter((p) => p.spec.effect === 'edit');
  if (edits.length > 1) throw new Error(`One edit per pipeline: this one has ${edits.map((p) => p.cmd).join(' and ')}. Run each edit on its own line, or join the lines with ;.`);
  const checkAfterEdit = edits.length === 1 && parsed.findIndex((p) => p.cmd === 'check') > parsed.indexOf(edits[0]);
  const out = /** @type {Record<string, any>} */ ({ stages: [] });
  let prev = /** @type {string | null} */ (null); // the handle the next stage reads as $_
  let proposal = /** @type {string | null} */ (null);
  let plan = /** @type {any} */ (null);
  try {
    for (let i = 0; i < parsed.length; i++) {
      const { cmd, spec } = parsed[i];
      let rest = parsed[i].rest;
      if (prev) sets.set('$_', sets.get(prev));
      else sets.delete('$_');
      const names$ = /(^|\s)\$_(?=\s|$)/.test(splitWhy(rest).body);
      if (i > 0 && !names$) {
        if (cmd === 'check' && proposal) rest = `${proposal} ${rest}`.trim();
        else if (!prev) throw new Error(`${cmd}: the stage before it passes no set. Start the pipeline with find, as in find n / all >> corner | ${cmd}.`);
        else if (spec.takesSet === 'first') rest = `$_ ${rest}`.trim();
        else if (spec.takesSet === 'last') rest = withFlags(rest, '$_');
        else throw new Error(`${cmd}: takes no set, so it cannot read $_. Pipe into ${Object.entries(COMMAND_SPECS).filter(([, x]) => x.takesSet).map(([k]) => k).join(', ')}, or name $_ in its words.`);
      }
      if (cmd === 'find' && i < parsed.length - 1 && !/\s--as\s+\S+\s*$/.test(rest)) rest = `${rest} --as $_`;
      if (spec.effect === 'edit') {
        if (checkAfterEdit && !spec.flags?.plan) throw new Error(`${cmd}: a check stage commits only an edit it can plan first (edit, apply, draw, recipes). Run ${cmd} on its own line, then check.`);
        if (why) rest = `${rest} -- ${why}`;
        // The plan first: whether the edit would apply directly without the pipe, and every target it skips.
        plan = spec.flags?.plan ? await run(`${cmd} ${withFlags(rest, '--plan --json')}`) : null;
        if (checkAfterEdit && plan?.planned) rest = withFlags(rest, '--propose');
      }
      const result = await run(`${cmd} ${rest}`);
      out.stages.push({ command: `${cmd} ${rest}`.trim(), result });
      if (cmd === 'find') prev = result?.handle ?? prev;
      if (spec.effect === 'edit') {
        proposal = result?.proposal ?? null;
        // After an edit, $_ is the targets it changed: the set it read, less the targets it skipped.
        const read = prev ? sets.get(prev) : null;
        if (read) {
          const skipped = new Set((plan?.diff?.skipped ?? []).map((/** @type {any} */ x) => `${x.glyph}|${x.target}`));
          const ids = read.ids.filter((/** @type {string} */ a) => { const w = a.split('/'); return !skipped.has(`${w[0]}|${w[w.length - 1]}`); });
          sets.set('$_changed', { ids, count: ids.length, selector: `${read.selector ?? prev}, changed by ${cmd}` });
          prev = '$_changed';
        }
        if (!proposal && checkAfterEdit && !result?.applied) { out.note = 'the edit changed nothing, so there was nothing to check'; break; }
      }
      if (cmd === 'check' && proposal) {
        const warnings = Array.isArray(result) ? result : result?.warnings ?? [];
        if (!warnings.length && plan?.wouldApply) {
          const accepted = await run(`accept ${proposal}`);
          Object.assign(out, { committed: true, proposal, undoLabel: accepted?.undoLabel ?? null });
        } else {
          Object.assign(out, { committed: false, proposal, open: true, reason: warnings.length ? `check found ${warnings.length} warning${warnings.length === 1 ? '' : 's'}: ${warnings.slice(0, 3).map((/** @type {any} */ w) => `${w.glyph} ${w.code}`).join(', ')}` : plan?.wouldPropose, warnings });
        }
        proposal = null;
      }
    }
  } finally {
    for (const k of [...sets.keys()]) if (String(k).startsWith('$_')) sets.delete(k);
  }
  const final = out.stages[out.stages.length - 1]?.result;
  if (out.committed === undefined && final && typeof final === 'object' && !Array.isArray(final)) Object.assign(out, final, { stages: out.stages });
  return out;
}
