// The session script: one CLI line per act, whoever made it (the agent's tool calls, a command
// typed in the chat, the CLI box or ⌘K, a pane's button, a canvas gesture), so a session
// replays through runCommand on a fresh session (docs/design/agent-tool-api.md, "One script for
// every caller"). Before each act the script writes the view lines that act depends on (scene,
// split, glyph and master in view, the all-masters mode, the selection), whenever the view
// changed since the last line: a view change is not an act, but the next act reads it. An act that
// created glyphs is written after a "# ids K=…, L=…" line naming the ids it minted, so a replay
// gives each glyph the id it had live (docs/design/foundation-gaps.md, "Deterministic ids").
//
//   const rec = scriptRecorder(s, { masterName });
//   const before = rec.begin();            // before the act runs
//   rec.record('find all / all >> corner', { by: 'agent', before });
//   rec.text()                             // the script, one line each, view lines included
//   rec.mint(name, taken)                  // a created glyph's id: a queued one, else a new ULID
//   rec.queueIds('K=01JF…, L=01JF…')       // replay: the ids the next act reuses
//   rec.record(line, { by: 'agent', held: true })  // an act the caller policy held: "# by agent" (or mcp, web) goes before it;
//                                          // held: 'request' writes "# held for its request" instead: held for what its request had changed;
//                                          // every act of a CI run is marked so too ("# by ci"), failed ones included
//   rec.queueHeld(); rec.takeHeld()        // replay: the next act runs under the agent's row
//   rec.useOps(['moveNodes'])              // ops an act ran, for the saved file's "# ops" line
//   rec.restart()                          // another font opened: the saved file starts here
//   await rec.file({ registry, project })  // the saved file: header and the acts since restart

import { settingsOf } from '../core/model.js';
import { ulid } from '../core/ids.js';
import { quoteWord, spellSeparators, unquote, LINE_END } from '../core/words.js';
import { listWord } from '../tools/modelTools.js';
import { modelDigest } from '../core/digest.js';
import { scriptHeader, HELD_MARK, KEEP_MARK, WHOLE_MARK, readSeqLine } from './scriptFile.js';
import { committedLine } from './scriptCommitted.js';

/** A line as one line: an act's text (a why the model wrote) can hold a newline, and a replay must never run what follows it. In quotes U+2028 and U+2029 keep their value, by their code. @param {string} line */
const oneLine = (line) => line.replace(/"[^"]*"|'[^']*'/g, spellSeparators).replace(/\s*[\r\n\u2028\u2029]+\s*/g, ' ');

/**
 * The digest of the font a saved file starts from, without its project record (folder and manifest,
 * which a save fills in); null for a font that is not plain JSON, so a save never fails on it.
 * @param {any} font @returns {Promise<string | null>}
 */
const digestOf = (font) => {
  // modelDigest refuses a value JSON cannot hold before it hashes, so the refusal can come at once.
  try { return modelDigest({ ...font, project: null }).catch(() => null); } catch { return Promise.resolve(null); }
};

/**
 * The digest of a font as it is now, taken only when it is first asked for (a saved file's header),
 * so opening a font runs no font-wide pass (docs/design/opening-compiled-fonts.md, decision of 16
 * December 2026). Records are never changed in place (rule P4) except by a glyph-id fill, so the font
 * object is kept with its glyph ids as they are now, and a glyph whose id was filled since is digested
 * with the id it had: the digest is the one an eager pass would have taken.
 * @param {any} font @returns {() => Promise<string | null>}
 */
export function digestLater(font) {
  const glyphs = font?.glyphs && typeof font.glyphs === 'object' ? Object.entries(font.glyphs) : null;
  const ids = glyphs?.map(([, g]) => g?.id);
  /** @type {Promise<string | null> | null} */
  let taken = null;
  return () => {
    if (taken) return taken;
    if (!glyphs || glyphs.every(([, g], i) => g?.id === ids?.[i])) return (taken = digestOf(font));
    const asWas = Object.fromEntries(glyphs.map(([n, g], i) => [n, g?.id === ids?.[i] ? g : { ...g, id: ids?.[i] }]));
    return (taken = digestOf({ ...font, glyphs: asWas }));
  };
}

/** One "name=ULID" piece of a "# ids" line: the name runs up to the last "=", and the ULID is Crockford base 32. */
const ID_PAIR = /^(.+)=\s*([0-9A-HJKMNP-TV-Z]{26})\s*$/i;

/** A glyph's name in a "# ids" line: as it is, or in quotes with its line ends by their code when it holds any. @param {string} name */
const idName = (name) => (LINE_END.test(name) ? quoteWord(name) : name);
/** idName read back: quotes are taken off only where they were put on, since a name may have its own. @param {string} text */
const nameOfId = (text) => (LINE_END.test(unquote(text)) ? unquote(text) : text);

/** @typedef {{ line: string, by: import('../core/policy.js').CallerKind | 'view', error?: string, stopped?: boolean, step?: 'file' }} ScriptEntry */

/** An entry that did not run as the script's comment says it: a failed act, or an edit stopped before it ran, which a replay skips. @param {ScriptEntry} e */
const notRun = (e) => (e.stopped ? `# not run (${e.by}, unseen change): ${e.line}` : `# failed (${e.by}): ${e.line}`);

/**
 * @param {any} s the session state (sessionState.js)
 * @param {{ masterName: (id: string) => string }} helpers
 */
export function scriptRecorder(s, { masterName }) {
  /** The view as the script last left it; null until the first line, so that line writes it whole. */
  let seen = null;
  /** Ids minted since the last line, [name, id], for that act's "# ids" line. */
  let minted = [];
  /** On replay, the ids a "# ids" line named, by glyph name, for the act after it. */
  const queued = new Map();
  /** On replay, a "# by <caller>" line was read: the next act runs under that caller's row of the caller policy; hold: HELD_MARK was. */
  /** @type {{ by: import('../core/policy.js').CallerKind, hold: boolean } | null} */
  let heldNext = null;
  /** The counters this act's layers started from where a floor stood above them, or an accept was refused for them (#1034): by glyph name, then layer, for its "# seq" line. @type {Record<string, Record<string, number>>} */
  let seqNoted = {};
  /** On replay, what a "# seq" line gave for the act after it, by glyph name and layer; null without one. @type {Record<string, Record<string, number>> | null} */
  let seqQueued = null;
  /** This act's redraw met a letter edited by hand that it was given by name, for KEEP_MARK before it; on replay, KEEP_MARK was read for the act after it. */
  let keepNoted = false, keepQueued = false;
  /** The same for WHOLE_MARK: this act's redraw met a letter it reads otherwise than older scripts did; on replay, the mark was read. */
  let wholeNoted = false, wholeQueued = false;
  /** Where the saved file starts: the script's length when the session began or last opened a font. */
  let startAt = s.script.length;
  /** The digest of the font it starts from, as it was when it started (digestLater). */
  let from = digestLater(s.font);
  /** The ops acts ran since then, for the saved file's "# ops" line. */
  let used = new Set();
  /** Bumped by restart(): an act that began before it opened the font, so its line ends the old chain. */
  let epoch = 0;

  /** What a fresh session on this font starts with for the all-masters mode (the font's own setting). */
  const defaultAllMasters = () => !!settingsOf(s.font).font.moveInAllMasters;

  /** The parts of the view a later act reads, as the script spells them, and the chain it was read in. */
  function viewNow() {
    return {
      epoch,
      scene: s.scene,
      split: s.split ?? null,
      focus: s.focus ?? 'main',
      glyph: s.glyph,
      master: masterName(s.master),
      allMasters: !!s.allMasters,
      selection: s.selection.size ? listWord([...s.selection]) : '',
    };
  }

  /**
   * The lines that turn the view `from` into `to`, in the order replay needs them: the split and
   * scene first (a scene can change the glyph in view), then glyph and master (each clears the
   * selection), then the mode, then the selection.
   */
  function viewLines(from, to) {
    const out = [];
    // A fresh session shows the letter scene, no split and nothing selected, so the first line only names the glyph and master.
    from ??= { scene: 'letter', split: null, focus: 'main', glyph: null, master: null, allMasters: defaultAllMasters(), selection: '' };
    if (from.split !== to.split) out.push(to.split ? `scene split ${to.split}` : 'scene split off');
    // Closing a split puts the focus back on main; changing the split's scene keeps the focus where it was.
    const focus = to.split ? from.focus : 'main';
    if (from.scene !== to.scene) {
      if (focus !== 'main') out.push('scene focus main');
      out.push(`scene ${to.scene}`);
      if (to.focus !== 'main') out.push(`scene focus ${to.focus}`);
    } else if (focus !== to.focus) out.push(`scene focus ${to.focus}`);
    const glyphMoved = from.glyph !== to.glyph;
    if (glyphMoved) out.push(`glyph ${quoteWord(to.glyph)}`);
    const masterMoved = from.master !== to.master;
    if (masterMoved) out.push(`master ${quoteWord(to.master)}`);
    if (from.allMasters !== to.allMasters) out.push(`masters ${to.allMasters ? 'all' : 'current'}`);
    const cleared = glyphMoved || masterMoved; // switching glyph or master empties the selection
    const had = cleared ? '' : from.selection;
    if (had !== to.selection) out.push(to.selection ? `select --ids ${to.selection}` : 'select --none');
    return out;
  }

  return {
    /** Call before an act runs: the view it starts from. */
    begin() { return viewNow(); },
    /**
     * Write one act. before: what begin() returned before it ran (default: the view now). An act
     * that failed is written as a comment, so the script stays honest and still replays.
     * @param {string | null | undefined} line
     * step: 'file' for an act on the project store (save, checkpoint, restore…), which the saved file
     * writes as a comment, since a replay has no store to act on.
     * held: an agent act the caller policy held without being asked to propose. A "# by agent" line goes
     * right before it, so a replay, which runs as the person, runs it under the agent's row and holds it
     * again for the accept the script goes on to (src/core/policy.js). Every act of a caller that changes
     * nothing (ci) is marked the same way, so the script says who ran it and a replay refuses what was refused.
     * 'request': held for what its chat request had changed before it, which a replay cannot count, so the mark says so.
     * @param {{ by?: import('../core/policy.js').CallerKind, before?: ReturnType<typeof viewNow>, error?: string, stopped?: boolean, step?: 'file', held?: boolean | 'request' }} [opts]
     */
    record(line, { by = 'person', before = viewNow(), error, stopped, step, held = false } = {}) {
      // The ids belong to this act; whatever a replay queued for it is spent either way, even when
      // the act has no line (a tool that writes none).
      const ids = minted, seq = seqNoted, keeps = keepNoted, whole = wholeNoted;
      minted = [];
      queued.clear();
      seqNoted = {}; seqQueued = null; keepNoted = false; keepQueued = false; wholeNoted = false; wholeQueued = false;
      if (!line) return;
      line = oneLine(line);
      const idsLine = ids.length ? { line: oneLine(`# ids ${ids.map(([name, id]) => `${idName(name)}=${id}`).join(', ')}`), by } : null;
      const seqLine = Object.keys(seq).length ? { line: oneLine(`# seq ${JSON.stringify(seq)}`), by } : null;
      const redrawLines = [...(keeps ? [KEEP_MARK] : []), ...(whole ? [WHOLE_MARK] : [])].map((l) => ({ line: l, by }));
      const mark = held === 'request' ? HELD_MARK : `# by ${by}`;
      // An edit stopped before it ran made nothing, so it has no ids for the next act to take.
      if (stopped) { s.script.push({ line, by, error, stopped }); return; }
      // A failed act that still created a glyph keeps its ids, so the replayed failure mints the same.
      // A marked act that failed (a CI run's refused edit) keeps its mark, so a replay refuses it again.
      if (error) { if (idsLine) s.script.push(idsLine); if (seqLine) s.script.push({ ...seqLine, ofFailed: true }); s.script.push(...redrawLines.map((l) => ({ ...l, ofFailed: true }))); if (held) s.script.push({ line: mark, by }); s.script.push({ line, by, error }); return; }
      for (const v of viewLines(seen, before)) s.script.push({ line: v, by: 'view' });
      if (idsLine) s.script.push(idsLine);
      if (seqLine) s.script.push(seqLine);
      s.script.push(...redrawLines);
      if (held) s.script.push({ line: mark, by });
      // Which choice an answer took, read from the log: its line may name it by words the committed copy leaves out.
      const answered = /^answer\b/i.test(line) ? s.log.findLast((/** @type {any} */ e) => e.tool === 'answer') : null;
      s.script.push({ line, by, ...(step ? { step } : {}), ...(answered ? { answered: { choice: answered.choice } } : {}) });
      // An act that opened a font (open, new, save --as) belongs to the chain it began in: the new one starts after it.
      if (before.epoch !== epoch) { startAt = s.script.length; seen = null; return; }
      // Replaying the act leaves the replaying session where this one is now.
      seen = viewNow();
    },
    /**
     * A comment line, such as the image a request carried ("# image sha256:…"): no view lines, since it changes nothing.
     * at: where in the script it goes (default the end), such as ahead of the acts of the request it came with.
     * before: begin() taken before the act the note stands for, when it is one (a step that is not replayed).
     * @param {string | null | undefined} line @param {number} [at] @param {ReturnType<typeof viewNow>} [before]
     */
    note(line, at = s.script.length, before) {
      if (!line) return;
      line = oneLine(line);
      s.script.splice(at, 0, { line: line.startsWith('#') ? line : `# ${line}`, by: 'person' });
      // A note put before the saved file's start (a request made before a font opened), or the note of
      // an act that opened the font (before: begin() taken before it ran), stays out of the new file.
      if (at < startAt || (before && before.epoch !== epoch && at <= startAt)) startAt += 1;
    },
    /**
     * The id for a glyph an edit created: the one a replayed "# ids" line queued for its name, unless
     * taken already holds it, else a new ULID. Either way the next line's "# ids" names it.
     * @param {string} name @param {Set<string>} taken the ids the font's glyphs hold
     */
    mint(name, taken) {
      let id = queued.get(name);
      queued.delete(name);
      if (!id || taken.has(id)) id = ulid();
      minted.push([name, id]);
      return id;
    },
    /**
     * Replay: the pairs of a "# ids" line (the text after "# ids"), for the act that follows it. A
     * new line replaces what an earlier one queued.
     * @param {string} pairs
     */
    queueIds(pairs) {
      queued.clear();
      // Pairs are split on commas; a piece with no "=ULID" is part of a name that holds a comma, and a
      // piece whose id is no ULID is dropped without taking its neighbours with it.
      let name = '';
      for (const piece of pairs.split(',')) {
        const m = piece.match(ID_PAIR);
        if (m) { queued.set(nameOfId((name + m[1]).trim()), m[2].toUpperCase()); name = ''; }
        else if (piece.includes('=')) name = '';
        else name += `${piece},`;
      }
    },
    /** @param {Iterable<string>} names ops an act ran (an edit's steps), for the saved file's "# ops" line */
    useOps(names) { for (const n of names) if (n) used.add(n); },
    /**
     * Another font opened: the saved file starts at the next line, from that font, and the next act
     * writes its view lines whole, as on a fresh session. digest: asks for the font's digest taken elsewhere
     * (the store worker, store.js digest), so this font-wide pass stays off the page's main thread;
     * without it, or when it comes back null or fails, the digest is taken here, of the font opened,
     * and only when a saved file first needs it (digestLater).
     * @param {(() => Promise<string | null>) | null} [digest]
     */
    restart(digest = null) {
      const later = digestLater(s.font);
      if (digest) {
        // Asked for only when from() is first called: a worker that answers null or fails then
        // leaves the font-wide digest to that saved file, as when none was given.
        let given = null;
        from = () => (given ??= digest().then((d) => d ?? later(), () => later()));
      } else from = later;
      startAt = s.script.length; used = new Set(); seen = null; minted = []; queued.clear(); heldNext = null; epoch++;
      seqNoted = {}; seqQueued = null; keepNoted = false; keepQueued = false; wholeNoted = false; wholeQueued = false;
    },
    /** Replay: a "# by <caller>" line was read, so the next act runs under that caller's row; hold: HELD_MARK was read, so it is held too. @param {import('../core/policy.js').CallerKind} [caller] @param {boolean} [hold] */
    queueHeld(caller = 'agent', hold = false) { heldNext = { by: caller, hold }; },
    /** Replay: what the mark before the act about to run says, or null; asking spends it. */
    takeHeld() { const h = heldNext; heldNext = null; return h; },
    /**
     * The saved file (docs/design/foundation-gaps.md, "Saved, versioned scripts"): the header, then
     * every line since the session began or last opened a font. committed: the same for the copy git
     * keeps, without what only says what the person typed (scriptCommitted.js).
     * Null when no act has been written since.
     * @param {{ registry: Parameters<typeof scriptHeader>[0]['registry'], project?: string | null }} opts
     * @returns {Promise<{ text: string, committed: string } | null>}
     */
    async file({ registry, project = null }) {
      const entries = s.script.slice(startAt);
      if (!entries.some((e) => e.by !== 'view' && !e.line.startsWith('#'))) return null;
      // Each copy's header names the format its own lines need: the committed one leaves out a "# seq" line that went with a failed act.
      const start = await from(), head = (/** @type {string[]} */ lines) => scriptHeader({ registry, used: [...used], project, from: start, lines });
      const lines = entries.map((e) => (e.error ? notRun(e) : e.step === 'file' ? `# ${e.line} (a project file step, not replayed)` : e.line));
      const text = [head(entries.map((e) => e.line)), ...lines].join('\n') + '\n';
      const kept = entries.map(committedLine).filter((l) => l !== null);
      const committed = [head(kept), ...kept].join('\n') + '\n';
      return { text, committed };
    },
    /** After an act that recorded no line (a replay, a step that is not replayed): its ids are spent. */
    spendIds() { minted = []; queued.clear(); seqNoted = {}; seqQueued = null; keepNoted = false; keepQueued = false; wholeNoted = false; wholeQueued = false; },
    /** An act read a floor above this layer's counter, or an accept was refused for it: the counter it started from, for the act's "# seq" line. The last run counts. @param {string} glyph its name before the act @param {string} target @param {number} start */
    noteSeq(glyph, target, start) { (seqNoted[glyph] ??= {})[target] = start; },
    /** Replay: the text after "# seq", for the act that follows it. @param {string} text */
    queueSeq(text) { seqQueued = readSeqLine(text); },
    /** The act's redraw was given a letter edited by hand by name, without --fresh. */
    noteKeep() { keepNoted = true; },
    /** Replay: KEEP_MARK was read, for the act that follows it. */
    queueKeep() { keepQueued = true; },
    /** Whether KEEP_MARK stood before the act that is running. */
    keeps() { return keepQueued; },
    /** The act's redraw met a letter that WHOLE_MARK is for. */
    noteWhole() { wholeNoted = true; },
    /** Replay: WHOLE_MARK was read, for the act that follows it. */
    queueWhole() { wholeQueued = true; },
    /** Whether WHOLE_MARK stood before the act that is running. */
    readsWhole() { return wholeQueued; },
    /** Replay: a comment that is no mark stands between the "# seq" line, KEEP_MARK or WHOLE_MARK and an act (a failed act the shell does not run again), so it ends them. */
    dropMarks() { seqQueued = null; keepQueued = false; wholeQueued = false; },
    /** What a "# seq" line gave the act that is running, by glyph name and layer, or null. */
    seqLine() { return seqQueued; },
    /** How many entries the script holds: a place to put a note later. */
    get length() { return s.script.length; },
    /**
     * The script as text. by: only one caller's acts (their view lines stay, since the acts read them).
     * @param {{ by?: 'agent' | 'person' }} [opts]
     */
    text({ by } = {}) {
      return s.script
        .filter((e) => !by || e.by === by || e.by === 'view')
        .map((e) => (e.error ? notRun(e) : e.line))
        .join('\n');
    },
  };
}
