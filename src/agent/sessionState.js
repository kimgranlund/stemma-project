// The session's state: one plain object that the tools, the canvas side and the API read and
// write, and the find highlight kept by result-set handle. Split from session.js.

import { settingsOf } from '../core/model.js';
import { vocab } from '../vocab/index.js';
import { createWordQueue } from '../vocab/queue.js';
import { createResultSets } from './resultSets.js';
import { ensureGlyphIds } from '../core/ids.js';
import { skillsFor } from '../skills/index.js';

/**
 * A new session state for a font. Returns { s, highlightSet }: highlightSet(handle) shows a find's
 * result set as the canvas highlight.
 * @param {{ font: any, pool?: any, glyph?: string, master?: string, unknownWords?: any, skills?: { path: string, text: string }[] }} opts
 */
export function createState(opts) {
  const { font, pool = null, glyph, master, unknownWords = null, skills = [] } = opts;
  const s = {
    font,
    pool,
    glyph: glyph ?? Object.keys(font.glyphs)[0],
    master: master ?? font.masters[0].id, // the layer in view: a master id, or 'm1~i1' for an intermediate layer of that master (#251)
    viewNote: null, // one status line when the view fell back from an intermediate layer the glyph in view has no drawing for
    selection: new Set(),
    showZones: false, // draw the master's overshoot zones on the canvas (the Zones pane's switch)
    hidden: [], // the view parts hidden on the canvas (VIEW_PARTS ids in src/core/scenes.js; scene show PART off)
    inspect: null, // the Masters scene's inspector (#65): { compare: master id | null, segments, landmarks }, or null when off
    agentSelection: false,
    images: null, // { get(hash) }: the images an addImage step may place (api.useImages)
    references: new Map(), // reference records by id (referenceTools.js specimen and label), saved as references/<id>.json
    referencesRev: 0, // bumped by each change to a record
    referencesSavedRev: 0, // the revision last written to references/ or read from it
    sets: null, // named result sets ($c1), held by glyph and master id; see resultSets.js
    proposals: new Map(),
    keptNumbers: new Map(), // the counters that the checkpoints made in this session hold, by glyph id and layer (seqFloor.js)
    tickets: new Map(), // $dN: tickets drafted for the person to review and file (see tools.ticket); kept across fonts
    questions: new Map(), // $qN: questions the agent asked the person, with choices (see tools.ask)
    exports: new Map(), // export proposals ($p ids too): files the person accepts; see src/store/files.js
    undoStack: [],
    redoStack: [],
    log: [],
    script: [], // the session script: one CLI line per act, whoever made it, with the view lines before it (script.js)
    turns: 0, // how many requests the chat has sent in this session (docs/design/undo-authors.md)
    marksFrom: 0, // the newest typed request's number: the presence marks show what it and the card messages since changed (src/ui/presence.js)
    turnRunning: false, // true from the chat's beginTurn() to its endTurn(): the presence marks hold while the answer runs (src/ui/presence.js)
    actorTurn: null, // the number of the chat request the running call answers, or null for any other call
    actorHold: false, // true while a replayed act runs that was held for what its request had changed (cli.js, HELD_MARK)
    actorReplay: false, // true while a line of a saved script that is being replayed runs: its "# seq" line counts, and it has no floor without one (cli.js, seqFloor.js)
    turnUndid: [], // steps from before an answer that the agent undid in it: { turn, entry }
    turnRedid: [], // undone steps, not its own, that the agent redid in an answer: { turn, entry }
    turnMoved: [], // every undo and redo the answers made of a step not their own, in order, whoever moves it later: { turn, entry, action } (turnSteps.js)
    actor: null, // who is acting while a tool runs: 'agent' during a model call, else the person
    preview: null, // { glyph: name, data: glyph } while a drag is in progress
    lastFind: null, // { handle, glyphIds, count } of the last find, while its highlight shows
    recentFinds: [], // the last find lines run in the Find pane, newest first (replaced, never mutated); kept with the project (src/store/savedView.js)
    line: null, // glyph names in the edit view's text line; null means the glyph in view and its neighbours in font order
    lineText: null, // the text that spelled the line, when one did: its runs say where a space or a missing character breaks a pair
    occurrence: null, // { index, glyphId }: which entry of the glyphs in view is edited ("nonvon" has three n); null means the glyph's first
    scene: 'letter', // what the canvas shows: one of SCENES (src/core/scenes.js)
    proofText: null, // the Proof scene's text; null means a text made from the glyphs in view
    proofFeatures: { calt: true }, // features the Proof simulates (replaced, never mutated); off shows the text unshaped
    featureCode: null, // the project's features.fea as far as the editor needs it: { path, definesCalt }, set when a project opens
    proofGap: null, // the gap picked in Proof, { index, ids }: an index into the proof text's runs and the pair's glyph ids (#72)
    proofKerning: true, // Proof draws with kerning; off is a view switch that leaves the data alone
    proofOccurrence: null, // the active occurrence of the sample showing in Proof, { sample, index, text } (#86)
    split: null, // the scene in the split half beside the canvas (proof, grid or table), or null with no split
    focus: 'main', // which half the scene buttons change: 'main' or 'split'
    // The screen around the canvas, as the page reports it (canvas.setUi): the UI manifest (src/ui/uiManifest.js),
    // the open left pane (null: closed), the right tab and the canvas tool. All null outside the page.
    ui: { manifest: null, pane: null, tab: null, tool: null },
    selectionInChat: true, // false after the person removes the selection chip from the composer, until the selection changes
    allMasters: settingsOf(font).font.moveInAllMasters, // opt-in mode: canvas gestures edit every master at once
    // Words the vocabulary did not know, with the request each came from. Kept in .stemma/vocab/unknown.json.
    words: unknownWords && typeof unknownWords.add === 'function' ? unknownWords : createWordQueue(unknownWords, { vocab }),
    skills: null, // the built-in skills with the project's own (.stemma/skills/*.md) over them; set below
    projectSkills: [], // the project's skill files as read or last saved: [{ path, text }]
  };
  // Every glyph has a stable id from the start, so result sets and proposals can hold on to it across renames.
  ensureGlyphIds(s.font);
  s.sets = createResultSets(() => s.font);
  // The canvas highlight is the last find's set, printed from the font as it is now (so it follows a rename).
  let highlightHandle = null;
  Object.defineProperty(s, 'highlight', {
    enumerable: true,
    get: () => (highlightHandle ? s.sets.get(highlightHandle)?.ids ?? null : null),
    set: (v) => { if (v != null) throw new Error('highlight is set by find; assign null to clear it'); highlightHandle = null; },
  });
  const highlightSet = (handle) => { highlightHandle = handle; };
  s.projectSkills = [...(skills ?? [])];
  s.skills = skillsFor({ project: s.projectSkills, words: s.words });
  return { s, highlightSet };
}
