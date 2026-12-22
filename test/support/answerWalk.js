// A seeded walk of answers and a person over the undo stack, each step on a glyph of its own, with the presence marks
// read after every act (test/presence.test.js). What the marks may say is worked out here from the walk's own notes of
// who moved what, not from the session's: walk() returns what broke, how often each rule was asked, and the marks.

import { rng } from './random.js';

/** How many glyphs a walk needs: one for each step it may land. */
export const GLYPHS = 24;

/**
 * @param {number} seed
 * @param {{ session: any, turnMarks: (state: any) => { of: (id: string) => any }, names: string[] }} on a fresh session with nothing to undo, and the glyphs to edit
 */
export function walk(seed, { session: s, turnMarks, names }) {
  const next = rng(seed);
  /** @type {Map<any, { name: string, made: number, moves: { turn: number, action: string }[] }>} made: the answer that made the step, or 0 */
  const steps = new Map();
  const free = [...names];
  /** @type {string[]} */
  const acts = [], broke = [], marks = [];
  const asked = { nothing: 0, held: 0, ringed: 0 };
  let turn = 0, from = 0, running = false, offered = /** @type {any[]} */ ([]);

  const land = (/** @type {string} */ name, /** @type {number} */ made) => steps.set(s.state.undoStack.at(-1), { name, made, moves: [] });
  const call = (/** @type {boolean} */ agent, /** @type {() => any} */ fn) => (agent ? s.asCaller('agent', fn, { turn }) : fn());
  /** @param {boolean} agent */
  function act(agent) {
    const { undoStack, redoStack } = s.state;
    const kinds = ['undo', 'undo', 'undo', 'redo', 'redo', 'redo', ...(free.length ? ['edit', ...(agent ? ['propose'] : [])] : []), ...(!agent && offered.length ? ['accept'] : [])];
    const kind = next.pick(kinds);
    if (kind === 'undo' || kind === 'redo') {
      const step = (kind === 'undo' ? undoStack : redoStack).at(-1);
      if (!step) return;
      call(agent, () => s.tools.history(kind));
      if (agent) steps.get(step)?.moves.push({ turn, action: kind });
      acts.push(`${agent ? `answer ${turn}` : 'person'} ${kind}es ${steps.get(step)?.name}`);
    } else if (kind === 'accept') {
      const p = /** @type {any} */ (offered.shift());
      s.tools.commit(p.id, { byPerson: true });
      land(p.name, p.turn);
      acts.push(`person accepts ${p.name} of answer ${p.turn}`);
    } else {
      const name = /** @type {string} */ (free.pop());
      call(agent, () => s.tools.edit([{ op: 'setWidth', glyph: name, args: { width: 700 + free.length } }], { why: name, propose: kind === 'propose' }));
      if (kind === 'propose') offered.push({ id: [...s.state.proposals.keys()].at(-1), name, turn });
      else land(name, agent ? turn : 0);
      acts.push(`${agent ? `answer ${turn}` : 'person'} ${kind}s ${name}`);
    }
  }
  function look() {
    const now = turnMarks(s.state);
    const said = [];
    for (const [step, { name, made, moves }] of steps) {
      const ring = now.of(s.font.glyphs[name].id);
      if (ring) { said.push(`${name} ${ring}`); asked.ringed++; }
      const applied = s.state.undoStack.includes(step);
      const since = moves.filter((m) => m.turn >= from);
      const last = since.at(-1)?.action;
      // The first answer to move it, leaving out one that ended its own moves the other way than it began them.
      const first = [...new Set(since.map((m) => m.turn))].map((t) => since.filter((m) => m.turn === t)).find((of) => of[0].action === of.at(-1)?.action)?.[0].action;
      let must = null; // whether the ring must be there, or null where only one side of the rule speaks
      if (!from) must = false;
      else if (made >= from) must = applied; // an answer's own edit is its change while it is applied, whoever put it back
      else if (!first || first !== last) { must = false; asked.nothing++; } // the answers together left it as they found it
      else if (applied !== (last === 'redo')) must = false; // the person has moved it away
      else {
        const lately = since.filter((m) => m.turn === since.at(-1)?.turn);
        if (lately[0].action === last) { must = true; asked.held++; }
      }
      if (must != null && must !== !!ring) broke.push(`${name} is ${ring ?? 'not marked'}, after: ${acts.join('; ')}`);
    }
    marks.push(said.join(', '));
  }

  for (let i = 0; i < 26 && !broke.length; i++) {
    const roll = next();
    if (running ? roll < 0.2 : roll < 0.35) {
      if (running) { s.endTurn(); acts.push(`answer ${turn} ends`); }
      else {
        const fromCard = turn > 0 && next() < 0.75;
        turn = s.beginTurn({ fromCard });
        if (!fromCard) from = turn;
        acts.push(`answer ${turn} starts${fromCard ? ' (card)' : ''}`);
      }
      running = !running;
    } else act(running && next() < 0.7);
    look();
  }
  return { broke: broke[0] ?? null, asked, acts, marks };
}
