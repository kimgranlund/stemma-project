// The session's question tools: ask and answer. The agent asks the person, with
// choices or variants, and only the person answers.

import { parseAddress, masterById, findPoint, resolveTarget, layerInView, glyphNamed } from '../core/model.js';
import { landsChanges, refuseDesignersStep } from './commitTools.js';
import { warnedText } from './acceptWarnings.js';

/** shared: the session's state and helpers, built by createSession in session.js. */
export function questionTools(shared) {
  const { s, emit, masterName } = shared;

  /**
   * Why an address in at names no point, read back part by part, so the model can see which part
   * went wrong: an address is glyph/master/[path/]point, and the first part is a glyph name.
   */
  function addressError(a, r, g, m, id) {
    // The example is a real point of the glyph in view, never the id that just failed.
    const g0 = glyphNamed(s.font, s.glyph);
    const real = (g0 && layerInView(g0, s.master)?.paths.flatMap((p) => p.points).find((p) => p.kind === 'node')?.id) ?? 'n4';
    const how = `An address is glyph/master/point (the path is optional), such as ${s.glyph}/${masterName(s.master)}/${real}, or the point id alone (${real}) for ${s.glyph} in view.`;
    if (!g) return `ask: ${a} names glyph "${r.glyph}", which the font does not have. ${how}`;
    if (!m) return `ask: ${a} names master "${r.master}", which the font does not have. ${how}`;
    const where = `${r.glyph ?? s.glyph} in ${masterName(m)}`;
    return `ask: ${a} is not a point: ${where} has no point ${id}.${r.glyph && r.glyph !== s.glyph ? ` The glyph in view is ${s.glyph}; the first part of an address is the glyph name.` : ''} ${how}`;
  }

  return {
    /**
     * Ask the person a question with choices, and wait for their answer. Nothing changes in the font.
     *   question   one line
     *   choices    2 to 6 short labels; with variants, one per variant (default A, B, C, D)
     *   at         point addresses the question is about (glyph/master/point, such as A/Bold/n19, or
     *              n19 for the glyph in view): numbered on the canvas;
     *              with one address per choice, label i marks choice i
     *   fields     editable values the person can change before answering: { Depth: '0.6stem' }
     *   variants   2 to 4 open proposal handles ($p2 ...): the question becomes a thread on the
     *              canvas with the variants side by side; answering accepts the chosen one and
     *              rejects the rest
     * The answer arrives as the person's next message.
     * @param {{ question?: string, choices?: string[] | string, at?: string[] | string, fields?: Record<string, string | number>, variants?: string[] | string }} [input]
     */
    ask({ question, choices, at, fields, variants } = {}) {
      if (typeof question !== 'string' || !question.trim()) throw new Error('ask: give question, one line.');
      const vs = variants == null ? [] : Array.isArray(variants) ? variants : [variants];
      if (vs.length && (vs.length < 2 || vs.length > 4)) throw new Error(`ask: give 2 to 4 variants, not ${vs.length}.`);
      for (const v of vs) if (!s.proposals.has(v)) throw new Error(`ask: ${v} is not an open proposal. Make each variant with propose (or apply/edit with propose: true) first.`);
      // The designer's pick accepts a variant as theirs, so a caller that only proposes offers only its own,
      // under labels made from each proposal's why: it cannot dress up someone else's change.
      const who = shared.callerNow();
      if (vs.length && !landsChanges(who)) {
        const others = vs.filter((v) => s.proposals.get(v).by !== who);
        if (others.length) throw new Error(`ask: ${others.join(', ')} ${others.length === 1 ? 'is' : 'are'} not a proposal you made; offer only your own as variants.`);
        if (choices != null) throw new Error('ask: leave choices out when you give variants; each is labelled with its proposal\'s why.');
      }
      let cs = choices == null ? [] : Array.isArray(choices) ? choices.map(String) : [String(choices)];
      if (vs.length && !cs.length) cs = vs.map((v, i) => `${'ABCD'[i]} · ${s.proposals.get(v).why ?? v}`);
      if (vs.length && cs.length !== vs.length) throw new Error(`ask: ${cs.length} choices for ${vs.length} variants; give one choice per variant, or none.`);
      if (cs.length < 2 || cs.length > 6) throw new Error(`ask: give 2 to 6 choices, not ${cs.length}.`);
      const points = (at == null ? [] : Array.isArray(at) ? at : [at]).map(String);
      for (const a of points) {
        const r = parseAddress(a);
        const g = glyphNamed(s.font, r.glyph ?? s.glyph);
        const m = r.master ? resolveTarget(s.font, r.master) : s.master;
        const id = r.id ?? r.path;
        if (!g || !m || !findPoint(layerInView(g, m), id)) throw new Error(addressError(a, r, g, m, id));
      }
      const fs = fields && typeof fields === 'object' ? Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, String(v)])) : {};
      const id = shared.nextId('$q');
      const q = { id, question: question.trim(), choices: cs, at: points, fields: fs, variants: vs, status: 'open', answer: null, glyph: s.glyph, master: s.master };
      s.questions.set(id, q);
      s.log.push({ tool: 'ask', question: id });
      emit('question');
      return { question: id, choices: cs.map((c, i) => `${i + 1}. ${c}`), ...(vs.length ? { thread: `shown on the canvas with ${vs.length} variants` } : {}), next: 'End your turn: the answer arrives as the person\'s next message, a choice or their own words.' };
    },
    /**
     * The person's answer to a question: choice by number (1-based) or label, fields changed,
     * an optional comment. A comment with no choice is an answer in their own words (choice null). With variants, the chosen proposal is accepted and the others rejected.
     * Returns { text }, the answer as a line for the chat.
     * @param {string} [id]
     * @param {{ choice?: number | string, fields?: Record<string, string | number>, comment?: string }} [input]
     */
    answer(id, { choice, fields = {}, comment } = {}) {
      refuseDesignersStep(shared.callerNow(), 'answer', 'answer a question', 'Ask it and end your turn; the answer comes as their next message.');
      const q = s.questions.get(id ?? [...s.questions.keys()].pop());
      if (!q) {
        const open = [...s.questions.values()].filter((x) => x.status === 'open').map((x) => x.id);
        throw new Error(`No question ${id ?? ''}`.trim() + (open.length ? `. Open questions: ${open.join(', ')}.` : '. No question is open: ask makes one.'));
      }
      if (q.status !== 'open') throw new Error(`${q.id} is already answered: ${q.answer.text}`);
      // No choice, only words: the person's own answer ("none of these; I meant …").
      const own = (choice == null || choice === '') && typeof comment === 'string' && comment.trim() !== '';
      let i = own ? -1 : typeof choice === 'number' || /^\d+$/.test(String(choice)) ? Number(choice) - 1 : q.choices.findIndex((c) => c.toLowerCase().startsWith(String(choice).toLowerCase()));
      if (!own && !(i >= 0 && i < q.choices.length)) throw new Error(`${q.id}: choose 1 to ${q.choices.length} (${q.choices.join(' | ')}), or answer in your own words with a comment only`);
      const vals = { ...q.fields };
      for (const [k, v] of Object.entries(fields ?? {})) { if (!(k in q.fields)) throw new Error(`${q.id} has no field ${k}; fields: ${Object.keys(q.fields).join(', ') || 'none'}`); vals[k] = String(v); }
      let applied = null;
      if (q.variants.length && !own) {
        q.variants.forEach((v, j) => { if (j !== i && s.proposals.has(v)) shared.tools.commit(v, { reject: true }); });
        if (s.proposals.has(q.variants[i])) applied = shared.tools.commit(q.variants[i], { byPerson: true });
      }
      const changed = Object.entries(vals).filter(([k, v]) => v !== q.fields[k]);
      const text = `Answer to ${q.id} (${q.question}): ${own ? `none of the choices${q.variants.length ? ' (the variants are still open)' : ''}; in my own words: ${comment.trim()}` : `${i + 1}. ${q.choices[i]}`}` +
        (Object.keys(vals).length ? `; ${Object.entries(vals).map(([k, v]) => `${k} ${v}`).join(', ')}${changed.length ? ' (changed by me)' : ''}` : '') +
        (applied ? `; I accepted ${q.variants[i]}` : '') + (comment && !own ? `. ${comment}` : '') + (applied?.warnings ? `.${warnedText(applied)}` : '');
      q.status = 'answered';
      const picked = own ? null : i + 1;
      q.answer = { choice: picked, fields: vals, comment: comment ?? null, text };
      s.log.push({ tool: 'answer', question: q.id, choice: picked });
      emit('question');
      return { question: q.id, choice: picked, label: own ? null : q.choices[i], fields: vals, ...(applied ? { accepted: q.variants[i] } : {}), ...(applied?.warnings ? { warnings: applied.warnings } : {}), text };
    },
  };
}
