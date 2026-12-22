// Shared by the layout smoke and its test (test/smokeBar.test.js): whether the tool bar's rows are right for the room it has.
// One row is wanted where its parts fit on one. Where the interface font makes them wider than the room (Verdana does),
// two rows are right and the check can prove nothing, so it is skipped and says why.

/**
 * @param {{ rows: number, needs: number, room: number }} bar  the rows its parts take, and the width in px they need on one row and have
 * @returns {{ verdict: 'ok' | 'fail' | 'skip', says: string }}
 */
function barVerdict({ rows, needs, room }) {
  const size = `it needs ${needs} px of ${room}`;
  if (!rows) return { verdict: 'fail', says: 'the tool bar does not show' };
  if (rows === 1) return { verdict: 'ok', says: `the tool bar takes 1 row (${size})` };
  if (needs > room) return { verdict: 'skip', says: `the one-row tool bar check: this machine's interface font makes the bar too wide for one row (${size})` };
  return { verdict: 'fail', says: `the tool bar takes ${rows} rows, want 1 (${size})` };
}

module.exports = { barVerdict };
