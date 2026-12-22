// Compare authored fills independently of the active display and its gamut.
import { DISTINCT, deltaE, environmentsOf, pairProblems, resolve, roleIn } from '../src/ui/uiColors.js';
import { TOKENS } from '../src/ui/uiMaterial.js';

const faces = [['Rest', '--solid-face'], ['Hover', '--solid-hover-face'], ['Held', '--solid-pressed-face']];
export const modes = { light: 'Light', dark: 'Dark', 'light-contrast': 'Light · Higher contrast', 'dark-contrast': 'Dark · Higher contrast' };
export const link = name => `<a href="#inventory" data-foundation="${name}"><code>${name}</code></a>`;
const material = (name, mode) => {
  const [, plain, contrast] = TOKENS.find(([id]) => id === name);
  return (mode.endsWith('-contrast') ? contrast : plain).slice(4, -1);
};

async function loadPalette() {
  const response = await fetch('../src/colors.css');
  if (!response.ok) throw new Error('Could not load the editor palette');
  const css = await response.text();
  const environments = environmentsOf(css);
  const { table } = pairProblems(css);
  return { environments, table };
}

let readings;
export const palette = () => readings ??= loadPalette();
export const [, , minimum] = DISTINCT.find(([a, b]) => a === '--selection' && b === '--agent');

// Follow the aliases in the selected appearance even when the guide uses another theme.
export function paint({ vars, mode }, token) {
  let value = vars.get('--colors-' + roleIn(token, mode));
  for (let i = 0; i < 16 && value.startsWith('var('); i++) value = vars.get(value.slice(4, -1));
  return value;
}

export function separation(environments, mode) {
  return environments.filter(e => e.mode === mode).map(({ name, vars, gamut }) => {
    const sample = token => resolve(vars, token, mode, gamut).rgb;
    const distance = deltaE(sample('--selection'), sample('--agent'), gamut);
    return { name, label: gamut === 'srgb' ? 'sRGB' : 'Display P3', distance };
  });
}

export async function mountTrace(root, theme) {
  const { environments, table } = await palette();
  root.innerHTML = `
    <div class="strip"><h3>Follow Apply’s fill</h3>
      <label>Compare <select><option value="">Guide theme</option>
        ${Object.entries(modes).map(([id, label]) => `<option value="${id}">${label}</option>`).join('')}
      </select></label>
    </div>
    <p>Follow each material to its colour role and palette value. The numbers compare label contrast with Stemma’s minimum in APCA |Lc|.</p>
    <div class="trace-results" aria-live="polite"></div>
    <div class="sources"><a href="?control=apply.360#controls">Try Apply</a><a href="../src/ui/uiColors.js">Contrast rules</a><a href="./trace-check.mjs">Pointer checks</a></div>`;
  const select = root.querySelector('select');
  function draw() {
    const mode = select.value || theme.shown() + (matchMedia('(prefers-contrast: more)').matches ? '-contrast' : '');
    const env = environments.find(e => e.name === mode);
    const ink = material('--on-solid', mode);
    const pair = (fg, bg) => {
      const row = table.find(r => r.mode === mode && r.fg === fg && r.bg === bg);
      return `${row.lc.toFixed(1)} / ${row.min}`;
    };
    const fills = faces.map(([label, name]) => {
      const colour = material(name, mode);
      return `<div><strong style="background:${paint(env, colour)};color:${paint(env, ink)}">Apply</strong>
        <b>${label} · ${pair(ink, colour)}</b>${link(name)}${link(colour)}
        <code>${roleIn(colour, mode)}</code><code>${paint(env, colour)}</code></div>`;
    });
    const distances = separation(environments, mode).map(({ label, distance }) =>
      `${label} ${distance.toFixed(2)}${distance < minimum ? ' (below minimum)' : ''}`);
    root.querySelector('.trace-results').innerHTML = `
      <p>${modes[mode]} · sRGB source values for ${link('--on-solid')} → ${link(ink)} on each fill. ${theme.forced() ? 'Forced colours can replace the samples.' : ''}</p>
      <div class="trace-fills">${fills.join('')}</div>
      <h3>Selection and proposal marks</h3>
      <div class="trace-marks" style="background:${paint(env, '--bg')};color:${paint(env, '--ink')}">
        <span><i style="background:${paint(env, '--selection')}"></i>Selection · ${pair('--selection', '--bg')}</span>
        <span><i style="color:${paint(env, '--agent')}"></i>Proposal · ${pair('--agent', '--bg')}</span>
      </div>
      <p>Each mark has its own contrast against ${link('--bg')}. To tell ${link('--selection')} and ${link('--agent')} apart, Stemma also checks the distance between them. The minimum is ${minimum} on the OKLab ΔE × 100 scale. Try Dark · Higher contrast.</p>
      <b>${distances.join(' · ')}</b>`;
  }
  select.onchange = draw;
  return draw;
}
