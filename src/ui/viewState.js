// The view state as Solid signals, set from the session one way.
//
// The session stays the source of truth and stays synchronous: tools read
// and write its plain fields, and see their own writes at once. Solid holds a
// write until it flushes, so nothing in the session or the tools reads these
// signals. Each time the session emits, this bridge copies the coarse state
// roots into signals in one pass; panels read only the signals, and Solid
// reruns only the effects whose roots changed (docs/design/code-rubric.md,
// section P; .claude/rules/state.md).
//
// Roots are coarse and replaced, never mutated: the font record (copy on
// write, so a new record means a change), the glyph and master in view, the
// selection as a frozen sorted array of point ids, and a revision number for
// the lists the session keeps in Maps (proposals, exports, questions, log).

import { createSignal, createRoot, createEffect, flush } from '../vendor/solid/solid-js/solid.js';

const sameList = (a, b) => a === b || (a.length === b.length && a.every((x, i) => x === b[i]));

/** The roots the panels read, each a Solid accessor. */
const ROOTS = {
  font: (s) => s.font,
  glyph: (s) => s.glyph,
  master: (s) => s.master,
  selection: (s) => Object.freeze([...s.selection].sort()),
  preview: (s) => s.preview,
  highlight: (s) => s.highlight,
  recentFinds: (s) => s.recentFinds,
  line: (s) => s.line,
  // The index set by a click or --at (null: the glyph's first); session.occurrence() resolves it.
  occurrence: (s) => s.occurrence?.index ?? null,
  scene: (s) => s.scene,
  split: (s) => s.split,
  focus: (s) => s.focus,
  proofText: (s) => s.proofText,
  proofFeatures: (s) => s.proofFeatures,
  featureCode: (s) => s.featureCode,
  proofGap: (s) => s.proofGap,
  proofKerning: (s) => s.proofKerning,
  proofOccurrence: (s) => s.proofOccurrence,
  allMasters: (s) => s.allMasters,
  cutMode: (s) => !!s.cutMode,
  showZones: (s) => !!s.showZones,
  hidden: (s) => (s.hidden ?? []).join(' '),
  inspect: (s) => s.inspect,
  cutPick: (s) => s.cutPick ?? null,
  decisions: (s) => `${s.proposals.size}|${[...s.proposals.keys()].join(',')}|${s.exports.size}|${[...s.exports.keys()].join(',')}`,
  questions: (s) => `${s.questions?.size ?? 0}|${[...(s.questions?.values() ?? [])].map((q) => `${q.id}:${q.status}`).join(',')}`,
  log: (s) => s.log.length,
  // The chat's newest request and whether its answer runs: the presence marks clear and fade by it (src/ui/presence.js).
  agentTurn: (s) => `${s.turns ?? 0}|${s.turnRunning ? 'running' : 'ended'}`,
};
const EQUALS = { selection: sameList };

/**
 * Signals for a session's view state. Returns { <root>: accessor, effect(), sync(), dispose() }.
 * The session's emits keep it current; sync() is for a caller that changed state
 * without an emit. flush() (exported below) makes effects run now, as tests need.
 * @param {{ state: any, subscribe: (fn: (why: string) => void) => () => void }} session
 */
export function createViewState(session) {
  return createRoot((dispose) => {
    const setters = {};
    const view = {};
    for (const [name, read] of Object.entries(ROOTS)) {
      const [get, set] = createSignal(read(session.state), { equals: EQUALS[name] ?? Object.is });
      view[name] = get;
      setters[name] = set;
    }
    view.sync = () => {
      for (const [name, read] of Object.entries(ROOTS)) {
        const v = read(session.state);
        setters[name](() => v);
      }
    };
    /**
     * A render-edge effect: compute reads signals (and is tracked), apply does the DOM work with
     * what compute returned. Returns dispose. Only src/ui/, src/canvas/ and src/app.js call this.
     * @param {() => any} compute
     * @param {(value: any) => void} apply
     */
    view.effect = (compute, apply) => createRoot((stop) => { createEffect(compute, apply); return stop; });
    const off = session.subscribe(view.sync);
    view.dispose = () => { off(); dispose(); };
    return view;
  });
}

export { flush };
