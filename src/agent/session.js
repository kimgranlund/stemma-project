// The session: the harness state that the canvas, the agent and the CLI share.
// It holds the font, the current glyph, master and selection, named result
// sets ($c1), open proposals ($p1), the undo history and a log of every step.
//
// Tools (the agent's tool table; each has a CLI spelling in cli.js) live in one
// file per family, and this file composes them over the shared state:
//   readTools.js      read-only and view tools (context, find, inspect, measure, uses, metrics, render, check, describe)
//   outlineTools.js   read-only tools about one glyph's outline: anatomy, cuts, interpolate, landmarks
//   textTools.js      read-only tools about text: kerning, sample
//   editTools.js      tools that change the font (edit, apply, draw)
//   commitTools.js    commit and history: settle proposals, undo and redo
//   systemTools.js    system: show, set and redraw the system spec draw builds from
//   tuneTools.js      recipes, spacing and tune: adjust what is drawn, through edit
//   projectTools.js   project, skill, writeSkill
//   questionTools.js  ask, answer
//   ticketTools.js    ticket
//   viewTools.js      view: what the canvas and the page show (scene, glyph and master in view, selection, modes, panes)
//   canvasSide.js     what the canvas calls while the person edits
//   changes.js        what an edit changes: step addresses, diffs, undo entries, broken components
//   sessionState.js   the state object and the find highlight
//   sessionView.js    what is in view and pointed at, the Proof runs, the live outline
//   sessionApi.js     the API beside the tools: subscribe, loadFont, contexts for the chat, exports
//   script.js         the session script: every caller's acts as CLI lines, with the view lines they read
//
// apply attaches an L2 treatment (inkTrap) as live data on each layer; the
// canvas, render and check read the live outline (session.live). Treatments
// are found on the ink outline (the union of the paths), so corners where
// overlapping strokes cross can carry a trap too.
//
// edit applies directly as one undo step labelled with its why, unless the caller
// policy holds it (src/core/policy.js: the agent's edit past its reviewThreshold of 20
// glyphs, or with an operation listed in alwaysPropose; the person's never), or the
// caller asks to propose. An edit that tags anatomy (tagEndings)
// is always a proposal that only the person accepts: the agent infers tags and the
// designer confirms them once per glyph. A proposal shows on the canvas
// as a ghost until commit accepts it. Committed coordinates are rounded to the
// font's rounding grid when rounding is on; only points the edit moved or added
// are rounded, so off-grid points it did not touch stay where they were.
// Canvas drags go through the same operations via preview() and commitSteps().

export { approvedCollection, collectionKey, collectionProvider } from './collectionApprovals.js';
import { createUnseen } from './unseen.js';
import { CALLER_KINDS } from '../core/policy.js';
import { parseAddress, masterById, targetSpelling, settingsOf, roundChangedLayers, isInkAddress } from '../core/model.js';
import { parseSelector, selectorOptions } from '../select/selector.js';
import { vocab } from '../vocab/index.js';
import { readTools } from './readTools.js';
import { outlineTools } from './outlineTools.js';
import { textTools } from './textTools.js';
import { editTools } from './editTools.js';
import { commitTools } from './commitTools.js';
import { tuneTools } from './tuneTools.js';
import { projectTools } from './projectTools.js';
import { questionTools } from './questionTools.js';
import { ticketTools } from './ticketTools.js';
import { viewTools } from './viewTools.js';
import { lookupTools } from './lookupTools.js';
import { referenceTools } from './referenceTools.js';
import { systemTools } from './systemTools.js';
import { lineTools } from './lineTools.js';
import { canvasSide } from './canvasSide.js';
import { changeHelpers } from './changes.js';
import { createState } from './sessionState.js';
import { viewHelpers } from './sessionView.js';
import { screenHelpers } from './screenView.js';
import { sessionApi } from './sessionApi.js';
import { scriptRecorder } from './script.js';
import { createModelTools } from '../tools/modelTools.js';
import { registry } from '../kernel/index.js';
import { refusal } from '../surfaces/index.js';
import { SurfaceRefusal } from '../core/registry.js';

/** The model tools, for the needs each session tool declares (src/surfaces/). */
const MODEL_TOOLS = createModelTools(registry);

/**
 * @param {{ font?: any, pool?: any, glyph?: string, master?: string, unknownWords?: any, skills?: { path: string, text: string }[], toolNeeds?: Record<string, string[]> }} [opts]
 *   toolNeeds: needs that stand in for what the tools declare, so a test can show a refusal while no tool declares one
 */
export function createSession({ font, pool = null, glyph, master, unknownWords = null, skills = [], toolNeeds = {} } = {}) {
  const { s, highlightSet } = createState({ font, pool, glyph, master, unknownWords, skills });
  const listeners = new Set();
  const emit = (why) => { dropStaleProofGap(); for (const fn of listeners) fn(why); };
  // A layer target as an address spells it: the master's name, with '~i1' kept for an intermediate layer (s/Light~i1/n4).
  const masterName = (id) => targetSpelling(s.font, id);
  const view = viewHelpers(s, { masterName });
  const { screenNow, screenManifest, screenNote } = screenHelpers(s);
  const { currentGlyph, glyphsInView, occurrenceInView, referents, proofRuns, proofGapNow, dropStaleProofGap, keepMasterInView, designspaceContext, ensureView, liveOf, inkOf, inferredEndings, viewIdEpoch, pruneSelection } = view;

  // ---------------------------------------------------------------- helpers

  /** Parse a selector; a word the vocabulary does not know is queued before the error goes back. */
  function parseQueued(selector, source) {
    try { return parseSelector(selector, selectorOptions(s.font)); }
    catch (err) {
      if (err?.unknownWord) {
        const { leftover } = vocab.scan(err.unknownWord);
        for (const w of leftover.length ? leftover : [err.unknownWord]) s.words.add(w, { source });
      }
      throw err;
    }
  }

  /** Apply the font's rounding setting to a glyph about to be committed. */
  function finish(before, after) {
    const { rounding } = settingsOf(s.font).font;
    return rounding.enabled ? roundChangedLayers(before, after, rounding.grid) : after;
  }

  /** Expand a $set handle or an id list into local ids for one glyph and master. */
  function resolveIds(ref, glyphName = s.glyph, masterId = s.master) {
    if (typeof ref === 'string' && ref.startsWith('$')) {
      const set = s.sets.get(ref);
      if (!set) throw new Error(`No result set ${ref}. Sets: ${[...s.sets.keys()].join(', ') || 'none yet'}`);
      ref = set.ids;
    }
    if (ref === undefined || ref === '@selection') return [...s.selection];
    if (typeof ref === 'string') ref = [ref];
    const mName = masterName(masterId);
    // A junction (path "ink") is no point of the layer, so no op can take it.
    return ref
      .filter((addr) => !isInkAddress(addr))
      .map(parseAddress)
      .filter((a) => (a.glyph == null || a.glyph === glyphName) && (a.master == null || a.master === '*' || a.master === mName || a.master === masterId))
      .map((a) => a.id ?? a.path);
  }

  const script = scriptRecorder(s, { masterName });
  const { normalizeSteps, stepMasters, diffGlyphs, kerningPreview, notingMasters, applyGlyphChanges, newlyBrokenComponents, componentRefusal, metaDiff, metaStale, staleReads, ownValuesChanged, fieldRecord } = changeHelpers(s, { masterName, mintId: script.mint, useOps: script.useOps });

  /**
   * Run a worker job until its answer is for the font as it is now: a job carries the font
   * revision it read, and an edit that lands while it runs makes it run again (P6).
   * @param {() => Promise<{ rev: number }>} run
   * @param {string} what what the job does, for the error
   */
  async function whileCurrent(run, what) {
    for (let i = 0; i < 3; i++) {
      const r = await run();
      if (r.rev === (s.font.rev ?? 0)) return r;
    }
    throw new Error(`${what}: the font changed three times while it ran. Run it again once edits settle.`);
  }

  function summarizeWarnings(warnings) {
    const seen = new Set();
    return warnings.filter((w) => {
      // A signal to edit, which says what it means (hatchWarnings); on its own it says nothing a person can use.
      if (w.code === 'hatchBaked') return false;
      const key = `${w.code}|${w.message}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  // ---------------------------------------------------------------- tools

  const counters = { $c: 0, $p: 0, $q: 0 };
  const nextId = (prefix) => `${prefix}${++counters[prefix]}`;
  /** Give back the number just taken, for an act that is stopped before anything holds it. */
  const dropId = (/** @type {keyof typeof counters} */ prefix) => { counters[prefix]--; };
  /** A font opened: handles count from 1 again, as on the fresh session a saved script replays on. */
  const resetIds = () => { for (const k of Object.keys(counters)) counters[/** @type {keyof typeof counters} */ (k)] = 0; };
  const unseen = createUnseen({ font: () => s.font });
  /**
   * A step landed or moved. Beside the list for the chat's agent, what an answer moves that is not its own is kept for
   * the presence marks and the line under it (turnSteps.js); its own steps carry its number themselves.
   * @type {typeof unseen.moved}
   */
  const stepMoved = (step, action, own) => {
    const turn = s.actorTurn;
    if (own && turn != null && /** @type {{ turn?: number }} */ (step).turn !== turn) s.turnMoved.push({ turn, entry: step, action });
    unseen.moved(step, action, own);
  };
  // What the tool families and the canvas side share. tools and api are set below.
  const shared = {
    whileCurrent, occurrenceInView, notingMasters, applyGlyphChanges, componentRefusal, currentGlyph, designspaceContext, diffGlyphs, emit, ensureView, finish, glyphsInView, viewIdEpoch, highlightSet, proofRuns, proofGapNow, inferredEndings, inkOf, keepMasterInView, kerningPreview, liveOf, masterName, metaDiff, metaStale, staleReads, ownValuesChanged, fieldRecord, newlyBrokenComponents, normalizeSteps, parseQueued, pruneSelection, referents, resolveIds, s, stepMasters, summarizeWarnings,
    screenNow, screenManifest, screenNote,
    script,
    // The caller whose call is running now (sessionApi asCaller), else the person. A value that is no
    // caller kind is read as the agent, the stricter row, so a mistake fails closed.
    callerNow: () => (s.actor == null ? 'person' : CALLER_KINDS.includes(s.actor) ? s.actor : 'agent'),
    // Who the running call is: its caller, the chat request it answers when the chat makes it, and whether it is a
    // replayed act to hold for its request's total. A tool that waits takes them before it waits and hands them to
    // edit, so none is another call's.
    whoNow: () => ({ caller: shared.callerNow(), turn: /** @type {number | null} */ (s.actorTurn), hold: /** @type {boolean} */ (s.actorHold), replay: !!s.actorReplay }),
    // What an undo step says of its author: by, the caller that made the edit; acceptedBy, the one that accepted it,
    // for a proposal that waited; turn, the chat request whose call landed it.
    stepAuthor: (by, { acceptedBy = null, turn = null } = {}) => ({ by, ...(acceptedBy ? { acceptedBy } : {}), ...(turn != null ? { turn } : {}) }),
    // What the chat's agent has not been told of the changes others made (unseen.js).
    unseen: { ...unseen, moved: stepMoved },
    // A session to try something in (explain), made here so that the command line never imports this file.
    scratch: (/** @type {any} */ opts) => createSession(opts),
    nextId, dropId, resetIds, tools: null, api: null, toolRefusal: /** @type {any} */ (null), toolNeeds: /** @type {Record<string, string[]>} */ ({}),
  };
  const families = { ...readTools(shared), ...outlineTools(shared), ...textTools(shared), ...editTools(shared), ...commitTools(shared), ...tuneTools(shared), ...projectTools(shared), ...questionTools(shared), ...ticketTools(shared), ...viewTools(shared), ...referenceTools(shared), ...lookupTools(shared), ...systemTools(shared), ...lineTools(shared) };
  // A tool that declares needs asks the surface each time it is called, whoever calls it (a command line
  // under any spelling, a pane, the agent, a replay), and is refused before it runs (src/surfaces/).
  // toolRefusal(names) asks the same question up front, so an act that runs several tools (a pipeline,
  // a pane through the files service) is refused whole before any of them runs.
  /** @param {string} name @returns {string[] | Error} */
  const needsOf = (name) => {
    // A malformed need (which the lint check surface-needs refuses) fails each call of that tool, not the session's start.
    try { return Object.hasOwn(toolNeeds, name) ? toolNeeds[name] : MODEL_TOOLS.needs(name); } catch (err) { return /** @type {Error} */ (err); }
  };
  /**
   * Why the surface cannot run any of these tools, or null: the first that it cannot serve.
   * @param {string | readonly string[]} names @returns {SurfaceRefusal | null}
   */
  const toolRefusal = (names) => {
    for (const name of typeof names === 'string' ? [names] : names) {
      const needs = needsOf(name);
      if (!Array.isArray(needs)) throw needs;
      const no = refusal(needs);
      if (no) return new SurfaceRefusal(name, no.problem, no.missing);
    }
    return null;
  };
  const gated = (/** @type {string} */ name, /** @type {any} */ fn) => {
    const needs = needsOf(name);
    if (Array.isArray(needs) && !needs.length || typeof fn !== 'function') return fn;
    // An asynchronous tool answers a refusal as a rejected promise, as it answers any other failure.
    const async = fn.constructor?.name === 'AsyncFunction';
    return (/** @type {any[]} */ ...args) => {
      const no = toolRefusal(name);
      if (no) { if (async) return Promise.reject(no); throw no; }
      return fn(...args);
    };
  };
  const tools = Object.fromEntries(['context', 'find', 'inspect', 'measure', 'metrics', 'uses', 'spacing', 'kerning', 'interpolate', 'landmarks', 'anatomy', 'edit', 'apply', 'cuts', 'tune', 'recipes', 'draw', 'render', 'check', 'commit', 'history', 'project', 'derive', 'sample', 'skill', 'writeSkill', 'ask', 'answer', 'describe', 'view', 'words', 'reference', 'ticket', 'system', 'lookupReference', 'command'].map((name) => [name, gated(name, families[name])]));
  shared.tools = tools;
  shared.toolRefusal = toolRefusal;
  shared.toolNeeds = toolNeeds;



  // ---------------------------------------------------------------- canvas side and API

  const canvas = canvasSide(shared);
  const api = sessionApi(shared, { listeners, canvas, selectionSummary: view.selectionSummary, selectionCounts: view.selectionCounts });
  shared.api = api;
  return api;
}
