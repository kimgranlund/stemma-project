// The chat card: a message log and an input wired to createChat. A line that
// starts with / or > runs as a CLI command instead of going to the model, so
// the chat box is also the command line. Every tool call the agent makes shows
// as its CLI line, so the log reads as a replayable script.

import { createChat, httpTransport } from './chat.js';
import { createChatSettings, mountPickers, modelLabel, effortLabel } from './chatSettings.js';
import { runCommand, commandEcho } from './cli.js';
import { referencePhrase } from './chatReferences.js';
import { isCommand } from '../tools/commands.js';
import { renderInto } from './markdown.js';
import { imageInfo } from './images.js';
import { backgroundImageHashes } from '../core/backgroundImage.js';
import { escapeHtml } from '../core/html.js';
import { changedView, beforeAfterHtml } from './glyphThumbs.js';
import { masterOfTarget } from '../core/model.js';
import { createCarried } from './carried.js';
import { turnLine, turnState } from './turnSteps.js';
import { createWorkingRow } from './workingRow.js';

// Tool lines longer than this show their start only, until clicked.
const TOOL_LINE_CHARS = 140;
/** The words for each trace step's status shape. */
const STEP_STATUS = { read: 'no change to the font', edit: 'changed the font', failed: 'failed' };

/**
 * A trace's summary line: how many steps, how many changed the font, how many failed.
 * @param {{ read: number, edit: number, failed: number }} c
 * @returns {string}
 */
export function traceSummary(c) {
  const n = c.read + c.edit + c.failed;
  const parts = [`${n} step${n === 1 ? '' : 's'}`];
  if (c.edit) parts.push(`${c.edit} edit${c.edit === 1 ? '' : 's'}`);
  if (c.failed) parts.push(`${c.failed} failed`);
  return parts.join(' · ');
}

/**
 * transport: how the model is reached (default: the local gateway).
 * status: a known { mode, model, label } instead of asking the gateway, as the
 * static previews do (they have no gateway).
 * storage: where the model and effort pick is kept (default: this page's localStorage).
 */
/** onSubmit(text): the person sent a message or a command (the decision cards shrink to links then). */
/** diagnostics: the problems buffer (src/diag/capture.js); failed calls, chat errors and an unreachable gateway go there. */
/**
 * images: { draft, shelf } from src/agent/images.js. The draft's images go with the next message
 * (src/ui/chatImages.js fills it), and each one sent is kept on the shelf so a save writes it.
 */
/**
 * @param {{ session: any, root: HTMLElement, statusUrl?: string, fetchImpl?: typeof fetch, transport?: any, status?: any, storage?: Storage | null, onSubmit?: (text: string) => void, diagnostics?: any, images?: any, references?: { show: (phrase:string) => void, close: () => void } }} options
 */
export function mountChat({ session, root, statusUrl = '/api/status', fetchImpl = globalThis.fetch, transport, status, storage, onSubmit = () => {}, diagnostics = null, images = null, references = null }) {
  const ac = new AbortController(); // P7: dispose() takes every listener and subscription with it
  const { signal } = ac;
  const log = /** @type {HTMLElement} */ (root.querySelector('[data-chat-log]'));
  const form = root.querySelector('form');
  const input = root.querySelector('textarea');
  const sendBtn = /** @type {HTMLButtonElement} */ (root.querySelector('[data-chat-send]'));
  const mode = /** @type {HTMLElement} */ (root.querySelector('[data-chat-mode]'));
  const contextRow = /** @type {HTMLElement} */ (root.querySelector('[data-chat-context]'));
  let reply = null;
  // The pick is read once per message, so every model call of one turn uses the same model.
  const settings = createChatSettings({ ...(storage !== undefined ? { storage } : {}), onChange: () => showMode(settings.status) });
  let turnPick = {};

  // Lines in the log stay until the log is emptied, so they take no listener of their own: one
  // listener on the log runs the handler of the nearest line or button that has one.
  /** @type {WeakMap<Node, () => void>} */
  const onClick = new WeakMap();
  log.addEventListener('click', (e) => {
    for (let n = /** @type {Node | null} */ (e.target); n && n !== log; n = n.parentNode) {
      const run = onClick.get(n);
      if (run) { run(); return; }
    }
  }, { signal });

  function line(cls, text, parent = log) {
    const el = document.createElement('div');
    el.className = `msg ${cls}`;
    el.textContent = text;
    parent.append(el);
    log.scrollTop = log.scrollHeight;
    return el;
  }

  /**
   * A tool call as its CLI line. A long line (a skeleton, a long edit) is cut to its start,
   * with the error, if any, right under it; a click shows the whole line.
   */
  function toolLine(ev) {
    const t = traceBlock();
    // A step that changed the font in any way (another master, kerning, font data) counts as an edit; the
    // drawing shows the layer in view, or the master the step changed when it left the one in view alone.
    const changed = !ev.isError && t.font !== session.font;
    const kind = ev.isError ? 'failed' : changed ? 'edit' : 'read';
    const drawn = changed ? changedView(t.font, session.font, session.state.master) : null;
    const cli = `> ${ev.cli ?? ev.name}`;
    const short = cli.length > TOOL_LINE_CHARS ? `${cli.slice(0, TOOL_LINE_CHARS)}…` : cli;
    const tail = ev.isError ? `\n${ev.result}` : '';
    const el = line(`tool trace-step ${kind}`, '', t.steps);
    const text = document.createElement('span');
    text.className = 'trace-line';
    text.textContent = short + tail;
    el.append(text);
    if (short !== cli) {
      el.classList.add('long'); // not 'cut': the canvas has a .cut rule
      text.title = 'Click to show the whole command';
      onClick.set(text, () => {
        const open = el.classList.toggle('open');
        text.textContent = (open ? cli : short) + tail;
      });
    }
    // The status shape's words, for assistive tech; after a line break, so the CLI line stays the row's first line.
    const status = document.createElement('span');
    status.className = 'visually-hidden';
    status.textContent = `\n${STEP_STATUS[kind]}`;
    el.append(status);
    if (drawn) {
      // The master is always named in a font with more than one, so the log reads the same after a switch.
      const masters = session.font.masters;
      const masterLabel = masters.length > 1 ? masters.find((m) => m.id === masterOfTarget(drawn.target))?.name : undefined;
      el.insertAdjacentHTML('beforeend', beforeAfterHtml({ before: t.font, after: session.font, target: drawn.target, names: drawn.names, escape: escapeHtml, live: liveLayer, masterLabel }));
    }
    t.font = session.font;
    t.counts[kind]++;
    t.summary.textContent = traceSummary(t.counts);
    log.scrollTop = log.scrollHeight;
  }

  /**
   * The agent's tool calls between two pieces of its reply, as one trace: a summary line that folds it,
   * then one step each, with the glyphs a step changed drawn before and after (Kim's pick of 18
   * December 2026, docs/design/screen-layout.md). font: the font before the next step.
   */
  let traceNow = null;
  let turnFont = null;
  function traceBlock() {
    // Anything else added to the log since (a progress note, an error, a card) ends the trace, so the log stays in order.
    if (traceNow && traceNow.el === log.lastElementChild) return traceNow;
    endTrace();
    const el = document.createElement('div');
    el.className = 'agent-trace';
    const summary = document.createElement('button');
    summary.type = 'button';
    summary.className = 'trace-summary';
    summary.setAttribute('aria-expanded', 'true');
    const steps = document.createElement('div');
    steps.className = 'trace-steps';
    onClick.set(summary, () => { const open = steps.hidden; steps.hidden = !open; summary.setAttribute('aria-expanded', String(open)); });
    el.append(summary, steps);
    log.append(el);
    traceNow = { el, summary, steps, font: turnFont ?? session.font, counts: { read: 0, edit: 0, failed: 0 } };
    return traceNow;
  }
  /** A layer as drawn, with its live treatments, so a step that attached an ink trap shows it. */
  const liveLayer = (layer, target, font) => session.live?.(layer, target, font) ?? { layer };
  /** Ends the trace being written: the reply goes on, and the next tool call starts a new one. */
  function endTrace() { if (traceNow) turnFont = traceNow.font; traceNow = null; }

  const working = createWorkingRow({ row: root.querySelector('[data-chat-working]'), log, signal });
  const chat = createChat({
    session,
    transport: transport ?? httpTransport(undefined, undefined, () => turnPick),
    onEvent(ev) {
      working.event(ev);
      if (ev.type === 'delta') {
        // Keep the raw text and render it again on each piece, so ** that
        // arrives split across pieces still becomes bold.
        if (!reply) endTrace();
        reply ??= Object.assign(line('assistant', ''), { raw: '' });
        reply.raw += ev.text;
        renderInto(reply, reply.raw);
      }
      else if (ev.type === 'tool') {
        reply = null; toolLine(ev);
        const at = diagnostics?.chat.tool(ev);
        if (ev.isError) diagnostics?.record({ source: 'tool', message: ev.result, cli: ev.cli ?? ev.name, ...at });
      }
      else if (ev.type === 'step') { reply = null; line(`step${ev.status === 'failed' ? ' failed' : ''}`, ev.label); }
      else if (ev.type === 'refusal' || ev.type === 'error') {
        reply = null; line('error', ev.message);
        diagnostics?.chat.error(ev.message);
        if (ev.type === 'error' && ev.code !== 'stopped') refreshGateway();
        // Stop is the person's own act, and a refusal is the model's answer: neither is a fault.
        if (ev.type === 'refusal') diagnostics?.record({ source: 'gateway', level: 'warn', message: ev.message });
        else if (ev.code !== 'stopped') diagnostics?.record({ source: 'gateway', message: ev.message, stack: ev.stack });
      }
      else if (ev.type === 'complete') { if (reply) diagnostics?.chat.reply(reply.raw); reply = null; endTrace(); turnFont = null; }
    },
  });

  /**
   * A button in the chat for a step only the person's click can start (a file picker opens only
   * on one): the agent offers it with view offer, and nothing happens until they click.
   * again: the button stays live after a click (a drafted ticket's form opens as often as needed).
   * @param {{ label: string, why?: string, run: () => void, again?: boolean }} o
   */
  function offer({ label, why, run, again = false }) {
    const el = line('offer', why ? `${why} ` : '');
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    onClick.set(b, () => { if (b.disabled) return; if (!again) b.disabled = true; run(); });
    el.append(b);
    return el;
  }

  /**
   * Place an image behind the glyph in view, in this master, to trace over: the same edit the
   * agent or a script makes (edit addImage image=sha256:…), so it is one undo step and replays.
   */
  async function trace(att) {
    // An image traced over belongs to the project, so the next save writes it.
    images?.shelf.keep(att);
    const cli = `edit addImage image=${att.ref} -- Trace over ${att.name || 'an image'}`;
    try {
      await runCommand(session, cli);
      line('tool', `> ${cli}`);
      diagnostics?.chat.tool({ cli, isError: false });
    } catch (err) {
      line('error', err.message);
      const at = diagnostics?.chat.tool({ cli, isError: true, result: err.message });
      diagnostics?.record({ source: 'tool', message: err.message, cli, ...at });
    }
  }

  /** The images sent with a message, as thumbnails under it in the log, each with a Trace button. */
  function imageLine(list) {
    const el = document.createElement('div');
    el.className = 'msg attached images';
    for (const att of list) {
      const fig = document.createElement('span');
      fig.className = 'image-sent';
      const img = document.createElement('img');
      img.className = 'image-thumb';
      img.alt = att.name || 'Image';
      img.title = `${att.name ? `${att.name}, ` : ''}${att.width}×${att.height}, ${att.ref.slice(0, 19)}…`;
      img.src = URL.createObjectURL(new Blob([att.bytes], { type: att.mediaType }));
      // Once drawn the picture stays; the URL can go.
      img.decode().catch(() => {}).finally(() => URL.revokeObjectURL(img.src));
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'link-btn image-trace';
      btn.textContent = 'Trace';
      btn.title = 'Place this image behind the glyph in view, in this master, to trace over';
      btn.setAttribute('aria-label', `Trace over ${att.name || 'this image'}`);
      onClick.set(btn, () => trace(att));
      fig.append(img, btn);
      el.append(fig);
    }
    log.append(el);
    log.scrollTop = log.scrollHeight;
  }

  // Under each answer that changed the font: how many edits it made, and one button that undoes or redoes them
  // all (docs/design/undo-authors.md). It follows the undo stacks, so Cmd-Z and the Changes tab keep it true.
  /** @type {{ turn: number, el: HTMLElement, text: HTMLElement, button: HTMLButtonElement, note: HTMLElement, hadEdits: boolean, action: 'undo' | 'redo' | null }[]} */
  const turnRows = [];
  function drawTurnRow(row) {
    const state = turnState(session.state, row.turn), now = turnLine(state);
    // Only what changed is written, so a screen reader, which the log tells of changes, hears each once.
    const say = (/** @type {HTMLElement} */ el, /** @type {string} */ text) => { if (el.textContent !== text) el.textContent = text; };
    const focused = document.activeElement === row.button;
    row.action = now.action;
    row.hadEdits ||= !!now.action;
    row.el.hidden = !row.hadEdits && !state.undid.length && !state.redid.length;
    say(row.text, now.text);
    say(row.button, now.button);
    row.button.hidden = !now.action;
    say(row.note, now.note);
    if (focused && !now.action) input.focus(); // its button went away under the keyboard
  }
  // Drawn again when a stack moved: compared by a few identities, so a drag's event every frame costs no more (P2).
  let stacks = /** @type {any[]} */ ([]);
  function showTurnRows() {
    const { undoStack: u, redoStack: r, turnUndid: t } = session.state ?? {};
    const now = u ? [u, u.length, u.at(-1), r, r.length, r.at(-1), t, t.length] : [];
    if (now.length === stacks.length && now.every((v, i) => v === stacks[i])) return;
    stacks = now;
    turnRows.forEach(drawTurnRow);
  }
  function addTurnRow(turn) {
    const now = turn == null ? null : turnState(session.state, turn);
    if (!now?.applied && !now?.undid.length && !now?.redid.length) return;
    const el = line('attached turn-line', '');
    const part = (/** @type {string} */ tag) => document.createElement(tag);
    const text = part('span'), note = part('span'), button = /** @type {HTMLButtonElement} */ (part('button'));
    button.type = 'button';
    button.className = 'link-btn';
    el.append(text, button, note);
    const row = { turn, el, text, button, note, hadEdits: false, action: /** @type {'undo' | 'redo' | null} */ (null) };
    onClick.set(button, () => {
      if (!row.action) return;
      // Refused when a later edit is in the way: nothing changes, and the line names it.
      try { session.undoTurn(row.action, turn); } catch (err) { note.textContent = /** @type {Error} */ (err).message.replace(/^\w+: /, ''); }
    });
    turnRows.push(row);
    drawTurnRow(row);
    log.scrollTop = log.scrollHeight;
  }

  // Messages from the cards (an answer to a question, a decision taken) and from ⌘K that came while the agent
  // was answering: they go one at a time, each as its own message, from the moment its turn ends.
  /** @type {{ text: string, typed: boolean }[]} */
  const waiting = [];
  let waitingLine = null;
  const carried = createCarried();
  const waitingText = () => `Sends when the agent finishes: ${waiting.map((w) => w.text).join(' ')}`;

  /**
   * A message from outside the composer: an answer to a question, a decision the person took on the
   * agent's proposal, or a request typed in ⌘K (typed: true, so it counts as the person's next request
   * and the presence marks start again, as they do from the composer). It goes to the agent at once, starting its next turn, or
   * waits for the turn that is running; the words being typed in the composer stay where they are.
   * later: it starts nothing, and goes along with the next message to the agent.
   * @param {string} text
   * @param {{ typed?: boolean, later?: boolean }} [opts]
   */
  function deliver(text, { typed = false, later: hold = false } = {}) {
    if (!text?.trim()) return;
    if (hold) {
      carried.hold(text.trim(), session.state?.undoStack); // a new list in each project opened (src/core/editPlace.js)
      line('attached', `${text.trim()} The agent hears this with your next message to it.`);
      return;
    }
    if (!chat.busy || (references && referencePhrase(text.trim()))) { submit(text.trim(), { typed }); return; }
    waiting.push({ text: text.trim(), typed });
    waitingLine ??= line('attached waiting', '');
    waitingLine.textContent = waitingText();
  }

  // Only the welcome buttons use a short reading. Keep typed CLI output verbatim.
  function starterResult(command, result) {
    if (command === '/status') return [result.font, result.glyph, result.master].join(' · ');
    if (command === '/check') return result.length ? `${result.length} outline warning${result.length === 1 ? '' : 's'}` : 'No outline warnings.';
    if (command === '/metrics') {
      return Object.entries(result.glyphs).flatMap(([glyph, masters]) =>
        Object.entries(masters).map(([name, m]) => `${glyph} · ${name}\nLeft ${m.left}   Width ${m.width}   Right ${m.right}`)).join('\n\n');
    }
    if (command === '/inspect') {
      if (!result.count) return 'Select a point or handle to inspect it.';
      const rows = result.items.slice(0, 5).map(p => [p.id, p.type, `X ${p.x}   Y ${p.y}`, p.continuity].filter(Boolean).join(' · '));
      if (result.count > rows.length) rows.push(`Showing ${rows.length} of ${result.count} selected.`);
      return rows.join('\n');
    }
  }

  /**
   * delivered: a message that did not come from the composer (deliver); typed: the person typed it all the same.
   * quiet: a queued message flushed at a turn's end, which must not shrink a card the agent just made.
   * @param {string | null} [delivered]
   * @param {{ quiet?: boolean, typed?: boolean, starter?: boolean }} [opts]
   */
  async function submit(delivered = null, { quiet = false, typed = false, starter = false } = {}) {
    const text = delivered ?? input.value.trim();
    if (!text && !images?.draft.size) return;
    // Keep reference requests out of diagnostics, chat history and model traffic. A queued image
    // belongs to a normal model turn unless the person explicitly asks for the local command.
    const phrase = references && (delivered !== null || starter || !images?.draft.size || /^\/references\b/i.test(text)) && referencePhrase(text);
    if (phrase) {
      if (!delivered) input.value = '';
      if (!chat.busy && !quiet) onSubmit('/references');
      line('user', text);
      references.show(phrase);
      return;
    }
    if (chat.busy) return;
    references?.close();
    // A message tagged /$q1 (or /q1) is about that question: its thread goes with it as context.
    const tag = text.match(/^\/\$?(q\d+)\b\s*/i);
    const thread = tag ? session.questionContext?.(`$${tag[1].toLowerCase()}`) ?? null : null;
    const word = thread ? null : text.match(/^\/([A-Za-z][\w-]*)/)?.[1]?.toLowerCase();
    const command = !thread && (text.startsWith('>') || (text.startsWith('/') && (!word || isCommand(word))));
    // Commands run on their own; waiting images stay for the next message to the agent, and so
    // does the composer's draft when a card sends.
    const sent = command || delivered ? [] : images?.draft.take() ?? [];
    if (!text && !sent.length) return;
    if (!delivered) input.value = '';
    const echo = command ? commandEcho(text) : text;
    if (!quiet) onSubmit(echo);
    if (text) line('user', echo);
    if (sent.length) imageLine(sent);
    const told = command ? null : carried.take(session.state?.undoStack);
    diagnostics?.chat.user([...told?.texts ?? [], echo].join('\n'), sent.map(imageInfo));
    if (command) {
      const cli = echo.replace(/^[/>]\s*/, '');
      try {
        const r = await runCommand(session, text);
        const raw = typeof r === 'string' ? r : JSON.stringify(r, null, 2);
        const reading = starter && typeof r === 'object' && r ? starterResult(text, r) : null;
        const row = line('tool', reading || raw);
        if (reading && raw !== '[]') {
          const details = document.createElement('details');
          const summary = document.createElement('summary');
          summary.textContent = 'Full command output';
          details.append(summary, raw);
          row.append(details);
        }
        diagnostics?.chat.tool({ cli, isError: false });
      } catch (err) {
        line('error', err.message);
        const at = diagnostics?.chat.tool({ cli, isError: true, result: err.message });
        diagnostics?.record({ source: 'tool', message: err.message, cli, ...at });
      }
      sendWaiting(true);
      return;
    }
    turnPick = settings.pick();
    endTrace(); turnFont = session.font;
    showBusy(true);
    const attached = session.selectionContext?.() ?? null;
    // The log says what went with the message, under it.
    if (attached) line('attached', `with ${attached.label}`);
    if (thread) line('attached', `about ${thread.label}`);
    const context = [thread?.note, attached?.note, ...told?.texts ?? []].filter(Boolean).join('\n') || null;
    // The images are the agent's to use while the turn runs (reference calibrate, addImage);
    // they are written to the project only if the turn is kept, below (issue #276).
    for (const att of sent) images?.shelf.hold(att);
    let kept = false, turn = null;
    try { kept = await chat.send(text, { context, view: session.viewContext?.()?.note ?? null, images: sent, fromCard: delivered != null && !typed }); turn = chat.turn; }
    catch (err) { line('error', err.message); }
    finally { showBusy(false); reply = null; }
    // A message the chat did not keep told the agent nothing, so what waited goes with the next one.
    if (chat.kept) told?.kept();
    // A kept turn's images are in the chat, so the next save writes them; otherwise (refused,
    // failed, stopped) the chat kept nothing, and they wait in the composer again. An image a
    // layer now traces over stays either way, so the canvas can draw it and a save writes it.
    images?.shelf.settle(sent, { kept, used: backgroundImageHashes(session.font) });
    // Shown however the answer ended: a stopped or failed one keeps its edits.
    addTurnRow(turn);
    if (!kept) for (const att of sent) { try { images?.draft.add(att); } catch { /* the draft filled up meanwhile; the person sees the error above */ } }
    sendWaiting(kept);
  }

  /**
   * The turn ended: what the cards sent meanwhile goes now, one message at a time, so a queued
   * command or /$q tag keeps its own first line. After a stopped or failed turn nothing starts on
   * its own: the waiting words move into the composer, after any draft, for the person to send.
   */
  function sendWaiting(kept) {
    if (!waiting.length || chat.busy || signal.aborted) return;
    if (!kept) {
      input.value = [input.value.trim(), ...waiting.splice(0).map((w) => w.text)].filter(Boolean).join('\n');
      waitingLine?.remove();
      waitingLine = null;
      return;
    }
    const { text, typed } = waiting.shift();
    if (waitingLine) {
      if (waiting.length) waitingLine.textContent = waitingText();
      else { waitingLine.remove(); waitingLine = null; }
    }
    submit(text, { quiet: true, typed });
  }

  // Use the same command path as a typed slash command. A card leaves drafts and images in place.
  const start = root.querySelector('.chat-start');
  const inspect = /** @type {HTMLButtonElement | null} */ (start?.querySelector('[data-start="inspect"]'));
  const overview = /** @type {HTMLButtonElement | null} */ (start?.querySelector('[data-start="status"]'));
  start?.addEventListener('click', (event) => {
    if (references && !chat.busy && /** @type {Element} */ (event.target).closest('[data-references]')) {
      const example = 'Find a 2 with a ball terminal curling inward.';
      submit(example, { starter: true });
      return;
    }
    const button = /** @type {Element} */ (event.target).closest('button[data-start]');
    const command = button?.getAttribute('data-start');
    if (!command || !isCommand(command) || chat.busy) return;
    submit('/' + command, { starter: true });
    input.focus();
  }, { signal });

  // The selection as a chip in the composer: it goes with the next message, updates as the
  // selection changes, and its remove button leaves it out until the selection changes again.
  let chipKey = null;
  // What the chip's label is computed from, compared by identity first: a drag preview emits every
  // frame and changes none of these, so it costs a few comparisons, not a selection summary. The
  // size is there because some paths prune the selection in place.
  let inputs = [];
  function showContext() {
    if (!contextRow) return;
    const st = session.state;
    const now = st ? [st.selection, st.selection.size, st.font, st.glyph, st.master, st.selectionInChat] : [];
    if (st && now.length === inputs.length && now.every((v, i) => v === inputs[i])) return;
    inputs = now;
    if (inspect && overview) {
      inspect.hidden = !st?.selection.size;
      overview.hidden = !inspect.hidden;
    }
    const c = session.selectionContext?.() ?? null;
    const key = c?.label ?? '';
    if (key === chipKey) return;
    chipKey = key;
    contextRow.replaceChildren();
    contextRow.hidden = !c;
    if (!c) return;
    const chip = document.createElement('span');
    chip.className = 'context-chip';
    const label = document.createElement('span');
    label.className = 'context-label';
    label.textContent = c.label;
    label.title = 'Sent with your next message';
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'context-remove';
    remove.setAttribute('aria-label', `Remove "${c.label}" from the message`);
    remove.title = 'Leave the selection out of the message';
    const x = document.createElement('span');
    x.className = 'icon icon-x';
    x.setAttribute('aria-hidden', 'true');
    remove.append(x);
    chip.append(label, remove);
    contextRow.append(chip);
  }
  // One delegated listener: the chip is drawn again on every selection change (P7).
  contextRow?.addEventListener('click', (e) => {
    if (!(/** @type {Element} */ (e.target)).closest?.('.context-remove')) return;
    session.canvas.setSelectionInChat(false); input.focus();
  }, { signal });
  // showContext keys on the chip's label and draws only when it changes, so it can run on every emit (P2).
  if (session.subscribe) signal.addEventListener('abort', session.subscribe(() => { showContext(); showTurnRows(); }));
  showContext();

  form.addEventListener('submit', (e) => { e.preventDefault(); submit(); }, { signal });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } }, { signal });
  // Send and Stop are one button (type="button", so no click submits the form by itself): while
  // a turn runs a click stops it, and the CSS draws the stop mark. The second click of a
  // double-click is ignored, so a double-click on Send does not stop its own turn and one on Stop
  // does not send the draft (or the images and answers a stopped turn puts back). A click that
  // lands just after a turn ends was meant as Stop, so it is ignored too. The cost: a Stop clicked
  // within the double-click interval of its Send is dropped until the person pauses, and a held
  // key's repeat is dropped. Space never reaches a button here: the canvas takes it for panning.
  const SETTLE_MS = 300;
  let idleSince = -Infinity;
  sendBtn.addEventListener('click', (e) => {
    if (e.detail > 1) return; // keyboard clicks have detail 0, a single pointer click 1
    if (chat.busy) { chat.stop(); return; }
    if (performance.now() - idleSince < SETTLE_MS) return;
    submit();
  }, { signal });
  sendBtn.addEventListener('keydown', (e) => { if (e.repeat && e.key === 'Enter') e.preventDefault(); }, { signal });
  const busyStatus = /** @type {HTMLElement | null} */ (root.querySelector('[data-chat-busy-status]'));
  function showBusy(on) {
    root.classList.toggle('busy', on);
    if (on) working.start(); else working.stop();
    if (on) sendBtn.setAttribute('aria-label', 'Stop the agent');
    else { sendBtn.removeAttribute('aria-label'); idleSince = performance.now(); }
    sendBtn.title = on ? 'Stop the agent' : 'Send (Enter)';
    // The visible word goes, so a screen reader hears the change from a polite status instead.
    if (busyStatus) busyStatus.textContent = on ? 'Send now stops the agent' : 'Send';
  }

  // The header names the model the next message goes to, and its effort.
  function showMode(s) {
    if (!s) return;
    const p = settings.pick();
    const model = p.model ? `${modelLabel(s, p.model)} · ${effortLabel(p.effort)}` : s.model;
    const text = { live: model, replay: `replay · ${s.model}`, 'no-key': 'no API key: commands only' }[s.mode] ?? s.mode;
    mode.textContent = s.label ? `${s.label} · ${text}` : text;
  }
  // A preview can restart in another mode while this tab keeps its font and draft.
  // Refresh only the gateway description. Never retry a message on reconnect.
  let pickers = new AbortController();
  let checking = false;
  let offline = false;
  signal.addEventListener('abort', () => pickers.abort(), { once: true });
  function useStatus(s) {
    if (signal.aborted) return;
    if (!offline && settings.status && JSON.stringify(settings.status) === JSON.stringify(s)) return;
    offline = false;
    pickers.abort();
    pickers = new AbortController();
    settings.useStatus(s);
    mountPickers({ root, settings, status: s, signal: pickers.signal });
    showMode(s);
  }
  async function refreshGateway() {
    if (status || checking || signal.aborted) return;
    checking = true;
    try {
      const response = await fetchImpl(statusUrl, { signal, cache: 'no-store' });
      if (response.ok === false) throw new Error('HTTP ' + response.status);
      const next = await response.json();
      if (!['live', 'replay', 'no-key'].includes(next?.mode)) throw new Error('Unknown gateway mode');
      useStatus(next);
    } catch (err) {
      if (signal.aborted || offline) return;
      offline = true;
      mode.textContent = 'Gateway offline · focus the message box to reconnect';
      pickers.abort();
      const box = root.querySelector('[data-chat-pickers]');
      if (box instanceof HTMLElement) box.hidden = true;
      diagnostics?.record({ source: 'gateway', level: 'warn', message: 'The model gateway is unreachable. Local commands still work.' });
    } finally {
      checking = false;
    }
  }
  if (status) useStatus(status);
  else {
    refreshGateway();
    input.addEventListener('focus', refreshGateway, { signal });
    root.ownerDocument.defaultView?.addEventListener('focus', refreshGateway, { signal });
    root.ownerDocument.defaultView?.addEventListener('online', refreshGateway, { signal });
  }

  // Dispose also stops a request still in flight, so no reply lands in a panel that has gone.
  return Object.assign(chat, { offer, deliver, dispose: () => { ac.abort(); chat.stop(); } });
}
