// The surfaces Stemma runs on, each a JSON manifest of what it has, and the needs an op or a model
// tool declares against them (docs/design/foundation-gaps.md, "Surface manifest"). A need is a flag
// capability ("workers") or a valued one with the values that satisfy it ("images:all",
// "storage:opfs|files"). The kernel refuses a call whose needs the active surface does not meet
// before it starts, rather than failing partway (a later step; today the needs are declared and checked).
//
//   SURFACES.node.capabilities.images        'png'
//   needProblem('images:jpeg')               'images has no value jpeg; its values are all, png'
//   missingNeeds('node', ['images:all'])     ['images:all']
//   surfacesWith('images:all')               ['web', 'webmcp']

import capabilities from './capabilities.json' with { type: 'json' };
import { manifests } from './manifests.generated.js';

/** @typedef {{ values?: string[], flag?: boolean, label: string }} Capability */
/** @typedef {{ name: string, description: string, note?: string, capabilities: Record<string, string | boolean> }} Surface */

/** The capability vocabulary, by name. @type {Readonly<Record<string, Capability>>} */
export const CAPABILITIES = Object.freeze(/** @type {Record<string, Capability>} */ (capabilities.capabilities));

/** Every surface manifest, by name. @type {Readonly<Record<string, Surface>>} */
export const SURFACES = Object.freeze(Object.fromEntries(manifests.map((m) => [m.name, /** @type {Surface} */ (m)])));

/** The capability names, for a message. */
const NAMES = () => Object.keys(CAPABILITIES).join(', ');

/**
 * What is wrong with a need, or null when it is one the vocabulary knows.
 * @param {unknown} need
 * @returns {string | null}
 */
export function needProblem(need) {
  if (typeof need !== 'string' || !need) return `a need is a capability name such as "workers" or "images:all", not ${JSON.stringify(need)}`;
  const [name, rest] = need.split(':');
  const cap = Object.hasOwn(CAPABILITIES, name) ? CAPABILITIES[name] : null;
  if (!cap) return `"${name}" is not a capability; the capabilities are ${NAMES()} (src/surfaces/capabilities.json)`;
  if (cap.flag) return rest === undefined ? null : `${name} is a flag, so the need is "${name}" alone, not "${need}"`;
  if (rest === undefined || rest === '') return `${name} has values (${cap.values?.join(', ')}), so the need names the ones that serve, as in "${name}:${cap.values?.[0]}"`;
  const bad = rest.split('|').filter((v) => !cap.values?.includes(v));
  return bad.length ? `${name} has no value ${bad.join(' or ')}; its values are ${cap.values?.join(', ')}` : null;
}

/**
 * What is wrong with a manifest: every capability given once, with a value the vocabulary allows.
 * @param {any} m
 * @returns {string[]}
 */
export function manifestProblems(m) {
  const at = typeof m?.name === 'string' && m.name ? m.name : '(a manifest with no name)';
  if (!m?.capabilities || typeof m.capabilities !== 'object') return [`${at}: has no capabilities object`];
  const out = [];
  for (const [name, cap] of Object.entries(CAPABILITIES)) {
    if (!Object.hasOwn(m.capabilities, name)) { out.push(`${at}: says nothing about ${name}`); continue; }
    const v = m.capabilities[name];
    if (cap.flag ? typeof v !== 'boolean' : !cap.values?.includes(v)) out.push(`${at}: ${name} is ${JSON.stringify(v)}, not ${cap.flag ? 'true or false' : `one of ${cap.values?.join(', ')}`}`);
  }
  for (const name of Object.keys(m.capabilities)) if (!Object.hasOwn(CAPABILITIES, name)) out.push(`${at}: ${name} is not a capability; the capabilities are ${NAMES()}`);
  return out;
}

/**
 * Whether a surface meets one known need.
 * @param {Surface} surface @param {string} need
 */
function meets(surface, need) {
  const [name, rest] = need.split(':');
  const has = surface.capabilities[name];
  return rest === undefined ? has === true : rest.split('|').includes(/** @type {string} */ (has));
}

/**
 * The needs a surface does not meet, in the order given. An unknown surface or need throws: a need is
 * checked when it is declared (the lint check surface-needs), so one that reaches here is a bug.
 * @param {string} surfaceName @param {readonly string[]} [needs]
 * @returns {string[]}
 */
export function missingNeeds(surfaceName, needs = []) {
  const surface = Object.hasOwn(SURFACES, surfaceName) ? SURFACES[surfaceName] : null;
  if (!surface) throw new Error(`"${surfaceName}" is not a surface; the surfaces are ${Object.keys(SURFACES).join(', ')}`);
  return needs.filter((need) => {
    const problem = needProblem(need);
    if (problem) throw new Error(problem);
    return !meets(surface, need);
  });
}

/**
 * The surfaces that meet a need, for a refusal that says where the call would work.
 * @param {string} need
 * @returns {string[]}
 */
export function surfacesWith(need) {
  const problem = needProblem(need);
  if (problem) throw new Error(problem);
  return Object.values(SURFACES).filter((s) => meets(s, need)).map((s) => s.name);
}
