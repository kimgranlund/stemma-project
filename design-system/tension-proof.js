// Proof coordinates come from the same layers as the editor, including the live drag.
import { dist, tunni } from '../src/core/geometry.js';
import { segmentById, segmentCubic } from '../src/core/model.js';
import { pathToD } from '../src/core/svgpath.js';
import { inkRunsAlong } from '../src/measure/ink.js';

const xy = p => p.x + ' ' + p.y;
const units = value => Number(value.toFixed(2)) + ' u';
export const ink = layer => layer.paths.map(pathToD).join('');

export function proof(layer) {
  const { path, seg } = segmentById(layer, 's8');
  const points = segmentCubic(path, seg);
  const [side, vertical, horizontal, top] = points;
  const center = [top.x, side.y];
  const [from, to] = inkRunsAlong(layer, { angle: 45, through: center }).find(([start]) => start >= 0);
  const along = r => ({ x: center[0] + r * Math.SQRT1_2, y: center[1] + r * Math.SQRT1_2 });
  return {
    d: ink(layer), segment: 'M' + xy(side) + 'C' + points.slice(1).map(xy).join(' '),
    points, corner: tunni(points).point, vertical: dist(side, vertical), horizontal: dist(top, horizontal),
    inner: along(from), outer: along(to), span: to - from,
  };
}

function diagonal({ inner, outer }) {
  const d = `M${xy(inner)}L${xy(outer)}`;
  return `<g class="tn-measure"><path class="tn-halo" d="${d}"/><path d="${d}"/>
    ${[inner, outer].map(p => `<circle cx="${p.x}" cy="${p.y}" r="4.5"/>`).join('')}</g>`;
}

function original(current, start) {
  return current.segment === start.segment ? '' : `<path class="tn-before" d="${start.segment}"/>`;
}

function letter(svg, name, current, start, guides, saved) {
  const preview = saved && saved !== current.d && guides;
  const overlays = guides ? `<path class="tn-curve" d="${current.segment}"/>
    ${preview ? '' : original(current, start)}${diagonal(current)}` : '';
  svg.setAttribute('aria-label', `${name} o. Ink along the upper right diagonal measures ${current.span.toFixed(1)} units.`);
  svg.innerHTML = `<g transform="scale(1 -1)">
    <path data-tn-ink fill-rule="evenodd" d="${current.d}"/>
    ${saved ? `<path data-tn-saved fill-rule="evenodd" d="${saved}" class="tn-saved${preview ? ' tn-preview' : ''}"/>` : ''}
    ${overlays}</g>`;
}

function detail(svg, bold, start, guides) {
  const [a, b, c, d] = bold.points;
  const handles = [b, c].map(p => `<circle class="tn-handle" cx="${p.x}" cy="${p.y}" r="6"/>`);
  const nodes = [a, d].map(p => `<rect x="${p.x - 5}" y="${p.y - 5}" width="10" height="10"/>`);
  const control = `<path class="tn-axis" d="M${xy(a)}L${xy(bold.corner)}L${xy(d)}"/>
    <path class="tn-arm" d="M${xy(a)}L${xy(b)}M${xy(c)}L${xy(d)}"/>
    ${nodes.join('')}${handles.join('')}
    <path class="tn-ray" d="M${d.x} ${a.y}L${xy(bold.inner)}"/>${diagonal(bold)}`;
  svg.setAttribute('aria-label', `Upper right segment. Vertical handle ${units(bold.vertical)}, horizontal handle ${units(bold.horizontal)}.`);
  svg.innerHTML = `<g transform="scale(1 -1)">
    <clipPath id="tn-quarter"><rect x="${d.x}" y="${a.y}" width="320" height="320"/></clipPath>
    <path class="tn-quarter" clip-path="url(#tn-quarter)" fill-rule="evenodd" d="${bold.d}"/>
    <path class="tn-curve" d="${bold.segment}"/>
    ${guides ? original(bold, start) + control : ''}</g>`;
}

export function paint(get, session, start, guides) {
  const bold = proof(session.layer), light = proof(session.glyph.layers['m-light']);
  const saved = ink(session.font.glyphs.o.layers['m-bold']);
  letter(get('[data-tn-glyph=bold] svg'), 'Bold', bold, start.bold, guides, saved);
  letter(get('[data-tn-glyph=light] svg'), 'Light', light, start.light, guides);
  detail(get('.tn-detail svg'), bold, start.bold, guides);
  const delta = bold.span - start.bold.span;
  get('[data-tn-span]').textContent = bold.span.toFixed(1) + ' u';
  get('[data-tn-delta]').textContent = (delta > 0 ? '+' : '') + delta.toFixed(1) + ' u';
  get('[data-tn-v]').textContent = units(bold.vertical);
  get('[data-tn-h]').textContent = units(bold.horizontal);
  get('[data-tn-light]').textContent = `Ink at 45° · ${light.span.toFixed(1)} u`;
  get('[data-tn-scope]').textContent = `Handles · ${units(light.vertical)} / ${units(light.horizontal)}`;
  return bold;
}
