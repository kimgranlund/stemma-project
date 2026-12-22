// Compare adjacent cubic curvatures at n8. The grade belongs to the editor's measure.
import { cubicAt, cubicCurvature } from '../src/core/geometry.js';
import { segmentCubic, segmentsAtNode } from '../src/core/model.js';
import { pathToD } from '../src/core/svgpath.js';
import { measureLayer } from '../src/measure/index.js';

const xy = p => p.x + ' ' + p.y;
const arc = points => 'C' + points.slice(1).map(xy).join(' ');
const typeName = { corner: 'Corner', smooth: 'Smooth', g2: 'G2' };

function sample(cubic) {
  return Array.from({ length: 41 }, (_, i) => {
    const t = i / 40;
    return { x: cubicAt(cubic, t).x, k: cubicCurvature(cubic, t) };
  });
}

function join(layer) {
  const node = measureLayer(layer).nodes.get('n8');
  const path = layer.paths.find(p => p.id === node.path);
  const { incoming, outgoing } = segmentsAtNode(path, path.points.findIndex(p => p.id === node.id));
  const right = segmentCubic(path, incoming), left = segmentCubic(path, outgoing);
  const a = cubicCurvature(right, 1), b = cubicCurvature(left, 0);
  return {
    ink: layer.paths.map(pathToD).join(''),
    crown: 'M' + xy(right[0]) + arc(right) + arc(left),
    points: [...right, ...left.slice(1)], handles: [right[2], left[1]],
    plots: [sample(right), sample(left)], x: node.x, y: node.y,
    grade: node.continuity, type: typeName[node.type],
    mismatch: 100 * Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1e-9),
  };
}

// Keep both panels on one scale as the inspector moves the node or its handles.
function frame(pair) {
  const points = pair.flatMap(m => m.points);
  const x = Math.min(0, ...points.map(p => p.x - 32));
  const width = Math.max(600, ...points.map(p => p.x + 32)) - x;
  const peak = Math.max(580, ...points.map(p => p.y + 48));
  const floor = Math.min(262, ...pair.map(m => m.y - 50));
  const scale = Math.min(600 / width, 318 / (peak - floor));
  const ks = pair.flatMap(m => m.plots.flat().map(p => p.k));
  const high = Math.max(0.0095, ...ks), low = Math.min(0, ...ks);
  return {
    scale, dx: (600 - width * scale) / 2 - x * scale, dy: 318 + floor * scale,
    plot: p => ({ x: 300 + (p.x - x - width / 2) * scale, y: 474 - (p.k - low) * 125 / (high - low) }),
  };
}

function plot(m, view) {
  const [right, left] = m.plots.map(side => side.map(view.plot));
  const a = right.at(-1), b = left[0];
  const lines = [right, left].map(side => {
    const d = 'M' + side.map(xy).join('L');
    return `<path class="cj-fill" d="${d}V474H${side[0].x}Z"/><path class="cj-curve" d="${d}"/>`;
  });
  return `<path class="cj-axis" d="M${a.x} 321V474M${left.at(-1).x} 474H${right[0].x}"/>
    ${lines.join('')}<path class="cj-gap" d="M${xy(a)}L${xy(b)}"/>
    ${[a, b].map(p => `<circle class="cj-dot" cx="${p.x}" cy="${p.y}" r="5.5"/>`).join('')}`;
}

function card(host, name, m, before, view, guides) {
  host.dataset.grade = m.grade;
  const [a, b] = m.handles;
  const old = before.crown === m.crown ? '' : `<path class="cj-old" d="${before.crown}"/>`;
  const construction = `${old}<path class="cj-curve" d="${m.crown}"/>
    <path class="cj-arm" d="M${xy(a)}L${xy(m)}L${xy(b)}"/>
    ${m.handles.map(p => `<circle class="cj-handle" cx="${p.x}" cy="${p.y}" r="6"/>`).join('')}
    <rect class="cj-dot" x="${m.x - 6}" y="${m.y - 6}" width="12" height="12"/>`;
  host.innerHTML = `<div class="cj-bar"><h3>${name}</h3><span><b data-cj-grade>${m.grade}</b> measured</span></div>
    <svg viewBox="0 0 600 510" role="img" aria-label="Top of o and curvature at node n8. ${m.grade}, ${m.mismatch.toFixed(2)}% mismatch.">
      <svg width="600" height="318" overflow="hidden">
        <g transform="translate(${view.dx} ${view.dy}) scale(${view.scale} ${-view.scale})">
          <path data-cj-ink fill-rule="evenodd" d="${m.ink}"/>${guides ? construction : ''}
        </g>
      </svg>
      ${plot(m, view)}
    </svg>
    <dl><div><dt>Node type</dt><dd data-cj-type>${m.type}</dd></div>
      <div><dt>Node X</dt><dd data-cj-x>${m.x}</dd></div>
      <div><dt>Mismatch</dt><dd data-cj-mismatch>${m.mismatch.toFixed(2)}%</dd></div></dl>`;
}

export function drawContinuity(get, session, weight, labels) {
  const master = 'm-' + weight;
  const current = join(session.glyph.layers[master]);
  const previous = session.state.undoStack.at(-1)?.glyphs.o.before;
  const before = previous ? join(previous.layers[master]) : current;
  const view = frame([before, current]), guides = get('[data-cj-guides]').checked;
  card(get('[data-cj-before]'), labels[0], before, before, view, guides);
  card(get('[data-cj-current]'), labels[1], current, before, view, guides);
  const name = weight === 'bold' ? 'Bold' : 'Light';
  const result = current.type === 'G2' && current.grade !== 'G2'
    ? `${name} · G2 is selected, but the join measures ${current.grade} with a ${current.mismatch.toFixed(2)}% mismatch.`
    : `${name} · ${current.type} node at X ${current.x}. The join measures ${current.grade} with a ${current.mismatch.toFixed(2)}% mismatch.`;
  get('.cj-result').textContent = result;
}
