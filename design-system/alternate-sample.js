// Two temporary drawings with the same advances as v and o. Keep setup outside Undo.
function rounded(l, b, r, t, c) {
  const j = Math.round(.552 * c);
  return [
    [l+c,b,'tangent'], [r-c,b,'tangent'], [r-c+j,b,'o'], [r,b+c-j,'o'],
    [r,b+c,'tangent'], [r,t-c,'tangent'], [r,t-c+j,'o'], [r-c+j,t,'o'],
    [r-c,t,'tangent'], [l+c,t,'tangent'], [l+c-j,t,'o'], [l,t-c+j,'o'],
    [l,t-c,'tangent'], [l,b+c,'tangent'], [l,b+c-j,'o'], [l+c-j,b,'o'],
  ];
}

const lightV = [
  [222,0], [277,0], [408,139,'o'], [486,322,'o'], [486,500],
  [443,500], [443,340,'o'], [374,167,'o'], [250,39], [127,167,'o'],
  [58,340,'o'], [58,500], [15,500], [15,322,'o'], [93,139,'o'],
];
const boldV = [
  [205,0], [335,0], [445,130,'o'], [532,318,'o'], [532,500],
  [408,500], [408,366,'o'], [354,226,'o'], [270,127], [186,226,'o'],
  [132,366,'o'], [132,500], [8,500], [8,318,'o'], [95,130,'o'],
];

export function seedAlternates(session) {
  const set = (op, args, target = {}) => session.tools.edit({ op, args, ...target }, {
    why: 'Prepare the contextual alternates sample', propose: false,
  });
  function draw(glyph, contours) {
    const layers = session.font.glyphs[glyph[0]].layers;
    set('createGlyph', { glyph, width: layers['m-bold'].width, unicodes: [], category: 'Letter', case: 'lower' });
    set('setWidth', { width: layers['m-light'].width }, { glyph, master: 'Light' });
    for (const [light, bold] of contours) {
      const points = light.map((point, i) => point.map((v, j) => j === 2 ? v : { Light: v, Bold: bold[i][j] }));
      set('addPath', { points, closed: true }, { glyph, allMasters: true });
    }
  }
  draw('o.ss01', [
    [rounded(55, 0, 505, 500, 114), rounded(40, 0, 560, 500, 138)],
    [rounded(95, 40, 465, 460, 76).reverse(), rounded(154, 100, 446, 400, 53).reverse()],
  ]);
  draw('v.ss01', [[lightV, boldV]]);
  for (const [master, value] of [['Light', -40], ['Bold', -80]]) {
    set('setKerningPair', { first: 'v', second: 'o', value, masters: [master] });
  }
}
