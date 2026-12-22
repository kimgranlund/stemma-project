// Guard the built-in companion study before chat can dispatch a drawing.
// The editor also accepts other point formats outside this particular exercise.
import { ALWAYS_ALLOWED } from '../skills/skill.js';

/** @param {any} step */
function companionCurveProblem(step) {
  if (!['addPath', 'addStroke'].includes(step.op)) return null;
  const { points, closed = step.op === 'addPath' } = step.args ?? {};
  if (step.op === 'addPath' && closed !== true) return 'Use closed: true for each addPath.';
  if (!Array.isArray(points) || points.length < 2 || !points.every(p => Array.isArray(p)
    && Number.isFinite(p[0]) && Number.isFinite(p[1]) && (p.length === 2 || (p.length === 3 && p[2] === 'o')))) {
    return 'Use numeric [x,y] anchors and [x,y,"o"] handles.';
  }
  const first = points.findIndex(p => p.length === 2);
  if (first < 0 || (!closed && (first !== 0 || points.at(-1).length !== 2))) {
    return 'Include anchors and end open strokes on anchors.';
  }
  // Start at an anchor so a segment crossing the array boundary is checked once.
  const ring = closed ? [...points.slice(first), ...points.slice(0, first)] : points;
  const last = ring.at(-1);
  if (closed && last.length === 2 && last[0] === ring[0][0] && last[1] === ring[0][1]) {
    return 'Omit the repeated closing anchor.';
  }
  let handles = 0;
  for (const p of ring) {
    if (p.length === 3) handles++;
    else if (handles === 0 || handles === 2) handles = 0;
    else break;
  }
  return handles === 0 || handles === 2 ? null : 'Use zero or two handles between anchors, including the closing segment.';
}

/** @param {any} session @param {boolean} attached */
export function companionTurn(session, attached) {
  const current = () => session.font?.glyphs?.[session.state.glyph];
  const project = session.numerals?.project, target = current()?.id;
  let defined = false, proposed = false, builtin;
  return {
    // The first built-in stays in force until this turn ends. A project
    // switch or a skill reload can replace the active catalog entry by name.
    /** @param {any} active */
    bind(active) {
      if (!builtin && active?.source === 'built-in') builtin = active;
      return builtin;
    },
    /** @param {any} skill @param {any} call */
    refuse(skill, { name, input }) {
      if (skill?.source !== 'built-in' || ALWAYS_ALLOWED.includes(name)) return null;
      if (!skill.tools.includes(name)) return 'Finish the companion proposal before using other tools.';
      if (name !== 'edit') return null;
      const glyph = current();
      if (proposed) return 'Review the existing companion proposal before requesting another.';
      if (!attached) return 'Attach an image of companion glyphs to this message.';
      if (!target || project !== session.numerals?.project || glyph?.id !== target ||
          Object.values(glyph.layers).some((/** @type {any} */ layer) => layer.paths.length || layer.components?.length)) {
        return 'Open the intended blank glyph and send a fresh companion request.';
      }
      if (!defined) return 'First use lookupReference with interpret to define one observed trait and read its definition.';
      if (!Array.isArray(input?.steps) || !input.steps.length || input.steps.length > 24) return 'Use 1 to 24 drawing steps.';
      for (const step of input.steps) {
        if (!skill.ops.includes(step?.op) || Object.keys(step).some(k => k !== 'op' && k !== 'args')) {
          return 'Draw on the current glyph with just op and args for each permitted step.';
        }
        const problem = companionCurveProblem(step);
        if (problem) return problem;
      }
      return null;
    },
    // A definition is available to the model only after the whole batch returns.
    /** @param {any[]} results */
    read(results) {
      if (!defined) defined = results.some(r => {
        if (r.isError || typeof r.content !== 'string') return false;
        try {
          const answer = JSON.parse(r.content);
          return answer.request?.intent === 'define' && answer.definition?.uid === answer.request.concept;
        }
        catch { return false; } // Plain text and truncated replies cannot establish a definition.
      });
    },
    proposed() { proposed = true; },
  };
}
