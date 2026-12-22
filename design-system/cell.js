// A two-glyph pane with a simulated reply. Keep the cells mounted across reply
// phases so their selection and the editor's solid-to-dashed transition survive.
import { createSession } from '../src/agent/session.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { mountGlyphCells } from '../src/ui/glyphCells.js';
import { raiseShoulder } from './review.js';

export function mountCell(root, phase, changed, selected = 'n') {
  const font = createSampleFont();
  const { n, o } = font.glyphs;
  const session = createSession({ font: { ...font, glyphs: { n, o } }, glyph: selected, master: 'm-bold' });
  const edit = () => raiseShoulder(session, { caller: 'agent', turn: session.beginTurn() });
  if (phase !== 'idle') edit();
  if (phase === 'ended') session.endTurn();

  root.innerHTML = `
    <div class="cell-sample glyph-cells-pane"><div></div></div>
    <button type="button" data-reply></button>`;
  const scroller = root.querySelector('.cell-sample');
  const button = root.querySelector('[data-reply]');
  const ac = new AbortController();
  const cells = mountGlyphCells({
    session, scroller, host: scroller.firstElementChild, kind: 'pane', signal: ac.signal,
    label: () => 'Sample glyphs',
    select(name) {
      session.canvas.setGlyph(name);
      cells.draw();
      changed(phase, name);
    },
  });
  function render() {
    cells.draw();
    button.textContent = { idle: 'Simulate edit', running: 'End reply', ended: 'Undo edit' }[phase];
  }
  button.addEventListener('click', () => {
    if (phase === 'idle') edit();
    else if (phase === 'running') session.endTurn();
    else session.tools.history('undo');
    phase = { idle: 'running', running: 'ended', ended: 'idle' }[phase];
    render();
    changed(phase, session.state.glyph);
  }, { signal: ac.signal });
  render();
  return () => ac.abort();
}
