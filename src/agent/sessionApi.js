// The session's API: what the page, the CLI, the chat and the file service call, beside the
// tools. Split from session.js; it reads the state and helpers the tool families share.

import { plainLines } from './turnSteps.js';
import { runsAsOne } from './pipeline.js';
import { inputHoldsLookup, toolLineEcho } from './cli.js';
import { SurfaceRefusal } from '../core/registry.js';
import { registry } from '../kernel/index.js';
import { parseAddress, masterById, findPoint, settingsOf, layerInView, defaultMasterOf, glyphNamed, everyLayer } from '../core/model.js';
import { vocab } from '../vocab/index.js';
import { createWordQueue } from '../vocab/queue.js';
import { ensureGlyphIds } from '../core/ids.js';
import { skillsFor } from '../skills/index.js';
import { createModelTools } from '../tools/modelTools.js';
import { createNumeralRegistry } from './numeralRegistry.js';
import { checkRecord } from '../reference/index.js';
import { changesNothing, refuseDesignersStep } from './commitTools.js';
import { keepNumbers } from './seqFloor.js';

const modelTools = createModelTools(registry);

/**
 * Build the API object for a session.
 * @param {any} shared the state and helpers session.js shares with the tool families
 * @param {{ listeners: Set<(why: string) => void>, canvas: any, selectionSummary: () => string | null, selectionCounts: () => { total: number } }} parts
 */
export function sessionApi(shared, { listeners, canvas, selectionSummary, selectionCounts }) {
  const { s, tools, emit, nextId, currentGlyph, inkOf, glyphsInView, staleReads, ownValuesChanged, occurrenceInView, proofRuns, masterName, screenNote, script } = shared;
  const numerals = createNumeralRegistry(s, emit);
  const api = {
    numerals,
    state: s,
    tools,
    /** Why the surface cannot run these tools, or null; asked before an act that runs several (src/surfaces/). */
    toolRefusal: shared.toolRefusal,
    /** The test's stand-in needs this session was made with, so a scratch session (explain) asks the same. */
    toolNeeds: shared.toolNeeds,
    /** Another session, to try something in (explain.js). @param {any} opts as createSession takes them */
    scratch: (opts) => shared.scratch(opts),
    canvas,
    registry,
    vocab,
    get font() { return s.font; },
    get glyph() { return s.preview?.data ?? currentGlyph(); },
    /** The layer in view: a master layer, or the intermediate layer s.master names ('m1~i1'). */
    get layer() { return layerInView(s.preview?.data ?? currentGlyph(), s.master); },
    /**
     * The live outline (treatments applied, components drawn in) of a layer, the current one by default.
     * font: the font the components and treatments read their glyphs from, the session's by default;
     * proposalFonts gives a proposal's two.
     */
    live(layer = layerInView(s.preview?.data ?? currentGlyph(), s.master), masterId = s.master, font = s.font) { return inkOf(layer, masterId, font); },
    /**
     * The font as an open edit proposal found it and as it would leave it: the session's font with the
     * proposal's glyphs (and its masters, when it changes them) in place, so a glyph the proposal does not
     * name is drawn from the bases the proposal changes. Nothing is applied. null for no such proposal.
     * @param {string} id @returns {{ before: any, after: any } | null}
     */
    proposalFonts(id) {
      const p = s.proposals.get(id);
      if (!p) return null;
      const side = (/** @type {'before' | 'after'} */ which) => {
        const glyphs = { ...s.font.glyphs };
        for (const [name, g] of Object.entries(p[which] ?? {})) { if (g) glyphs[name] = g; else delete glyphs[name]; }
        return { ...s.font, glyphs, ...(p.masters ? { masters: p.masters[which] } : {}) };
      };
      return { before: side('before'), after: side('after') };
    },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    /**
     * Where the images a layer can trace over are found: { get(hash) } (the chat's image shelf,
     * src/agent/images.js). With one set, an edit that places an image it does not hold is refused.
     */
    useImages(lookup) { s.images = lookup; },
    /** The glyph names the edit view shows, in order. */
    glyphsInView,
    /** The project leaves an open proposal writes that changed since it read them: [{ key, label }]. */
    staleReads,
    /** The leaves its steps set to the value they had, and that changed since: src/agent/changes.js. */
    ownValuesChanged,
    /** The occurrence of the glyph in view being edited, with its neighbours (issue #63). */
    occurrence: occurrenceInView,
    /** The Proof text's runs (textToGlyphs), frozen, cached while the glyphs, the typed text and the glyphs in view stay the same. */
    proofRuns,
    /**
     * The selection as chat context for one message: { label, note, count }, or null when nothing
     * is selected or the person took the chip off.
     */
    selectionContext() {
      if (!s.selection.size || !s.selectionInChat) return null;
      const label = selectionSummary();
      const c = selectionCounts();
      const mName = masterName(s.master);
      const ids = [...s.selection];
      const shown = ids.slice(0, 40).map((id) => `${s.glyph}/${mName}/${id}`);
      const more = ids.length > shown.length ? ` and ${ids.length - shown.length} more (context lists them all)` : '';
      const note = `[Selection when this message was sent] ${label.replace(' selected · ', ' in ')}: ${shown.join(' ')}${more}. "This" and "these" in this message mean this selection. A message with no such note was sent with nothing attached.`;
      return { label, note, count: c.total };
    },
    /**
     * The view as chat context for one message: { note }, or null outside the page (no UI manifest).
     * The chat sends the note only when the view changed since the newest one it sent.
     */
    viewContext() {
      const note = screenNote();
      return note ? { note } : null;
    },
    /**
     * Numbered marks for the canvas: the points open questions ask about, in the shown glyph and
     * master. With one address per choice, mark i is choice i. [{ question, n, x, y }]
     */
    questionMarks() {
      const out = [];
      for (const q of s.questions.values()) {
        if (q.status !== 'open') continue;
        q.at.forEach((a, i) => {
          const r = parseAddress(a);
          if ((r.glyph ?? q.glyph) !== s.glyph) return;
          const m = r.master ? masterById(s.font, r.master)?.id : q.master;
          if (m !== s.master) return;
          const p = findPoint(currentGlyph().layers[m], r.id ?? r.path)?.point;
          if (p) out.push({ question: q.id, n: i + 1, x: p.x, y: p.y });
        });
      }
      return out;
    },
    /**
     * A question as chat context, for a message tagged /$q1: { label, note }, or null.
     * @param {string} id
     */
    questionContext(id) {
      const q = s.questions.get(id);
      if (!q) return null;
      const state = q.status === 'open' ? 'open' : `answered: ${q.answer.text}`;
      const note = `[This message is about ${q.id}, "${q.question}" (${state}). Choices: ${q.choices.map((c, i) => `${i + 1}. ${c}`).join('; ')}${q.variants.length ? `. Variants: ${q.variants.join(', ')}` : ''}${q.at.length ? `. Points: ${q.at.join(' ')}` : ''}.]`;
      return { label: `${q.id} · ${q.question}`, note };
    },
    /**
     * Replace the font with one opened from a file. Clears undo, proposals, sets and selection; the unknown-word queue becomes the project's.
     * @param {any} font
     * keepHandles: the handle counters go on from where they are, so a handle from before the load ($p2)
     * never comes to name another proposal (the Node host's reload of a folder changed on disk).
     * digest: asks for the font's digest, taken by the store worker on the same font (store.js digest), for the saved script's header.
     * @param {{ glyph?: string, unknownWords?: any, skills?: { path: string, text: string }[], keepHandles?: boolean, digest?: (() => Promise<string | null>) | null }} [opts]
     */
    loadFont(font, { glyph, unknownWords = null, skills = [], keepHandles = false, digest = null } = {}) {
      numerals.reset();
      api.loadReferences([]);
      s.font = font;
      ensureGlyphIds(s.font);
      s.words = createWordQueue(unknownWords, { vocab });
      s.projectSkills = [...(skills ?? [])];
      s.skills = skillsFor({ project: s.projectSkills, words: s.words });
      s.glyph = glyph && glyphNamed(font, glyph) ? glyph : Object.keys(font.glyphs)[0];
      s.master = defaultMasterOf(font).id; // the project's saved master, if any, is put in view after the open (src/store/savedView.js)
      s.selection.clear(); s.sets.clear(); s.proposals.clear(); s.exports.clear(); s.questions.clear();
      s.undoStack = []; s.redoStack = []; s.turnUndid = []; s.turnRedid = []; s.turnMoved = []; shared.unseen.fontOpened(); s.preview = null; s.highlight = null; s.lastFind = null; s.recentFinds = []; s.line = null; s.lineText = null; s.occurrence = null; s.proofText = null; s.proofGap = null; s.proofOccurrence = null; s.proofFeatures = { calt: true }; s.featureCode = null; s.selectionInChat = true;
      s.allMasters = settingsOf(font).font.moveInAllMasters;
      if (!keepHandles) s.keptNumbers.clear(); // a reload of the folder is the same project
      if (!keepHandles) shared.resetIds?.(); // handles ($p1, $q1) count from 1, as on a fresh session
      script.restart(digest); // the saved script starts from this font
      s.log.push({ tool: 'open', font: font.familyName });
      emit('font');
    },
    /** The unknown-word queue (src/vocab/queue.js): note(request), add(word), open(), toJSON(). */
    get words() { return s.words; },
    /** The skill set (src/skills/skill.js): list(), get(name), catalog(), match(text), problems. */
    get skills() { return s.skills; },
    /** Hold an export for the person to accept; returns its $p id (shared with edit proposals). */
    holdExport({ caller = 'agent', ...data }) {
      const id = nextId('$p');
      // Who asked: a caller that may not accept may still reject its own (commitTools).
      s.exports.set(id, { id, kind: 'export', caller, ...data });
      s.log.push({ tool: 'export', proposal: id, format: data.format, by: caller });
      emit('proposal');
      return id;
    },
    /**
     * The project's skill files changed (an accepted skill proposal was saved): rebuild the
     * skill set. The chat sees a new signature and sends a fresh catalog with the next message.
     */
    setProjectSkills(files) {
      s.projectSkills = [...files];
      s.skills = skillsFor({ project: s.projectSkills, words: s.words });
      emit('skills');
    },
    /**
     * The session script (src/agent/script.js): scriptBegin() before an act, recordLine(line, { by, before })
     * after it, scriptText() for the whole script. runCommand, the model's tool dispatch and canvas
     * gestures write to it; nothing else needs to.
     */
    scriptBegin: () => script.begin(),
    /** Whether a line runs as one command, which the line of a tool call must (modelTools.js asks before it runs the call). @param {string} line */
    runsAsOne: (line) => runsAsOne(line),
    /** The line of a command call as a record may show it (modelTools.js). @param {string} line */
    lineEcho: (line) => toolLineEcho(line),
    /** Whether the input of a command call holds a lookup, whose words no message may repeat (modelTools.js). @param {any} input */
    holdsLookup: (input) => inputHoldsLookup(JSON.stringify(input) ?? ''),
    /** @param {string | null | undefined} line @param {{ by?: import('../core/policy.js').CallerKind, before?: any, error?: string, stopped?: boolean, step?: 'file', held?: boolean | 'request' }} [opts] */
    recordLine: (line, opts) => {
      // A caller that changes nothing (a CI run) has its acts marked, whoever's spelling the line used: "# by ci"
      // goes before each, so the script says CI ran it and a replay runs it under CI's row again.
      const who = shared.callerNow();
      return script.record(line, changesNothing(who) ? { ...opts, by: who, held: true } : opts);
    },
    /** Refuse one of the designer's own steps to the running caller, for a service that has no caller of its own (proofSamples.js). @param {string} tool @param {string} what @param {string} instead */
    refuseDesignersStep: (tool, what, instead) => refuseDesignersStep(shared.callerNow(), tool, what, instead),
    /** The running call's caller, the chat request it answers and whether it is held for that request's total and whether it is a replayed line, for a line to take before it waits (runCommand). @returns {{ caller: import('../core/policy.js').CallerKind, turn: number | null, hold: boolean, replay: boolean }} */
    whoNow: () => shared.whoNow(),
    /** The caller whose call is running now (asCaller), else the person. @returns {import('../core/policy.js').CallerKind} */
    callerNow: () => shared.callerNow(),
    /** @param {string | null | undefined} line a comment line (# …) @param {number} [at] where it goes; scriptLength() taken earlier @param {any} [before] scriptBegin() taken before the act it stands for */
    noteLine: (line, at, before) => script.note(line, at, before),
    scriptLength: () => script.length,
    /** @param {string} pairs the rest of a "# ids K=…, L=…" line: the ids the next act reuses (runCommand) */
    queueIds: (pairs) => script.queueIds(pairs),
    /** A replayed "# seq" line: the counters the next act's layers start from (runCommand). A layer it names that the font does not have stops the replay, as a failed line does. @param {string} text */
    queueSeq: (text) => {
      script.queueSeq(text);
      for (const [name, layers] of Object.entries(script.seqLine() ?? {})) {
        const g = glyphNamed(s.font, name), has = g ? new Set(everyLayer(g).map(([t]) => t)) : null;
        const odd = Object.keys(layers).find((t) => !has?.has(t));
        if (!g || odd) { script.dropMarks(); throw new Error(`# seq: ${g ? `${name} has no layer ${odd}` : `there is no glyph ${name}`}, so the next act cannot start from the counters it had`); }
      }
    },
    /** A replayed KEEP_MARK: the next act's redraw keeps the corrections of the letters it names (runCommand). */
    queueKeep: () => script.queueKeep(),
    /** A replayed WHOLE_MARK: the next act's redraw reads all that is kept with a letter (runCommand). */
    queueWhole: () => script.queueWhole(),
    dropMarks: () => script.dropMarks(),
    /** A replayed "# by <caller>" line: the next act runs under that caller's row (runCommand); hold: it was held for its request's total, and is again. @param {import('../core/policy.js').CallerKind} [caller] @param {boolean} [hold] */
    queueHeld: (caller, hold) => script.queueHeld(caller, hold),
    /** What the mark before the act about to run says ({ by, hold }), or null; asking spends it (runCommand). */
    takeHeld: () => script.takeHeld(),
    /**
     * The saved script for this session since it began or last opened a font: { text, committed }
     * (committed has no "# request:" lines), or null with no act yet. The store saves it (fileSave.js).
     * @param {{ project?: string | null }} [opts]
     */
    scriptFile: ({ project = null } = {}) => script.file({ registry, project }),
    /** After an act, recorded or not: drop the ids it minted and the ids queued for it (runCommand). */
    spendIds: () => script.spendIds(),
    /** @param {{ by?: 'agent' | 'person' }} [opts] */
    scriptText: (opts) => script.text(opts),
    /**
     * A pane's or button's act, as the model tool `name` with the same input: run, logged as the
     * person's, and written to the script with the line the agent's call would have. Synchronous for
     * a synchronous tool. Use it for anything a model tool can do; recorded() for the person's own steps.
     * @param {string} name @param {any} input
     */
    act(name, input) { return modelTools.act(api, name, input); },
    /**
     * Run a step only the person takes (accept a proposal, answer a question, undo) and write its
     * command line to the script. Returns what fn returns.
     * @template T @param {string} line the command that does the same, such as "accept $p1" @param {() => T} fn @returns {T}
     */
    recorded(line, fn) {
      const before = script.begin();
      let r;
      // A surface refusal ran nothing, so it writes no line (src/surfaces/).
      const failed = (/** @type {any} */ err) => { if (!(err instanceof SurfaceRefusal)) script.record(line, { by: 'person', before, error: String(err?.message ?? err) }); throw err; };
      try { r = fn(); } catch (err) { return failed(err); }
      if (r && typeof (/** @type {any} */ (r)).then === 'function') {
        return /** @type {any} */ (r).then((/** @type {any} */ v) => { script.record(line, { by: 'person', before }); return v; }, failed);
      }
      script.record(line, { by: 'person', before });
      return r;
    },
    /**
     * Run fn as this caller: the caller policy judges the edits it starts as the caller's, and logs them so.
     * The caller holds only while fn runs synchronously, so a line the person types while an agent's tool
     * waits on workers is the person's; a tool that waits takes the caller before it waits and passes it
     * on (apply, restore), as a command line does (runCommand). untilSettled keeps it until fn's promise settles, for
     * the shell and a replay, where nothing else runs meanwhile. The model's tool dispatch runs each call in it.
     * Two calls with untilSettled must not overlap: the later one's restore would undo the earlier one's
     * caller out of order. The shell and replays run one line at a time, so they never do.
     * turn: the chat request the call answers (beginTurn), for a call the chat makes; a call without one
     * belongs to none. hold: a replayed act that was held for what its
     * request had changed, which is held again whatever its size.
     * @template T @param {import('../core/policy.js').CallerKind} caller @param {() => T} fn @param {{ untilSettled?: boolean, turn?: number | null, hold?: boolean, replay?: boolean }} [opts] replay: the call is a line of a saved script being replayed (runCommand) @returns {T}
     */
    asCaller(caller, fn, { untilSettled = false, turn = null, hold = false, replay = false } = {}) {
      const was = s.actor, wasTurn = s.actorTurn, wasHold = s.actorHold, wasReplay = s.actorReplay;
      s.actor = caller; s.actorTurn = turn; s.actorHold = hold; s.actorReplay = replay;
      const done = () => { s.actor = was; s.actorTurn = wasTurn; s.actorHold = wasHold; s.actorReplay = wasReplay; };
      let r;
      try { r = fn(); } catch (err) { done(); throw err; }
      if (untilSettled && r && typeof (/** @type {any} */ (r)).then === 'function') return /** @type {any} */ (r).finally(done);
      done();
      return r;
    },
    /**
     * Run fn as the agent until it settles: a replay of the agent's acts, where nothing else runs meanwhile.
     * @template T @param {() => T} fn @returns {T}
     */
    asAgent(fn) { return api.asCaller('agent', fn, { untilSettled: true }); },
    /**
     * The chat starts answering a request: its number, which each call it makes carries (asCaller), and so do the steps
     * they land. fromCard: a card's message (a question answered, a proposal decided), not one the person typed, so
     * the presence marks of the answer before it stay.
     * @param {{ fromCard?: boolean }} [opts] @returns {number}
     */
    beginTurn: ({ fromCard = false } = {}) => { s.turns++; if (!fromCard || !s.marksFrom) s.marksFrom = s.turns; s.turnRunning = true; emit('turn'); return s.turns; },
    /** The chat's answer to the newest request ended, however it ended: its presence marks fade (src/ui/presence.js). */
    endTurn: () => { if (!s.turnRunning) return; s.turnRunning = false; emit('turn'); },
    /** What the chat's agent has not been told of the changes others made: begin(), tell(), end(kept), reset() (unseen.js). */
    unseen: shared.unseen,
    /**
     * Undo (or redo) one answer's steps for the person, all or none (src/agent/turnSteps.js), each written to the
     * script as its own line: a replay has no chat, so it cannot know which steps an answer made.
     * @param {'undo' | 'redo'} action @param {number} turn
     */
    undoTurn(action, turn) {
      const before = script.begin();
      const r = tools.history(action, { turn });
      // Only the first line is read with the view from before: the rest leave it as the act did.
      plainLines(r).forEach((line, i) => api.recordLine(line, { by: 'person', ...(i ? {} : { before }) }));
      return r;
    },
    /** Tell listeners something changed outside the tools (an export was written). */
    notify(why) { emit(why); },
    /**
     * Add an entry to the session log for work done outside the tools (a file written, a checkpoint).
     * Only the session writes its state (P1), so the file service calls this instead of pushing.
     * @param {Record<string, any>} entry
     */
    record(entry) { s.log.push(entry); },
    /** Hold the point numbers of a font that a checkpoint is made of, so no other point gets one (#1124). @param {any} font */
    keepNumbers(font) { keepNumbers(s, font); },
    /**
     * Close an export or skill proposal the person accepted: drop it, log the entry, and emit 'commit'.
     * @param {string} id
     * @param {Record<string, any>} entry
     */
    settleExport(id, entry) {
      s.exports.delete(id);
      s.log.push(entry);
      emit('commit');
    },
    /**
     * Put the reference records read from an opened project in place, as [file name, parsed JSON]
     * pairs; they count as saved (P1: the store calls this instead of writing the state). A record
     * is taken only if checkRecord passes and its id is its file name, so no id names a path outside
     * references/. Returns the ones refused, each with why.
     * @param {Array<[string, any]>} entries
     * @returns {{ name: string, problem: string }[]}
     */
    loadReferences(entries) {
      const records = new Map();
      const refused = [];
      for (const [name, rec] of entries) {
        let bad;
        try { bad = checkRecord(rec); } catch (err) { bad = [String(/** @type {any} */ (err)?.message ?? err)]; }
        if (bad.length) refused.push({ name, problem: `not a sound reference record: ${bad.slice(0, 3).join('; ')}` });
        else if (rec.id !== name) refused.push({ name, problem: `its id is ${JSON.stringify(rec.id)}, not the file's name ${JSON.stringify(name)}` });
        else records.set(name, rec);
      }
      s.references = records;
      s.referencesRev = 0;
      s.referencesSavedRev = 0;
      return refused;
    },
    /** The reference records as of revision rev are on disk. @param {number} rev */
    referencesSaved(rev) { s.referencesSavedRev = rev; },
    /** The files service (save, open, export), attached by the page or a test. */
    files: null,
    /** Record where the font is saved (project id and folder) without touching history. */
    setProject(project) { s.font = { ...s.font, project }; },
  };
  return api;
}
