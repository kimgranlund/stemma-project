// Hold the drawings and their initial positions constant. Vary only the attachment.
export function seedAccent(session, binding, includeN = false) {
  const add = (op, args, target = {}) => session.tools.edit({ op, args, ...target }, {
    why: 'Prepare the accent comparison', propose: false,
  });

  add('createGlyph', { glyph: 'acutecomb', unicodes: ['0301'], category: 'Mark', width: 0 });
  const points = [[-75, 25, -98, 10], [-25, 25, 0, 10], [90, 170, 142, 185], [20, 170, 0, 185]]
    .map(([x, y, bx, by]) => [{ Light: x, Bold: bx }, { Light: y, Bold: by }]);
  add('addPath', { points, closed: true }, { glyph: 'acutecomb', allMasters: true });
  add('addAnchor', { name: '_top', x: 0, y: 0 }, { glyph: 'acutecomb' });
  function compose(base, glyph, unicode) {
    add('addAnchor', { name: 'top', x: { Light: 280, Bold: 300 }, y: { Light: 540, Bold: 550 } }, { glyph: base });
    add('createGlyph', { glyph, unicodes: [unicode], category: 'Letter', case: 'lower' });
    add('addComponent', { base, useWidth: true }, { glyph });
    add('addComponent', { base: 'acutecomb', anchor: 'top', live: binding === 'live' }, { glyph });
  }
  compose('o', 'oacute', '00F3');
  if (includeN) compose('n', 'nacute', '0144');
}

export function seedShared(session) {
  seedAccent(session, 'live', true);
}
