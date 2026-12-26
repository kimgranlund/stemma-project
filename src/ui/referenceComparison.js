// Chat owns the reference cards. The canvas borrows one card at a time, without changing the font or view.
import { createReferenceReader } from '../agent/chatReferences.js';

const example = 'Try “Find a 2 with a ball terminal curling inward” or “Find a 3 with an inline”.';
const letters = 'ABCDEFGHI';
// Visual notes keyed only to the bundled default instances. The circles are editorial callouts.
/** @type {Map<string,[string,string,number,number]>} */
const twos = new Map([
  ['F054', ['Round return', 'A broad curve turns into a round ball with a pointed notch at the join.', .07, .308]],
  ['F023', ['Fine neck', 'The arch thins to a hairline before curling around the ball.', .082, .248]],
  ['F001', ['Flat cut', 'The heavy return ends in a short, flat shelf inside the curl.', .218, .173]],
]);

/** @param {any} item */
function describe(item) {
  const note = item.path && item.digit === '2' && twos.get(item.id);
  const traits = item.witnesses.map((/** @type {any} */ w) => (w.state === 'absent' ? 'without ' : '') +
    w.actual.split(':').pop().replaceAll('-', ' ')).join(', ');
  const region = item.part?.id.replaceAll('-', ' ');
  return { label: note?.[0] || region || 'Example', note: note?.[1] || [region, traits].filter(Boolean).join(' · ') || item.family + ' · ' + item.digit,
    title: item.family + (item.style && item.style !== 'Regular' && item.style !== item.id ? ' ' + item.style : ''),
    join: note && [note[2], note[3]], traits };
}

/** A detail is a second view of the same specimen. Only the bundled artwork has font coordinates.
 * @param {any} item @param {boolean} [detail] */
function specimen(item, detail = false) {
  if (!item.path) {
    if (!item.image) return document.createTextNode('No preview');
    const canvas = document.createElement('canvas');
    const { width, height, rgba } = item.image;
    canvas.width = width;
    canvas.height = height;
    canvas.setAttribute('aria-label', item.family + ' ' + item.digit);
    canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
    return canvas;
  }
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const [x, y, r, t] = item.box, h = t - y;
  const { join } = describe(item);
  let view = [x, -t, r - x, h];
  if (detail && item.part) {
    const [l, b, right, top] = item.part.box;
    view = [l - h * .035, -top - h * .035, right - l + h * .07, top - b + h * .07];
  }
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', item.family + ' ' + item.digit);
  svg.setAttribute('viewBox', view.join(' '));
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('fill', 'currentColor');
  path.setAttribute('transform', 'scale(1 -1)');
  path.setAttribute('d', item.path);
  svg.append(path);
  if (detail && join) {
    const ring = document.createElementNS(ns, 'circle');
    ring.setAttribute('cx', String(x + h * join[0]));
    ring.setAttribute('cy', String(-t + h * join[1]));
    ring.setAttribute('r', String(h * .059));
    ring.setAttribute('vector-effect','non-scaling-stroke');
    ring.classList.add('ref-compare-mark');
    svg.append(ring);
  }
  return svg;
}

/** @param {{session:any,canvasKey:(event:KeyboardEvent)=>{cmd?:string}|null,layout:any,wrap:HTMLElement,root:HTMLElement}} options */
export function mountReferenceComparison(options) {
  const { session, wrap, root } = options;
  const ac = new AbortController(), { signal } = ac;
  const read = createReferenceReader(session);
  const input = root.querySelector('textarea');
  const log = /** @type {HTMLElement} */ (root.querySelector('[data-chat-log]'));
  const board = document.createElement('section');
  board.className = 'ref-compare-board';
  board.hidden = true;
  board.setAttribute('aria-label','Read-only numeral comparison');
  board.innerHTML = `<header><span class="ref-compare-kicker"></span><button data-return>Back to editor</button></header>
    <div class="ref-compare-tools"><ui-segmented class="segmented" role="group" aria-label="Comparison view"><button data-mode="all">Compare</button><button data-mode="detail">Detail</button><button data-mode="solo">Isolate</button></ui-segmented></div>
    <div class="ref-compare-sheet"></div>
    <div class="ref-compare-foot"><span data-caption></span><label class="ref-compare-joins"><input type="checkbox" checked> Show suggested joins</label><button data-chat>View in Chat</button></div>`;
  wrap.append(board);
  const sheet = board.querySelector('.ref-compare-sheet');
  const cards = new WeakMap();
  let active = null, mode = 'all', generation = 0;
  let scope = session.numerals.cursorScope, font = session.font, rev = font.rev;

  function close() {
    generation++;
    const restore = board.contains(document.activeElement) || (active && document.activeElement === document.body);
    board.hidden = true;
    wrap.classList.remove('studying');
    if (restore) {
      wrap.tabIndex = -1;
      wrap.focus({ preventScroll: true });
    }
    sheet.replaceChildren();
    active = null;
  }
  function invalidate() {
    close();
    for (const card of log.querySelectorAll('.ref-compare-chat')) {
      cards.delete(card);
      card.className = 'msg muted';
      card.textContent = 'References changed. Repeat the search to compare again.';
    }
    scope = session.numerals.cursorScope;
    font = session.font;
    rev = font.rev;
  }
  function current() {
    if (signal.aborted) return false;
    try {
      if (session.numerals.cursorScope === scope) {
        session.numerals.assertCursor(scope);
        if (session.font !== font || rev !== font.rev) {
          font = session.font;
          rev = font.rev;
          for (const more of log.querySelectorAll('[data-more]')) more.setAttribute('disabled','');
        }
        return true;
      }
    } catch { /* A revoked host approval also invalidates already displayed specimens. */ }
    invalidate();
    return false;
  }
  signal.addEventListener('abort', session.subscribe(() => {
    current();
  }), { once: true });
  window.addEventListener('storage', e => {
    if (!e.key || e.key.startsWith('stemma.collection.')) invalidate();
  }, { signal });

  /** @param {any} row */
  function highlight(row) {
    for (const b of row.card.querySelectorAll('[data-pick]')) b.setAttribute('aria-pressed', String(Number(b.dataset.pick) === row.index));
    row.card.querySelector('[data-note]').textContent = describe(row.items[row.index]).note;
  }
  /** @param {any} row */
  function open(row) {
    if (!current() || !row.card.isConnected) return;
    const opening = !active;
    active = row;
    highlight(row);
    if (options.layout.state.narrow) options.layout.setAgentOpen(false);
    board.hidden = false;
    wrap.classList.add('studying');
    board.dataset.mode = mode;
    board.querySelector('.ref-compare-kicker').textContent = 'References / ' + row.items[row.index].digit;
    const detail = row.items.every((/** @type {any} */ i) => i.path && i.part && i.part.id !== 'body');
    for (const b of board.querySelectorAll('button[data-mode]')) {
      const key = b.getAttribute('data-mode');
      b.toggleAttribute('disabled', key === 'detail' && !detail);
      b.toggleAttribute('hidden', key === 'detail' && !detail);
      b.setAttribute('aria-pressed', String(key === mode));
    }
    board.querySelector('.ref-compare-joins').toggleAttribute('hidden', mode !== 'detail' || !row.items.some((/** @type {any} */ i) => describe(i).join));
    board.querySelector('[data-caption]').textContent = mode === 'solo' ? describe(row.items[row.index]).note :
      mode === 'detail' ? 'Detail region · enlarged' : row.local ? 'Reference only · fit to column' : 'Project references';
    sheet.replaceChildren();
    row.items.forEach((/** @type {any} */ item, /** @type {number} */ i) => {
      if (mode === 'solo' && i !== row.index) return;
      const { title, label } = describe(item);
      const b = document.createElement('button');
      b.className = 'ref-compare-column';
      b.dataset.pick = String(i);
      b.setAttribute('aria-pressed', String(i === row.index));
      b.innerHTML = '<span class="ref-compare-label"><b></b></span><span class="ref-compare-ink"></span><span class="ref-compare-legend"></span>';
      b.querySelector('b').textContent = letters[i];
      b.querySelector('.ref-compare-label').append(title);
      b.querySelector('.ref-compare-ink').append(specimen(item, mode === 'detail'));
      b.querySelector('.ref-compare-legend').textContent = label;
      sheet.append(b);
    });
    if (opening) /** @type {HTMLButtonElement} */ (board.querySelector('button[data-return]')).focus({preventScroll:true});
  }

  /** @param {string} phrase @param {string|null} [cursor] */
  async function show(phrase, cursor = null) {
    close();
    const ticket = generation, startRev = rev;
    const card = document.createElement('section');
    card.className = 'ref-compare-chat';
    card.textContent = 'Finding references…';
    log.append(card);
    log.scrollTop = log.scrollHeight;
    try {
      if (phrase === 'help') { card.textContent = example; return; }
      const answer = await read(phrase, cursor);
      if (!current() || !card.isConnected || !card.classList.contains('ref-compare-chat')) return;
      const { items } = answer;
      if (!items.length) {
        card.textContent = answer.question || answer.definition?.definition ||
          (answer.unsupported ? example : 'No confirmed matches in ' + (answer.local ? 'the built-in set (2, 3 and 5).' : 'this collection.'));
        return;
      }
      const row = { card, items, index: 0, local: answer.local, cursor: answer.cursor, phrase };
      cards.set(card, row);
      card.innerHTML = `<div class="ref-compare-kicker"></div><div class="ref-compare-strip"></div><div class="ref-compare-list"></div>
        <p data-note></p><div class="ref-compare-actions"><button data-compare>Compare</button><button data-draft>Draft variation</button><button data-more>More</button></div>
        <details><summary>Sources</summary></details>`;
      card.querySelector('.ref-compare-kicker').textContent = answer.local ? 'Built-in references · model assessments' : 'Project references';
      if (!answer.cursor && answer.omitted) {
        const limited = document.createElement('p');
        limited.textContent = 'More examples exist. Specify a detail to narrow the search.';
        card.append(limited);
      }
      if (startRev !== rev) card.querySelector('[data-more]').setAttribute('disabled','');
      card.querySelector('[data-more]').toggleAttribute('hidden', !answer.cursor);
      card.querySelector('[data-draft]').toggleAttribute('hidden', !answer.local || !items.some(i => i.witnesses.length));
      const visual = items.some(item => item.path || item.image);
      card.querySelector('[data-compare]').toggleAttribute('hidden', !visual);
      for (const [i,item] of items.entries()) {
        const { title, label } = describe(item);
        const thumb = document.createElement('button'), entry = document.createElement('button');
        thumb.dataset.pick = entry.dataset.pick = String(i);
        thumb.setAttribute('aria-label', 'Inspect ' + title);
        thumb.append(specimen(item));
        const letter = document.createElement('span');
        letter.textContent = letters[i];
        thumb.append(letter);
        entry.innerHTML = '<b></b><span></span><small></small>';
        entry.querySelector('b').textContent = letters[i];
        entry.querySelector('span').textContent = title;
        entry.querySelector('small').textContent = label;
        card.querySelector('.ref-compare-strip').append(thumb);
        card.querySelector('.ref-compare-list').append(entry);
        const source = document.createElement('p');
        source.textContent = [title, item.id, item.release, item.occurrence].join(' · ');
        if (item.credit) {
          const link = document.createElement('a');
          link.href = item.credit.licence;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.textContent = 'SIL Open Font License 1.1';
          const licence = document.createElement('details');
          const summary = document.createElement('summary');
          summary.textContent = 'Copyright and licence';
          licence.append(summary, item.credit.notice);
          source.append(' · ', item.credit.designer, ' · ', link);
          card.querySelector('details').append(source, licence);
        } else card.querySelector('details').append(source);
      }
      highlight(row);
      if (ticket === generation && visual) { mode = 'all'; open(row); }
    } catch (error) {
      if (current() && card.classList.contains('ref-compare-chat')) card.textContent = 'Could not read the approved references. Check the collection and try again.';
    } finally {
      if (!signal.aborted) log.scrollTop = log.scrollHeight;
    }
  }

  /** @param {MouseEvent} e */
  function handle(e) {
    const b = e.target instanceof Element && e.target.closest('button');
    if (!b || !current()) return;
    const row = board.contains(b) ? active : cards.get(b.closest('.ref-compare-chat'));
    if (!row) return;
    const d = b.dataset;
    if ('return' in d) close();
    if ('chat' in d) { options.layout.selectTab('chat'); row.card.querySelector('[aria-pressed=true]').focus(); }
    if ('pick' in d) {
      row.index = Number(d.pick);
      if (active !== row) mode = 'all';
      if (!row.items[row.index].image && !row.items[row.index].path) { highlight(row); close(); return; }
      open(row);
      /** @type {HTMLButtonElement} */ (sheet.querySelector('[aria-pressed=true]'))?.focus({preventScroll:true});
    }
    if ('mode' in d) { mode = d.mode; open(row); }
    if ('compare' in d) { mode = 'all'; open(row); }
    if ('more' in d && row.cursor) { b.disabled = true; void show(row.phrase, row.cursor); }
    if ('draft' in d && row.local) {
      const item = row.items[row.index], { traits, note } = describe(item);
      const text = 'Propose an original ' + item.digit + (traits ? ' using ' + traits : ' with a different construction') + '. ' +
        (twos.has(item.id) && item.digit === '2' ? note + ' ' : '') + 'Keep the advance width and show me the proposal before applying it.';
      if (!input.value.includes(text)) input.value = [input.value, text].filter(Boolean).join('\n');
      input.dispatchEvent(new Event('input', { bubbles:true }));
      input.focus();
    }
  }
  board.addEventListener('click', handle, { signal });
  log.addEventListener('click', handle, { signal });
  document.addEventListener('pointerdown', e => {
    if (active && e.target instanceof Element && e.target.closest('#scenes,#split-toggle,#split-half,.rail,.app-menu,.left-pane,#tool-palette')) close();
  }, { signal, capture:true });
  // Let controls track keyboard focus and the browser move it. The canvas listens
  // on window in the bubble phase and would otherwise step points after a click.
  document.addEventListener('keydown', e => {
    if (!active || e.key !== 'Tab' || document.querySelector('dialog[open], :popover-open')) return;
    e.stopPropagation();
    // In WebKit, reverse traversal can land back on the clicked segment.
    // Back to editor is the preceding stop for the entire view selector.
    if (!e.defaultPrevented && !e.isComposing && e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && e.target instanceof Element &&
        board.contains(e.target) && e.target.closest('ui-segmented')) {
      e.preventDefault();
      /** @type {HTMLButtonElement} */ (board.querySelector('[data-return]')).focus();
    }
  }, { signal });
  window.addEventListener('keydown', e => {
    if (!active || e.isComposing || !(e.target instanceof Element)) return;
    const el = e.target;
    if (document.querySelector('dialog[open], :popover-open')) return;
    if (el.closest('#split-half')) { close(); return; }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (options.layout.state.narrow && el.closest('.right-pane') && document.querySelector('.agent-open')) {
        options.layout.setAgentOpen(false);
        /** @type {HTMLButtonElement} */ (board.querySelector('button[data-return]')).focus();
      } else close();
      return;
    }
    if (el.closest('textarea,input,select,[contenteditable=true]') && !board.contains(el)) return;
    if (e.key === 'Tab') return;
    if (e.metaKey || e.ctrlKey || e.altKey) {
      // Let global commands reach their owners. Only the hidden canvas is inactive.
      const command = options.canvasKey(e);
      if (!command) return;
      e.stopImmediatePropagation();
      // The browser still owns page text and page zoom while the outline is covered.
      if (command.cmd !== 'copy' && command.cmd !== 'zoom') e.preventDefault();
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      // Keep native control activation but never finish a Pen draft behind this view.
      e.stopImmediatePropagation();
      return;
    }
    if (el.closest('ui-segmented') && ['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) {
      // The canvas cannot nudge here, even after a pointer selected a segment.
      if (el instanceof HTMLElement) el.dataset.focusBy = 'keyboard';
      return;
    }
    if (['ArrowRight','ArrowLeft'].includes(e.key)) {
      e.preventDefault(); e.stopImmediatePropagation();
      const n = active.items.length;
      active.index = (active.index + (e.key === 'ArrowRight' ? 1 : n - 1)) % n;
      open(active);
      /** @type {HTMLButtonElement} */ (sheet.querySelector('[aria-pressed=true]'))?.focus({preventScroll:true});
    } else e.stopImmediatePropagation();
  }, { signal, capture:true });
  return { show, close, dispose() { ac.abort(); close(); board.remove(); } };
}
