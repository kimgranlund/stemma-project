// Six graphic studies of the Bold n. Positions are font units, Y up. The surrounding
// stock, lighting and registration are illustrations, independent of editor paint.
import { cubicAt, cubicDerivative, lerp, norm } from '../src/core/geometry.js';

const { PI, cos, sin } = Math;
const turn = 2 * PI;
const paper = '#f4ecd7', ink = '#171914', red = '#ee451a';

export const idNames = ['carbon', 'cyanotype', 'blind', 'counter', 'phosphor', 'silk'];
export const studies = [
  ['Carbon pull', 'Two passes of ink', 'The black impression holds the original n. Vermilion prints the raised shoulder. Where the plates agree the letter goes dark.', 'Use on change announcements and proof covers. Keep the top edge in frame so the two impressions can be read.'],
  ['Cyanotype', 'Light through a drawing', 'The two handles travel with each smooth point. Long exposure turns the space between the curves into a fan of fine lines.', 'Open a curve tutorial here. At small sizes keep the two boundary curves and remove the intermediate lines.'],
  ['Blind impression', 'Paper under pressure', 'A raking light travels around the cut. Only the rim and the changing paper fibres describe the letter.', 'Use for chapter breaks or a title reveal. Pair it with a high-contrast caption whenever the letter has to be read.'],
  ['Counter tiles', 'Print the opening', 'The open space under the shoulder becomes a printing block. In Field the second impression turns halfway around it, echoing the two bows of the symbol.', 'Use the repeat on endpapers, transitions and stage backdrops. Give small copy a quiet panel.'],
  ['Phosphor', 'From outline to dots', 'Each lamp samples the filled outline. A bright row follows the shoulder through a coarse screen. The lamps hold their positions.', 'Use for an export or hinting chapter. The grid is an illustration, so pair it with an actual raster proof for instruction.'],
  ['Silk lines', 'Between two contours', 'Fine threads connect corresponding positions on the inner and outer curves. Their spacing changes where the shoulder bends.', 'Use a slow pan for film titles. Thin the threads for small formats and check the encoded movie for shimmer.']
];

const ease = x => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);
// Hold the actual before and after states. Everything between them is interpolated.
export const motion = t => ease((t - .06) / .34) * (1 - ease((t - .55) / .37));

function points(shape, k) {
  return Object.fromEntries(shape.map(([id, x, y, dy]) => [id, { x, y: y + dy * k }]));
}

function shoulder(p) {
  return [
    [p.n4, p.h5, p.h6, p.n7], [p.n7, p.h8, p.h9, p.n10],
    [p.n13, p.h14, p.h15, p.n16], [p.n16, p.h17, p.h18, p.n19],
  ];
}

function outline(p, counter = false) {
  const path = new Path2D();
  const straight = a => path.lineTo(a.x, a.y);
  const curve = ([, a, b, end]) => path.bezierCurveTo(a.x, a.y, b.x, b.y, end.x, end.y);
  const [innerLeft, innerRight, outerRight, outerLeft] = shoulder(p);
  path.moveTo(p.n3.x, p.n3.y);
  straight(p.n4);
  curve(innerLeft);
  curve(innerRight);
  straight(p.n11);
  // The counter closes the opening at the baseline. The full n returns via the outer shoulder.
  if (!counter) {
    straight(p.n12);
    straight(p.n13);
    curve(outerRight);
    curve(outerLeft);
    straight(p.n20);
    straight(p.n21);
    straight(p.n2);
  }
  path.closePath();
  return path;
}

function line(c, a, b, color, width = 1) {
  c.beginPath();
  c.moveTo(a.x, a.y);
  c.lineTo(b.x, b.y);
  c.strokeStyle = color;
  c.lineWidth = width;
  c.stroke();
}

function dot(c, { x, y }, radius, color) {
  c.fillStyle = color;
  c.beginPath();
  c.arc(x, y, radius, 0, turn);
  c.fill();
}

function edge(c, path, color, width) {
  c.strokeStyle = color;
  c.lineWidth = width;
  c.stroke(path);
}

function fill(c, path, color, x = 0, y = 0) {
  c.save();
  c.translate(x, y);
  c.fillStyle = color;
  c.fill(path);
  c.restore();
}

// One seeded fibre tile per paper keeps the grain fixed across frames and sizes.
const stock = new Map();
function fibres(i) {
  const size = 610;
  const tile = document.createElement('canvas');
  tile.width = tile.height = size;
  const c = tile.getContext('2d');
  let seed = 1830 + i;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const noise = c.createImageData(size, size);
  const strength = [26, 31, 32, 26, 15, 13][i];
  for (let n = 0; n < noise.data.length; n += 4) {
    const grain = random() + random() + random() - 1.5;
    noise.data[n] = noise.data[n + 1] = noise.data[n + 2] = grain > 0 ? 255 : 0;
    noise.data[n + 3] = Math.abs(grain) * strength;
  }
  c.putImageData(noise, 0, 0);
  for (let j = 0; j < 3000; j++) {
    const x = random() * size, y = random() * size;
    const r = 1 + random() ** 3 * 10, angle = random() * turn;
    const dx = r * cos(angle), dy = r * sin(angle);
    c.strokeStyle = random() > .46 ? '#3f271e22' : '#fffef044';
    c.lineWidth = random() * .75 + .15;
    c.beginPath();
    c.moveTo(x, y);
    c.quadraticCurveTo(x + dx / 2, y + dy / 2 + 1, x + dx, y + dy);
    c.stroke();
  }
  return tile;
}

function texture(c, i, w, h, opacity) {
  if (!stock.has(i)) stock.set(i, fibres(i));
  c.save();
  c.globalAlpha = opacity;
  c.fillStyle = c.createPattern(stock.get(i), 'repeat');
  c.fillRect(0, 0, w, h);
  c.restore();
}

function wash(c, i, w, h, angle) {
  c.fillStyle = [paper, '#1435ae', '#dfd2b7', '#ee481b', '#101312', '#091e20'][i];
  c.fillRect(0, 0, w, h);
  if (i === 1 || i === 2 || i === 5) {
    const x = w * (.52 + .29 * cos(angle)), y = h * (.5 + .34 * sin(angle));
    const light = c.createRadialGradient(x, y, 0, w / 2, h / 2, Math.max(w, h) * .74);
    light.addColorStop(0, ['', '#4285ff66', '#fffbeaab', '', '', '#315f5a75'][i]);
    light.addColorStop(1, ['', '#020f5235', '#77542f44', '', '', '#030d11aa'][i]);
    c.fillStyle = light;
    c.fillRect(0, 0, w, h);
  }
  if (i === 1) {
    for (let x = w / 2 % 40; x < w; x += 40) line(c, { x, y: 0 }, { x, y: h }, '#cadbff30');
    for (let y = h / 2 % 40; y < h; y += 40) line(c, { x: 0, y }, { x: w, y }, '#cadbff30');
  } else if (i === 0 || i === 4) {
    const step = i === 0 ? 48 : 10;
    for (let x = w / 2 % step; x < w; x += step) {
      for (let y = h / 2 % step; y < h; y += step) {
        dot(c, { x, y }, i === 0 ? 1.4 : 2.5, i === 0 ? '#4f504444' : '#1c201d');
      }
    }
  }
  texture(c, i, w, h, .65);
}

function carbon(c, { path, shape, k, p, tile }) {
  const before = points(shape, 0);
  c.save();
  c.globalCompositeOperation = 'multiply';
  fill(c, path, '#fe4b1b');
  fill(c, outline(before), '#1a2424');
  c.restore();
  if (tile) return;
  for (const y of [p.n2.y, p.n21.y]) line(c, { x: -1200, y }, { x: 1500, y }, '#24292575', .8);
  for (const x of [p.n2.x, p.n12.x]) line(c, { x, y: -400 }, { x, y: 900 }, '#30343177', .7);
  line(c, { x: 35, y: before.n16.y }, { x: 750, y: before.n16.y }, '#20232370', .75);
  line(c, { x: 75, y: p.n16.y }, { x: 750, y: p.n16.y }, red);
  const after = points(shape, 1);
  for (let n = 0; n <= 6; n++) {
    const { y } = lerp(before.n16, after.n16, n / 6);
    line(c, { x: 585, y }, { x: n % 3 ? 594 : 602, y }, ink, 1.2);
  }
  for (let j = 0; j <= 4; j++) edge(c, outline(points(shape, k * j / 4)), j ? '#ffd8b944' : '#f3caaa77', .75);
  for (const [node, a, b] of [[p.n7, p.h6, p.h8], [p.n16, p.h15, p.h17]]) {
    line(c, a, b, ink, 1.2);
    dot(c, a, 4, ink);
    dot(c, b, 4, ink);
    dot(c, node, 6, paper);
    dot(c, node, 3, ink);
  }
}

function cyanotype(c, { path, shape, p, tile }) {
  fill(c, path, '#c8ebff15');
  for (let n = 0; n <= 16; n++) edge(c, outline(points(shape, n / 16)), '#abddff96', .85);
  edge(c, path, '#e6fdff', 3.1);
  for (const curve of shoulder(p)) {
    for (let n = 0; n <= 22; n++) {
      const u = n / 22, q = cubicAt(curve, u);
      const d = norm(cubicDerivative(curve, u));
      const length = 22 + 60 * sin(PI * u) ** 2;
      line(c, q, { x: q.x + d.y * length, y: q.y - d.x * length }, '#93ceff99', .7);
    }
    const [a, b, d, e] = curve;
    for (const [node, handle] of [[a, b], [e, d]]) {
      line(c, node, handle, '#f2f5d5');
      dot(c, handle, 3.7, '#eff2bc');
      c.fillStyle = '#132662';
      c.fillRect(node.x - 4, node.y - 4, 8, 8);
      c.strokeStyle = '#f2f8ff';
      c.lineWidth = 1.6;
      c.strokeRect(node.x - 4, node.y - 4, 8, 8);
    }
  }
  if (tile) return;
  for (const { x, y } of [p.n16, p.n7]) {
    line(c, { x, y: -620 }, { x, y: 1200 }, '#f1ffc755', .9);
    line(c, { x: -900, y }, { x: 1400, y }, '#f1ffc788', .95);
  }
}

function blind(c, { path, angle, centre }) {
  const dx = cos(angle - .6), dy = sin(angle - .6);
  for (let j = 18; j > 0; j--) fill(c, path, 'rgba(81,54,22,' + (.005 + .006 * (1 - j / 18)) + ')', -dx * j, -dy * j);
  for (let j = 9; j > 0; j--) fill(c, path, '#fff9de40', dx * j * .64, dy * j * .64);
  for (let j = 9; j > 0; j--) fill(c, path, '#7a604643', -dx * j * .55, -dy * j * .55);
  const { x, y } = centre;
  const shade = c.createLinearGradient(x - dx * 400, y - dy * 400, x + dx * 400, y + dy * 400);
  shade.addColorStop(0, '#fff8e3');
  shade.addColorStop(.45, '#e6dcc3');
  shade.addColorStop(1, '#cdbd9e');
  fill(c, path, shade);
  c.clip(path);
  for (let j = 18; j > 0; j--) {
    c.save();
    c.translate(-dx * j * .48, -dy * j * .48);
    edge(c, path, '#62452e0a', j * .84);
    c.restore();
  }
}

function counter(c, { path, p, tile, centre }) {
  const cut = outline(p, true);
  fill(c, path, ink);
  fill(c, cut, '#f9de9a');
  if (tile) {
    c.translate(2 * centre.x, 0);
    c.rotate(PI);
    fill(c, cut, '#f4edda');
  } else {
    fill(c, path, '#872515', -482);
    fill(c, cut, '#ffc149', -482);
    fill(c, path, '#f7e9cd', 482);
    fill(c, cut, '#1e2726', 482);
  }
}

// Test lamp centres in font units, independent of the destination's transform.
let probe;
function phosphor(c, { path, p, tile, angle }) {
  probe ??= document.createElement('canvas').getContext('2d');
  const step = tile ? 22 : 12;
  for (let x = p.n2.x - 2; x <= p.n12.x + 6; x += step) {
    for (let y = p.n2.y + 3; y <= Math.max(p.n16.y, p.n21.y); y += step) {
      if (!probe.isPointInPath(path, x, y)) continue;
      const light = Math.exp(-Math.pow((y - p.n16.y + 12) / 25, 2));
      const r = step * (.29 + .16 * light + .05 * cos(x * .024 + angle));
      dot(c, { x, y }, r * 1.5, '#ed622629');
      dot(c, { x, y }, r, light > .42 ? '#fff3b0' : '#ff793a');
    }
  }
  if (tile) return;
  line(c, { x: -900, y: p.n16.y }, { x: 1400, y: p.n16.y }, '#ffb06a');
  dot(c, p.n16, 6, '#fff7c4');
}

function silk(c, { path, p, angle }) {
  fill(c, path, '#061415');
  const curves = shoulder(p);
  for (let j = 0; j < 2; j++) {
    const outer = curves[3 - j].reverse(), inner = curves[j];
    for (let n = 0; n <= 60; n++) {
      const u = n / 60, glow = .5 + .5 * cos(9 * u - angle + j * 2);
      line(c, cubicAt(outer, u), cubicAt(inner, u), glow > .79 ? '#f6d698' : '#99e3cf', .45 + glow * 1.7);
    }
  }
  for (let j = 0; j <= 36; j++) {
    const u = j / 36, color = j % 5 ? '#c0dfc3' : '#f5af60';
    const width = .65 + sin(angle + u * PI) ** 2;
    line(c, lerp(p.n2, p.n3, u), lerp(p.n21, p.n19, u), color, width);
    line(c, lerp(p.n11, p.n12, u), lerp(p.n10, p.n13, u), color, width);
  }
  edge(c, path, '#c1f0d9', 1.3);
}

const figures = [carbon, cyanotype, blind, counter, phosphor, silk];

function field(c, w, h, i, t, shape, centre) {
  c.translate(w / 2, h / 2);
  const angle = i === 3 ? 0 : -.18;
  c.rotate(angle);
  const scale = 900 / (612 * (i === 4 ? 2 : 3));
  c.scale(scale, -scale);
  const pitch = i === 3 ? 480 : 510;
  for (let row = -5; row <= 5; row++) {
    for (let col = -6; col <= 6; col++) {
      const x = col * pitch + Math.abs(row % 2) * pitch / 2, y = row * 622;
      // Cull outside the rotated field before drawing the relief and fine threads.
      const cx = x * cos(angle) + y * sin(angle), cy = x * sin(angle) - y * cos(angle);
      const radius = i === 3 ? 830 : 450;
      if ((Math.abs(cx) - radius) * scale > w / 2 || (Math.abs(cy) - radius) * scale > h / 2) continue;
      c.save();
      c.translate(x, y);
      if ((col + row) % 2) c.rotate(PI);
      c.translate(-centre.x, -centre.y - 35);
      // The centre tile keeps the selected phase. Each neighbour echoes it a little later.
      const k = motion((t + 4 + row * .094 + col * .078) % 1);
      const p = points(shape, k);
      figures[i](c, { path: outline(p), p, shape, k, angle: t * turn, centre, tile: true });
      c.restore();
    }
  }
}

function captions(c, i, w, h, mode, k, y) {
  const color = [ink, paper, '#453a28', mode === 'glyph' ? ink : paper, '#fc935c', '#c9e8dd'][i];
  if (mode !== 'glyph') {
    c.fillStyle = [paper, '#142ea1', '#e1d4bc', '#b92f0e', '#101312', '#091e20'][i];
    c.fillRect(0, 0, w, 83);
    c.fillRect(0, h - 83, w, 83);
  }
  c.font = '500 24px ui-monospace, monospace';
  c.fillStyle = color;
  c.textAlign = 'left';
  c.fillText('STEMMA   /   ' + studies[i][0].toUpperCase(), 52, 50);
  c.fillText('n    /    BOLD', 52, h - 34);
  c.textAlign = 'right';
  c.fillText('0' + (i + 1) + '   —   06', w - 52, 50);
  c.fillText('Y    ' + Math.round(y) + '   U', w - 52, h - 34);
  if (mode !== 'glyph' || i === 3 || w <= h) return;
  for (const x of [65, w - 65]) {
    line(c, { x: x - 12, y: h / 2 }, { x: x + 12, y: h / 2 }, color, 1.3);
    line(c, { x, y: h / 2 - 12 }, { x, y: h / 2 + 12 }, color, 1.3);
  }
  for (let j = -25; j <= 25; j++) {
    if (!j) continue;
    const x = w / 2 + j * 19;
    line(c, { x, y: h - 46 }, { x, y: h - (j % 5 ? 39 : 30) }, color, .9);
  }
  dot(c, { x: w / 2 + (2 * k - 1) * 475, y: h - 40 }, 5.2, i === 0 ? red : color);
}

// Size is the long edge in output pixels, independent of the display's device scale.
// The sample provides [id, x, y, deltaY] for every point including handles.
export function paint(el, i, t, mode, labels, format, size, shape) {
  const w = format === 'wide' ? 1600 : 900, h = format === 'tall' ? 1600 : 900;
  const scale = size / Math.max(w, h);
  const width = Math.round(w * scale), height = Math.round(h * scale);
  if (el.width !== width || el.height !== height) {
    el.width = width;
    el.height = height;
  }
  if (t === 1) t = 0;
  const c = el.getContext('2d'), angle = turn * t;
  const k = motion(t), p = points(shape, k);
  const centre = lerp(p.n21, p.n12, .5);
  c.save();
  c.setTransform(width / w, 0, 0, height / h, 0, 0);
  if (mode === 'mask') c.clearRect(0, 0, w, h);
  else wash(c, i, w, h, angle);
  c.save();
  if (mode === 'field') {
    field(c, w, h, i, t, shape, centre);
  } else if (mode !== 'stock') {
    const macro = mode === 'macro';
    const zoom = macro ? (w < h ? 4.6 : 3.25) : (w < h ? 1.5 : 1.13);
    c.translate(w / 2, h / 2);
    c.scale(zoom, -zoom);
    c.translate(-centre.x, -centre.y - (macro ? 226 : 26));
    const path = outline(p);
    if (mode === 'mask') fill(c, path, '#000');
    else figures[i](c, { path, p, shape, k, angle, centre, tile: false });
  }
  c.restore();
  if (mode !== 'mask') {
    texture(c, i, w, h, .71);
    if (labels && mode !== 'stock') captions(c, i, w, h, mode, k, p.n16.y);
  }
  c.restore();
}
