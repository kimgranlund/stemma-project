// The Log and Changes tabs' content as plain data: pure, so tests read it
// without a DOM (src/ui/logPanel.js draws it).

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

/**
 * The Changes list: undone steps first (Redo brings them back), then the undo stack, newest first.
 * @param {{ undo: string[], redo: string[] }} history
 * @returns {{ label: string, undone: boolean, current: boolean }[]}
 */
export function undoItems({ undo, redo }) {
  return [
    ...redo.map((label) => ({ label, undone: true, current: false })),
    ...[...undo].reverse().map((label, i) => ({ label, undone: false, current: i === 0 })),
  ];
}

