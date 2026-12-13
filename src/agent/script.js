// The session script: one CLI line per act, whoever made it (the agent's tool calls, a command
// typed in the chat, the CLI box or ⌘K, a pane's button, a canvas gesture), so a session
// replays through runCommand on a fresh session (docs/design/agent-tool-api.md, "One script for
// every caller"). Before each act the script writes the view lines that act depends on (scene,
// split, glyph and master in view, the all-masters mode, the selection), whenever the view
// changed since the last line: a view change is not an act, but the next act reads it.
//
//   const rec = scriptRecorder(s, { masterName });
//   const before = rec.begin();            // before the act runs
//   rec.record('find all / all >> corner', { by: 'agent', before });
//   rec.text()                             // the script, one line each, view lines included

import { settingsOf } from '../core/model.js';

/** @typedef {{ line: string, by: 'agent' | 'person' | 'view', error?: string }} ScriptEntry */

/**
 * @param {any} s the session state (sessionState.js)
 * @param {{ masterName: (id: string) => string }} helpers
 */
export function scriptRecorder(s, { masterName }) {
  /** The view as the script last left it; null until the first line, so that line writes it whole. */
  let seen = null;

  /** What a fresh session on this font starts with for the all-masters mode (the font's own setting). */
  const defaultAllMasters = () => !!settingsOf(s.font).font.moveInAllMasters;

  /** The parts of the view a later act reads, as the script spells them. */
  function viewNow() {
    return {
      scene: s.scene,
      split: s.split ?? null,
      focus: s.focus ?? 'main',
      glyph: s.glyph,
      master: masterName(s.master),
      allMasters: !!s.allMasters,
      selection: [...s.selection].join(','),
    };
  }

  /**
   * The lines that turn the view `from` into `to`, in the order replay needs them: the split and
   * scene first (a scene can change the glyph in view), then glyph and master (each clears the
   * selection), then the mode, then the selection.
   */
  function viewLines(from, to) {
    const out = [];
    const quote = (x) => (/[\s"']/.test(x) ? `"${x}"` : x);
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
    if (glyphMoved) out.push(`glyph ${quote(to.glyph)}`);
    const masterMoved = from.master !== to.master;
    if (masterMoved) out.push(`master ${quote(to.master)}`);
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
     * @param {{ by?: 'agent' | 'person', before?: ReturnType<typeof viewNow>, error?: string }} [opts]
     */
    record(line, { by = 'person', before = viewNow(), error } = {}) {
      if (!line) return;
      if (error) { s.script.push({ line, by, error }); return; }
      for (const v of viewLines(seen, before)) s.script.push({ line: v, by: 'view' });
      s.script.push({ line, by });
      // Replaying the act leaves the replaying session where this one is now.
      seen = viewNow();
    },
    /**
     * A comment line, such as the image a request carried ("# image sha256:…"): no view lines, since it changes nothing.
     * at: where in the script it goes (default the end), such as ahead of the acts of the request it came with.
     * @param {string | null | undefined} line @param {number} [at]
     */
    note(line, at = s.script.length) { if (line) s.script.splice(at, 0, { line: line.startsWith('#') ? line : `# ${line}`, by: 'person' }); },
    /** How many entries the script holds: a place to put a note later. */
    get length() { return s.script.length; },
    /**
     * The script as text. by: only one caller's acts (their view lines stay, since the acts read them).
     * @param {{ by?: 'agent' | 'person' }} [opts]
     */
    text({ by } = {}) {
      return s.script
        .filter((e) => !by || e.by === by || e.by === 'view')
        .map((e) => (e.error ? `# failed (${e.by}): ${e.line}` : e.line))
        .join('\n');
    },
  };
}
