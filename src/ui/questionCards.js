// Questions with choices, and canvas threads. When the agent asks (tools.ask), a card arrives
// in the chat log: the question, its choices, any editable fields and a comment. A question with
// variants also becomes a thread pinned on the canvas beside the point it asks about, with the
// variants side by side as close-ups; clicking one shows it as the ghost. Answering, in either
// place, goes through tools.answer and then to the agent as the person's next message, which
// starts its next turn (or waits for the turn running now to end): nothing has to be typed again.
// A plain question (no fields, no variants) shows its choices as buttons, and a click answers.
// Words typed in the comment with no choice are an answer in the person's own words.
// The chat card and the canvas pin share one draft per question, so they always agree.

import { escapeHtml as esc } from '../core/html.js';
import { plainText, renderInline } from '../agent/markdown.js';
import { layerToD } from '../core/svgpath.js';
import { layerInView, masterOfTarget } from '../core/model.js';
import { standIns } from '../core/interpolate.js';
import { quoteWord } from '../core/words.js';
import { redrawScope } from './redraw.js';

const LETTERS = 'ABCD';
/** The close-up's size in font units, centred on the question's first point. */
const CLOSE = { w: 180, h: 120 };

/**
 * A variant's drawing: the proposal's live layer in the question's master, or in the intermediate layer it names; null when
 * the proposal has none.
 * @param {any} session @param {{ glyph: string, master: string }} q @param {string} pid
 */
export function variantDrawing(session, q, pid) {
  const layer = layerInView(session.state.proposals.get(pid)?.after?.[q.glyph], q.master);
  return layer ? session.live(layer, q.master) : null;
}

/**
 * send(text): deliver the answer to the agent as the person's message (the chat queues it while a turn runs).
 * tag(id, words): start a /$q message in the composer with the words typed in the card so far.
 * @param {{ session: any, chatRoot: HTMLElement, pin: HTMLElement, send: (text: string) => void,
 *   tag: (id: string, words: string) => void, onShow?: (proposalId: string | null) => void,
 *   ui: { questions: () => string, effect: (compute: () => any, apply: (v: any) => void) => () => void } }} opts
 *   ui is the view state (src/ui/viewState.js): the cards redraw when its questions root changes.
 */
export function mountQuestionCards({ session, chatRoot, pin, send, tag, onShow = () => {}, ui }) {
  const ac = new AbortController(); // P7: dispose() takes every listener and subscription with it
  const { signal } = ac;
  // Cards and the pin are drawn from scratch: each drawing's listeners go with it.
  const cardSignal = redrawScope(signal);
  const log = chatRoot.querySelector('[data-chat-log]');
  /** @type {Map<string, HTMLElement>} */
  const els = new Map();
  /** @type {Map<string, { choice: number, fields: Record<string, string>, comment: string }>} */
  const drafts = new Map();
  let shown = null; // the question whose variant is shown as the ghost

  // A question asked, answered or cleared changes the view state's questions root (P2). The effect's first
  // run draws the cards there are at mount.
  const stop = ui.effect(() => ui.questions(), () => refresh());
  signal.addEventListener('abort', stop);

  function refresh() {
    const qs = session.state.questions;
    for (const [id, q] of qs) {
      if (!els.has(id)) {
        const el = document.createElement('div');
        el.className = 'decision question';
        el.dataset.question = id;
        log.append(el);
        els.set(id, el);
        drafts.set(id, { choice: q.variants.length ? 0 : -1, fields: { ...q.fields }, comment: '' });
        log.scrollTop = log.scrollHeight;
        if (q.variants.length) show(id, 0);
      }
      draw(id);
    }
    // Questions go when another project opens: a variant of one shown as the ghost goes with it.
    for (const id of [...els.keys()]) if (!qs.has(id)) { if (shown === id) show(null, -1); els.get(id).remove(); els.delete(id); drafts.delete(id); }
    drawPin();
  }

  function show(id, i) {
    const q = session.state.questions.get(id);
    shown = q && q.status === 'open' && i >= 0 && q.variants[i] ? id : null;
    onShow(shown ? q.variants[i] : null);
  }

  function choose(id, i) {
    drafts.get(id).choice = i;
    const q = session.state.questions.get(id);
    if (q.variants.length) show(id, i);
    draw(id);
    drawPin();
  }

  /** A plain question: no fields to change and no variants to look at first, so a click on a choice answers. */
  const plain = (q) => !q.variants.length && !Object.keys(q.fields).length;

  /** Answer with choice i (from 0), or the draft's choice; with none, the comment is the answer in the person's own words. */
  function answer(id, i = drafts.get(id).choice) {
    const d = drafts.get(id);
    const comment = d.comment.trim() || undefined;
    // A second click before the cards redraw finds the question answered already.
    if ((i < 0 && !comment) || session.state.questions.get(id)?.status !== 'open') return;
    try {
      const line = [`answer ${id}${i >= 0 ? ` ${i + 1}` : ''}`, ...Object.entries(d.fields ?? {}).map(([k, v]) => quoteWord(`${k}=${v}`)), ...(comment ? [`-- ${comment}`] : [])].join(' ');
      const r = session.recorded(line, () => session.tools.answer(id, { ...(i >= 0 ? { choice: i + 1 } : {}), fields: d.fields, comment }));
      if (shown === id) show(null, -1);
      send(r.text);
    } catch (err) {
      const el = els.get(id);
      el.querySelector('[data-error]')?.replaceChildren(document.createTextNode(err.message));
    }
  }

  /** A close-up of one variant's outline (variantDrawing). */
  function thumb(q, drawing) {
    if (!drawing) return '<svg class="variant-thumb" viewBox="0 0 1 1"></svg>';
    const { layer } = drawing;
    // A close-up around the point the question asks about, else the whole glyph.
    const at = session.questionMarks().find((x) => x.question === q.id);
    let box;
    if (at) box = `${at.x - CLOSE.w / 2} ${-at.y - CLOSE.h / 2} ${CLOSE.w} ${CLOSE.h}`;
    else {
      const m = session.font.masters.find((x) => x.id === masterOfTarget(q.master))?.metrics ?? {};
      const top = (m.ascender ?? 800) + 40, bottom = (m.descender ?? -200) - 40;
      box = `-40 ${-top} ${layer.width + 80} ${top - bottom}`;
    }
    return `<svg class="variant-thumb" viewBox="${box}" aria-hidden="true"><path transform="scale(1 -1)" d="${layerToD(layer)}"/></svg>`;
  }

  function strip(q, d) {
    if (!q.variants.length) return '';
    return `<div class="variant-strip" role="radiogroup" aria-label="Variants">${q.variants.map((pid, i) => {
      const drawing = variantDrawing(session, q, pid), why = standIns(drawing?.problems);
      return `
      <button type="button" class="variant" role="radio" aria-checked="${d.choice === i}" data-variant="${i}" title="${esc(why ? `${plainText(q.choices[i])} (${why})` : plainText(q.choices[i]))}">
        ${thumb(q, drawing)}<span>${LETTERS[i]}</span>
      </button>`;
    }).join('')}</div>`;
  }

  function useLabel(q, d) {
    if (d.choice < 0) return 'Answer';
    return q.variants.length ? `Use ${LETTERS[d.choice]}` : 'Answer';
  }

  /** The answer button waits for a choice or for words. */
  const canAnswer = (d) => d.choice >= 0 || d.comment.trim() !== '';

  function draw(id) {
    const el = els.get(id);
    const q = session.state.questions.get(id);
    const d = drafts.get(id);
    if (q.status !== 'open') {
      el.className = 'decision question link answered';
      cardSignal(el); // its last drawing's listeners go with that markup
      const said = q.answer.choice ? `${q.answer.choice}. ${q.choices[q.answer.choice - 1]}` : `“${q.answer.comment}”`;
      el.innerHTML = `<span class="decision-line">${esc(q.id)} answered: ${esc(q.answer.choice ? plainText(said) : said)}</span>`;
      return;
    }
    const linkAt = [...el.querySelectorAll('.why a')].findIndex((a) => a === document.activeElement);
    const hadFocus = el.contains(document.activeElement) ? document.activeElement.getAttribute('data-act') ?? document.activeElement.getAttribute('data-variant') ?? document.activeElement.getAttribute('data-choice') : null;
    el.className = 'decision question full open';
    const named = q.at.length === q.choices.length;
    const num = (i) => (named ? `<b class="note-num">${i + 1}</b> ` : `${i + 1}. `);
    // A plain question's choices are buttons: a click (or Enter) answers at once, with any comment typed first.
    const choices = plain(q)
      ? `<div class="choices" role="group" aria-label="Choices">${q.choices.map((c, i) => `
        <button type="button" class="choice choice-btn" data-choice="${i}" title="Answer with this choice">${num(i)}<span data-choice-text="${i}"></span></button>`).join('')}</div>`
      : `<div class="choices" role="radiogroup" aria-label="Choices">${q.choices.map((c, i) => `
        <label class="choice"><input type="radio" name="${esc(id)}-choice" value="${i}" ${d.choice === i ? 'checked' : ''}>
          <span>${num(i)}<span data-choice-text="${i}"></span></span></label>`).join('')}</div>`;
    el.innerHTML = `
      <div class="decision-kicker muted small">Question · ${esc(q.id)}${q.variants.length ? ' · on the canvas' : ''}</div>
      <div class="why"></div>
      ${strip(q, d)}
      ${choices}
      ${Object.keys(q.fields).length ? `<div class="fields">${Object.entries(d.fields).map(([k, v]) => `
        <label class="small">${esc(k)} <input type="text" data-field="${esc(k)}" value="${esc(v)}"></label>`).join('')}</div>` : ''}
      <textarea class="comment small" data-comment rows="1" aria-label="Comment, or your own answer" placeholder="${plain(q) ? 'Or answer in your own words, then press Enter' : q.variants.length ? 'Comment' : 'Comment, or your own answer'}">${esc(d.comment)}</textarea>
      <div class="warn small" data-error></div>
      <div class="actions">
        <button type="button" class="primary" data-act="answer" ${canAnswer(d) ? '' : 'disabled'}>${useLabel(q, d)}</button>
        <button type="button" class="link-btn" data-act="tag" title="Start a message about this question">Tag in chat</button>
      </div>`;
    wire(el, id);
    if (hadFocus) /** @type {HTMLElement | null} */ (el.querySelector(`[data-act="${hadFocus}"], [data-variant="${hadFocus}"], [data-choice="${hadFocus}"]`))?.focus();
    /** @type {HTMLElement | undefined} */ (el.querySelectorAll('.why a')[linkAt])?.focus();
  }

  /** The thread pinned on the canvas: the newest open question with variants, for the shown glyph. */
  function drawPin() {
    const s = session.state;
    const q = [...s.questions.values()].reverse().find((x) => x.status === 'open' && x.variants.length && x.glyph === s.glyph);
    if (!q) { cardSignal(pin); pin.hidden = true; pin.innerHTML = ''; pin.dataset.question = ''; return; }
    const d = drafts.get(q.id);
    pin.hidden = false;
    pin.dataset.question = q.id;
    pin.innerHTML = `
      <div class="decision-kicker muted small">${esc(q.id)}</div>
      <div class="why small"></div>
      ${strip(q, d)}
      <textarea class="comment small" data-comment rows="1" aria-label="Comment" placeholder="Comment">${esc(d.comment)}</textarea>
      <div class="actions">
        <button type="button" class="primary" data-act="answer" ${canAnswer(d) ? '' : 'disabled'}>${useLabel(q, d)}</button>
        <button type="button" class="link-btn" data-act="tag">Tag in chat</button>
      </div>`;
    wire(pin, q.id);
  }

  function wire(root, id) {
    const signal = cardSignal(root), asked = session.state.questions.get(id);
    renderInline(root.querySelector('.why'), asked.question);
    // A choice is inside a button or a label, where a link would be a second thing to click.
    for (const c of root.querySelectorAll('[data-choice-text]')) renderInline(c, asked.choices[Number(c.getAttribute('data-choice-text'))], { links: false });
    const d = drafts.get(id);
    for (const b of root.querySelectorAll('[data-variant]')) b.addEventListener('click', () => choose(id, Number(b.getAttribute('data-variant'))), { signal });
    for (const b of root.querySelectorAll('[data-choice]')) b.addEventListener('click', () => answer(id, Number(b.getAttribute('data-choice'))), { signal });
    for (const r of root.querySelectorAll('input[type=radio]')) r.addEventListener('change', () => choose(id, Number(/** @type {HTMLInputElement} */ (r).value)), { signal });
    for (const f of root.querySelectorAll('[data-field]')) f.addEventListener('input', () => { d.fields[f.getAttribute('data-field')] = /** @type {HTMLInputElement} */ (f).value; }, { signal });
    const c = /** @type {HTMLTextAreaElement | null} */ (root.querySelector('[data-comment]'));
    if (c) c.addEventListener('input', () => {
      d.comment = c.value;
      // Keep the other copy's comment in step without redrawing the one being typed in, and
      // let words alone enable Answer in both.
      const other = root === pin ? els.get(id) : pin.dataset.question === id ? pin : null;
      const oc = /** @type {HTMLTextAreaElement | null} */ (other?.querySelector('[data-comment]') ?? null);
      if (oc) oc.value = c.value;
      for (const r of [root, other]) { const b = /** @type {HTMLButtonElement | null} */ (r?.querySelector('[data-act="answer"]') ?? null); if (b) b.disabled = !canAnswer(d); }
    }, { signal });
    // Enter sends, as in the composer; Shift-Enter is a new line.
    // Only where it cannot pick for them: a plain question, or no choice made yet. With variants a
    // variant is always picked, so Enter there stays a new line and Use B is the click that accepts.
    if (c) c.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
      if (!plain(session.state.questions.get(id)) && d.choice >= 0) return;
      e.preventDefault(); answer(id);
    }, { signal });
    root.querySelector('[data-act="answer"]')?.addEventListener('click', () => answer(id), { signal });
    root.querySelector('[data-act="tag"]')?.addEventListener('click', () => tag(id, d.comment.trim()), { signal });
  }

  return {
    dispose: () => ac.abort(),
    refresh,
    /** The question whose variant shows as the ghost, if any. */
    get shown() { return shown; },
    /** Redraw the pin, for a glyph change. */
    drawPin,
  };
}
