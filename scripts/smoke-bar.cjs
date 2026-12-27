// The tools and masters scroll when space runs out. The other controls never wrap.
/**
 * @param {{ rows: number, needs: number, room: number }} bar  the rows its parts take, and the width in px they need on one row and have
 * @returns {{ verdict: 'ok' | 'fail', says: string }}
 */
function barVerdict({ rows, needs, room }) {
  const size = `it needs ${needs} px of ${room}`;
  if (!rows) return { verdict: 'fail', says: 'the tool bar does not show' };
  if (rows === 1) return { verdict: 'ok', says: `the tool bar takes 1 row (${size})` };
  return { verdict: 'fail', says: `the tool bar takes ${rows} rows, want 1 (${size})` };
}

module.exports = { barVerdict };
