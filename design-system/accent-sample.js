// Hold the drawings and their initial positions constant. Vary only the attachment.
export function seedAccent(session, binding) {
  const add = (op, args, target = {}) => session.tools.edit({ op, args, ...target }, {
    why: 'Prepare the accent comparison', propose: false,
  });
  add('addAnchor', { name: 'top', x: { Light: 280, Bold: 300 }, y: { Light: 540, Bold: 550 } }, { glyph: 'o' });
  add('createGlyph', { glyph: 'acutecomb', unicodes: ['0301'], category: 'Mark', width: 0 });
  const points = [[-75, 25, -98, 10], [-25, 25, 0, 10], [90, 170, 142, 185], [20, 170, 0, 185]]
    .map(([x, y, bx, by]) => [{ Light: x, Bold: bx }, { Light: y, Bold: by }]);
  add('addPath', { points, closed: true }, { glyph: 'acutecomb', allMasters: true });
  add('addAnchor', { name: '_top', x: 0, y: 0 }, { glyph: 'acutecomb' });
  add('createGlyph', { glyph: 'oacute', unicodes: ['00F3'], category: 'Letter', case: 'lower' });
  add('addComponent', { base: 'o', useWidth: true }, { glyph: 'oacute' });
  add('addComponent', { base: 'acutecomb', anchor: 'top', live: binding === 'live' }, { glyph: 'oacute' });
}
