// The Log and Changes tabs' content as plain data: pure, so tests read it
// without a DOM (src/ui/logPanel.js draws it).

import { callerLabel } from '../core/policy.js';

/**
 * The last entries of the session log, one line each.
 * @param {any[]} log
 * @param {number} [last]
 * @returns {string[]}
 */
export function logLines(log, last = 12) {
  return log.slice(-last).map((e) => {
    if (e.tool === 'gesture') return `gesture "${e.label}": ${JSON.stringify(e.steps)}`;
    if (e.tool === 'edit') return `${e.by ?? 'agent'} ${e.direct ? 'edit' : e.proposal}: ${JSON.stringify(e.steps)}`;
    if (e.tool === 'find') return `find ${e.handle} (${e.count}): ${e.selector}`;
    if (e.tool === 'writeSkill') return `skill ${e.action} ${e.name} proposed as ${e.proposal}`;
    if (e.tool === 'derive') return e.line;
    if (e.tool === 'export') return `export ${e.format}${e.proposal ? ` proposed as ${e.proposal}` : ` written to ${e.fileName}`}`;
    return `${e.tool} ${e.proposal ?? ''} ${e.rejected ? 'rejected' : e.accepted ? 'accepted ' + e.accepted.join(',') : ''}`;
  });
}

/** @typedef {{ label: string, by?: import('../core/policy.js').CallerKind }} UndoStep an undo step, as far as the list reads it */

/** Who made a step, for the list, or null when the designer did. @param {import('../core/policy.js').CallerKind | undefined} by */
function whoMark(by) {
  if (!by || by === 'person' || by === 'shell') return null;
  const name = callerLabel(by).replace(/^(the|an?) /, '');
  return name[0].toUpperCase() + name.slice(1);
}

/**
 * The Changes list: undone steps first (Redo brings them back), then the undo stack, newest first.
 * who marks a step that is not the designer's own ("Agent", "MCP client"); the shell is the designer at a keyboard.
 * @param {{ undo: UndoStep[], redo: UndoStep[] }} history the session's undo and redo stacks
 * @returns {{ label: string, who: string | null, undone: boolean, current: boolean }[]}
 */
export function undoItems({ undo, redo }) {
  return [
    ...redo.map((e) => ({ label: e.label, who: whoMark(e.by), undone: true, current: false })),
    ...[...undo].reverse().map((e, i) => ({ label: e.label, who: whoMark(e.by), undone: false, current: i === 0 })),
  ];
}

