// The surfaces Stemma runs on, each a JSON manifest of what it has, and the needs an op or a model
// tool declares against them (docs/design/foundation-gaps.md, "Surface manifest"). A need is a flag
// capability ("workers") or a valued one with the values that satisfy it ("images:all",
// "storage:opfs|files"). The kernel refuses a call whose needs the active surface does not meet
// before it starts, rather than failing partway (refusal). The active surface is set by the entry
// point that starts Stemma (useSurface), never by a caller; with none set it is node under Node and
// web anywhere else (a page or its workers).
//
//   SURFACES.node.capabilities.images        'png'
//   needProblem('images:jpeg')               'images has no value jpeg; its values are all, png'
//   missingNeeds('node', ['images:all'])     ['images:all']
//   surfacesWith('images:all')               ['web', 'webmcp']
//   refusal(['images:all'])                  on node, problem: 'needs images:all, which the node surface does not have (its images is png); it runs on web, webmcp. describe("surface") says what this one has.'

import capabilities from './capabilities.json' with { type: 'json' };
import { manifests } from './manifests.generated.js';

/** @typedef {{ values?: string[], flag?: boolean, label: string }} Capability */
/** @typedef {{ name: string, description: string, note?: string, capabilities: Record<string, string | boolean> }} Surface */

/** A deep freeze, so no caller can change what a surface has for every other caller. @template T @param {T} v @returns {T} */
const frozen = (v) => {
  if (v && typeof v === 'object') { for (const x of Object.values(v)) frozen(x); Object.freeze(v); }
  return v;
};

/** The capability vocabulary, by name. @type {Readonly<Record<string, Capability>>} */
export const CAPABILITIES = frozen(/** @type {Record<string, Capability>} */ (structuredClone(capabilities.capabilities)));

/** Every surface manifest, by name. @type {Readonly<Record<string, Surface>>} */
export const SURFACES = frozen(Object.fromEntries(manifests.map((m) => [m.name, /** @type {Surface} */ (structuredClone(m))])));

/** The capability names, for a message. */
const NAMES = () => Object.keys(CAPABILITIES).join(', ');

/** A need's capability and, for a valued one, its values; the name runs to the first colon. @param {string} need */
const partsOf = (need) => {
  const at = need.indexOf(':');
  return at < 0 ? { name: need, values: null } : { name: need.slice(0, at), values: need.slice(at + 1).split('|') };
};

/**
 * What is wrong with a need, or null when it is one the vocabulary knows.
 * @param {unknown} need
 * @returns {string | null}
 */
export function needProblem(need) {
  if (typeof need !== 'string' || !need) return `a need is a capability name such as "workers" or "images:all", not ${JSON.stringify(need)}`;
  const { name, values } = partsOf(need);
  const cap = Object.hasOwn(CAPABILITIES, name) ? CAPABILITIES[name] : null;
  if (!cap) return `"${name}" is not a capability; the capabilities are ${NAMES()} (src/surfaces/capabilities.json)`;
  const listed = cap.values?.join(', ') ?? '';
  if (cap.flag) return values === null ? null : `${name} is a flag, so the need is "${name}" alone, not "${need}"`;
  if (values === null || values.join('') === '' && values.length === 1) return `${name} has values (${listed}), so the need names the ones that serve, as in "${name}:${cap.values?.[0]}"`;
  const bad = values.filter((v) => !cap.values?.includes(v));
  return bad.length ? `${name} has no value ${bad.map((v) => JSON.stringify(v)).join(' or ')} in "${need}"; its values are ${listed}, joined by | for more than one, as in "${name}:${cap.values?.slice(0, 2).join('|')}"` : null;
}

/**
 * What is wrong with a manifest: a name and a description, and every capability given once, with a
 * value the vocabulary allows. Each problem names the capability it is about.
 * @param {any} m
 * @returns {{ capability: string | null, problem: string }[]}
 */
export function manifestProblems(m) {
  const at = typeof m?.name === 'string' && m.name ? m.name : '(a manifest with no name)';
  const out = [];
  if (typeof m?.name !== 'string' || !m.name) out.push({ capability: null, problem: `${at}: give it a "name", the file's name without .json` });
  if (typeof m?.description !== 'string' || !m.description) out.push({ capability: null, problem: `${at}: give it a "description", one line on where it runs` });
  if (!m?.capabilities || typeof m.capabilities !== 'object' || Array.isArray(m.capabilities)) {
    return [...out, { capability: null, problem: `${at}: give it a "capabilities" object with a value for each of ${NAMES()}` }];
  }
  for (const [name, cap] of Object.entries(CAPABILITIES)) {
    const allowed = cap.flag ? 'true or false' : `one of ${cap.values?.join(', ')}`;
    if (!Object.hasOwn(m.capabilities, name)) { out.push({ capability: name, problem: `${at}: says nothing about ${name}; give it ${allowed}` }); continue; }
    const v = m.capabilities[name];
    if (cap.flag ? typeof v !== 'boolean' : !cap.values?.includes(v)) out.push({ capability: name, problem: `${at}: ${name} is ${JSON.stringify(v)}; give it ${allowed}` });
  }
  for (const name of Object.keys(m.capabilities)) if (!Object.hasOwn(CAPABILITIES, name)) out.push({ capability: name, problem: `${at}: ${name} is not a capability; the capabilities are ${NAMES()}` });
  return out;
}

/**
 * What is wrong with the vocabulary itself: each capability is a flag or has values, not both or neither.
 * @param {any} vocab the capabilities object of capabilities.json
 * @returns {string[]}
 */
export function vocabularyProblems(vocab) {
  return Object.entries(vocab ?? {}).flatMap(([name, cap]) => {
    const valued = Array.isArray(cap?.values) && cap.values.length > 0 && cap.values.every((/** @type {unknown} */ v) => typeof v === 'string' && v && !/[:|]/.test(v));
    if (cap?.flag === true ? cap.values === undefined : valued && cap.flag === undefined) return [];
    return [`capability ${name}: give it "flag": true, or "values" (names with no : or |), not both`];
  });
}

/**
 * Whether a surface meets one known need.
 * @param {Surface} surface @param {string} need
 */
function meets(surface, need) {
  const { name, values } = partsOf(need);
  const has = surface.capabilities[name];
  return values === null ? has === true : values.includes(/** @type {string} */ (has));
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
  if (!Array.isArray(needs)) throw new Error(`missingNeeds takes a list of needs, as ["images:all"], not ${JSON.stringify(needs)}`);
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

/** The surface this process runs on when no entry point names one: node under Node, web in a page or a worker. */
function detected() {
  const proc = /** @type {{ process?: { versions?: { node?: unknown } } }} */ (/** @type {unknown} */ (globalThis)).process;
  return typeof proc?.versions?.node === 'string' ? 'node' : 'web';
}

let active = detected();

/** The manifest of the surface Stemma is running on. @returns {Surface} */
export function activeSurface() {
  return SURFACES[active];
}

/**
 * Name the surface Stemma runs on. Only the entry point that starts it calls this (the binary, an MCP
 * server, a test); a caller never names its own. Returns the surface it replaces, so a test can put it back.
 * @param {string} name
 * @returns {string}
 */
export function useSurface(name) {
  if (!Object.hasOwn(SURFACES, name)) throw new Error(`"${name}" is not a surface; the surfaces are ${Object.keys(SURFACES).join(', ')} (src/surfaces/manifests/)`);
  const was = active;
  active = name;
  return was;
}

/** What a surface has for a need's capability, as a phrase: "no workers", "its images is png". @param {Surface} surface @param {string} need */
function hasPhrase(surface, need) {
  const { name } = partsOf(need);
  const has = surface.capabilities[name];
  return typeof has === 'boolean' ? (has ? name : `no ${name}`) : `its ${name} is ${has}`;
}

/**
 * Why the active surface cannot run something, or null when it meets every need: what is missing, what
 * this surface has instead, and which surfaces meet them all (C2). The kernel and the tool list ask
 * before a call starts, so a call is refused whole rather than failing partway.
 * The message starts at "needs …"; the caller puts the op or tool's name before it.
 * @param {readonly string[]} [needs]
 * @returns {{ problem: string, missing: string[] } | null}
 */
export function refusal(needs = []) {
  if (!needs.length) return null;
  const missing = missingNeeds(active, needs);
  if (!missing.length) return null;
  const surface = SURFACES[active];
  // Where the call would run: a surface that meets every need, not only the ones this one lacks.
  const where = Object.keys(SURFACES).filter((n) => missingNeeds(n, needs).length === 0);
  const runs = where.length ? `it runs on ${where.join(', ')}` : 'no surface has that yet';
  const problem = `needs ${missing.join(' and ')}, which the ${active} surface does not have (${missing.map((n) => hasPhrase(surface, n)).join('; ')}); ${runs}. describe("surface") says what this one has.`;
  return { problem, missing };
}
