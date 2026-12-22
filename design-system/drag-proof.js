import { segmentsAtNode, segmentCubic } from '../src/core/model.js';
import { measureLayer } from '../src/measure/index.js';
import { inkRunsAlong } from '../src/measure/ink.js';
import { ink } from './tension-proof.js';

const xy = p => p.x + ' ' + p.y;
const degrees = value => value.toFixed(2) + '°';

function ray(layer, x, y, sign) {
  const [from, to] = inkRunsAlong(layer, { angle: sign < 0 ? 135 : 45, through: [x, y] }).find(([a]) => a > 0);
  const point = r => xy({ x: x + sign * r * Math.SQRT1_2, y: y + r * Math.SQRT1_2 });
  return { span: to - from, line: `M${point(from)}L${point(to)}` };
}

export function readDrag(layer) {
  const nodes = measureLayer(layer).nodes;
  const top = nodes.get('n8');
  const path = layer.paths.find(p => p.id === top.path);
  const { incoming, outgoing } = segmentsAtNode(path, path.points.findIndex(p => p.id === top.id));
  const a = segmentCubic(path, incoming), b = segmentCubic(path, outgoing);
  return {
    d: ink(layer), points: [...a, ...b.slice(1)], nodes, top,
    crown: 'M' + xy(a[0]) + 'C' + a.slice(1).map(xy).join(' ') + 'C' + b.slice(1).map(xy).join(' '),
    rays: [-1, 1].map(sign => ray(layer, top.x, a[0].y, sign)),
  };
}

function construction(proof, original) {
  const { points, crown, rays, nodes } = proof;
  const [right, h6, h7, top, h9, h10, left] = points.map(xy);
  return `<path class="dg-curve" d="${crown}"/>
    ${original.crown === crown ? '' : `<path class="dg-old" d="${original.crown}"/>`}
    <path class="dg-arms" d="M${right}L${h6}M${h7}L${top}L${h9}M${h10}L${left}"/>
    ${rays.map(r => `<path class="dg-ray" d="${r.line}"/>`).join('')}
    ${points.map(p => {
      const node = nodes.get(p.id);
      const mark = p.kind === 'node' ? '<rect x="-10" y="-10" width="20" height="20"/>' : '<circle r="8"/>';
      const ring = node?.turnAngle > 0 ? '<circle class="dg-ring" r="23"/>' : '';
      return `<g data-point="${p.id}" transform="translate(${xy(p)})">${mark}${ring}</g>`;
    }).join('')}`;
}

export function drawing(weight) {
  return `<div data-dg-weight="${weight}">
    <svg role="img" viewBox="-45 -722 690 788"></svg>
    <dl>
      <div><dt>Top join</dt><dd data-dg-grade></dd></div>
      <div><dt>Top turn</dt><dd data-dg-turn></dd></div>
      <div><dt>Each side</dt><dd data-dg-side></dd></div>
      <div><dt>Ink L / R</dt><dd data-dg-width></dd></div>
    </dl>
  </div>`;
}

export function paintDrag(root, proof, original, guides) {
  const { top, nodes, d, rays } = proof;
  const get = key => root.querySelector('[data-dg-' + key + ']');
  const svg = root.querySelector('svg');
  const weight = root.dataset.dgWeight;
  svg.setAttribute('aria-label', `${weight} o. Smooth node at Y ${top.y}. Measured ${top.continuity}.`);
  svg.innerHTML = `<g transform="scale(1 -1)">
    <path data-dg-ink fill-rule="evenodd" d="${d}"/>
    ${guides ? construction(proof, original) : ''}
    ${weight === 'Bold' ? `<circle data-dg-grab cx="${top.x}" cy="${top.y}" r="40"/>` : ''}
  </g>`;
  get('grade').textContent = top.continuity;
  get('turn').textContent = degrees(top.turnAngle);
  get('side').textContent = degrees(nodes.get('n11').turnAngle);
  get('width').textContent = rays.map(r => r.span.toFixed(1)).join(' / ');
}
