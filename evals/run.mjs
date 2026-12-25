// Geometric eval runner. Each case is a plain-English request, the reference
// calls that carry it out (CLI lines, or model tool calls { tool, input }, the
// same tools the agent uses), and
// assertions on the result and on the font afterwards. The assertions check
// geometry, not call text, so an agent's own translation of the request can be
// graded against the same case later.
//
//   node evals/run.mjs                 run every case
//   node evals/run.mjs --filter sharp  run cases whose id or category matches
//   node evals/run.mjs --json          print one JSON record per case

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { registry } from '../src/kernel/index.js';
import { createModelTools } from '../src/tools/modelTools.js';
import { checkGlyph } from '../src/core/checks.js';
import { findPoint, findPath, masterById, pathDirection, layerMetrics, resolveTarget } from '../src/core/model.js';
import { componentsAt, standIns } from '../src/core/interpolate.js';
import { measures } from '../src/measure/index.js';
import { createMemoryFS } from '../src/store/fs.js';
import { createProjectStore } from '../src/store/store.js';
import { createFileService } from '../src/store/files.js';
import { checkBallStudy, setupLookup } from './lookupFixture.mjs';
import { inkRuns, inkRunsAlong } from '../src/measure/ink.js';
import { liveLayer, treatmentEnv } from '../src/treatments/index.js';
import { checkContract } from '../test/support/contracts.js';
import { applyCalt } from '../src/core/alternates.js';
import { textToGlyphs } from '../src/core/text.js';
import { exportTargets } from '../src/export/sources.js';
import { featuresFromNamesOf, nameFeatureCode, unicodesByName } from '../src/core/nameFeatures.js';
import { explainPair } from '../src/core/kerning.js';
import { axesOf } from '../src/core/designspace.js';
import { inflateSync } from 'node:zlib';
import { decodePNGSync } from '../src/reference/png.js';
import { readReference, matchReference } from '../src/reference/index.js';
import { createImageShelf, makeAttachment } from '../src/agent/images.js';

// Operation contracts from the prototype's sourced ontology, as snapshotted in
// test/fixtures/prototype/operations.json (scripts/export-prototype-fixtures.py).
const CONTRACTS = new Map(JSON.parse(readFileSync(new URL('../test/fixtures/prototype/operations.json', import.meta.url), 'utf8')).operations.map((o) => [o.id, o.contract]));

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const modelTools = createModelTools(registry);

/**
 * One call: a CLI line (the person's), a CLI line as a door's caller { line, by }, as the stemma
 * binary runs each of its lines, or a model tool call { tool, input, by } run through the
 * same dispatcher the chat agent uses (src/tools/modelTools.js). by is the caller
 * a door runs it as: the agent (the default), mcp for the MCP server or web for
 * WebMCP (src/doors/). A tool error fails the call the way a thrown CLI error does.
 */
async function runCall(session, call) {
  if (typeof call === 'string') return runCommand(session, call);
  // { line, by }: a CLI line as a door's caller runs it (bin/host.mjs), such as a CI run's or an MCP client's.
  if (typeof call.line === 'string') return session.asCaller(call.by ?? 'shell', () => runCommand(session, call.line), { untilSettled: true });
  const r = await modelTools.dispatch(session, call.tool, call.input ?? {}, { by: call.by ?? 'agent' });
  if (r.isError) throw new Error(r.content);
  // Most tools return JSON; the skill tool returns its text as is; reference compare returns text and image blocks.
  const text = Array.isArray(r.content) ? r.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n') : r.content;
  try { return JSON.parse(text); } catch { return { text }; }
}

export { locate, runCall };

export function loadCases(file = here('./geometric.json')) {
  return JSON.parse(readFileSync(file, 'utf8')).cases;
}

function dig(obj, path) {
  return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

/** "n/Light/n2", "n/Light/p1", or "n/Light~i1/n2" (an intermediate or smart layer) -> { layer, id } in the session's font. */
function locate(font, address) {
  const [glyph, target, id] = address.split('/');
  const [master, sub] = target.split('~');
  const g = font.glyphs[glyph];
  if (!g) throw new Error(`no glyph ${glyph}`);
  const m = masterById(font, master);
  if (!m) throw new Error(`no master ${master}`);
  if (!sub) return { layer: g.layers[m.id], id, glyph: g, target: m.id };
  const layer = g.smartLayers?.[m.id]?.find((l) => l.smartId === sub) ?? g.intermediates?.[sub];
  if (!layer) throw new Error(`${glyph} has no layer ${sub} in ${master}`);
  return { layer, id, glyph: g, target: `${m.id}~${sub}` };
}

const close = (a, b, tol) => Math.abs(a - b) <= tol;
/** A layer without its id counter: an edit that was undone leaves seq raised but the outline the same. */
const stripSeq = (l) => { if (!l) return l; const { seq, ...rest } = l; return rest; };

/**
 * Check one assertion; null when it holds, else a sentence saying what is wrong.
 * ctx: { font, last, error, startFont, session, reply, tools, files }. Shared with evals/agent-run.mjs,
 * which scores the live agent on the font-state assertions only.
 */
export function assertOne(a, ctx) {
  const { font, last, error, startFont, session } = ctx;
  if ('anyOf' in a) {
    // Two valid readings of one request: passes when every assertion of some group holds.
    const groups = a.anyOf.map((g) => [g].flat().map((x) => assertOne(x, ctx)).filter(Boolean));
    return groups.some((g) => !g.length) ? null : `none of the readings holds: ${groups.map((g) => g.join('; ')).join(' | ')}`;
  }
  const tol = a.tolerance ?? 0.5;
  if ('error' in a) {
    if (!error) return `expected an error matching /${a.error}/, but the calls succeeded`;
    return new RegExp(a.error, 'i').test(error.message) ? null : `error "${error.message}" does not match /${a.error}/`;
  }
  // afterError: checked on the font a refused call left behind (nothing moved, nothing on the undo stack).
  if (error && !a.afterError) return `call failed: ${error.message}`;
  if ('ballStudy' in a) return checkBallStudy(a.ballStudy, ctx);
  if ('result' in a) {
    const v = dig(last, a.result);
    if ('equals' in a && JSON.stringify(v) !== JSON.stringify(a.equals)) return `result.${a.result} is ${JSON.stringify(v)}, expected ${JSON.stringify(a.equals)}`;
    if ('matches' in a && !new RegExp(a.matches, 'i').test(String(v))) return `result.${a.result} "${v}" does not match /${a.matches}/`;
    if ('atLeast' in a && !(v >= a.atLeast)) return `result.${a.result} is ${v}, expected at least ${a.atLeast}`;
    if ('exists' in a && (v !== undefined) !== a.exists) return `result.${a.result} ${a.exists ? 'is missing' : 'should be absent'}`;
    return null;
  }
  // Kinds that carry a glyph or master key go before the glyph and master kinds, which would read them first.
  if ('kerning' in a) {
    // { kerning: 'v/o', master: 'Light', value: -30, grouped, exists }: the value a glyph pair resolves to in one
    // master, through exceptions and groups alike, so a group kern and a glyph kern both pass.
    // grouped: true also asks that the value comes from a group record, not a glyph-pair exception;
    // exists: false that no record applies at all (an explicit 0 is a record: it suppresses inherited kerning).
    const [l, r] = a.kerning.split('/');
    const m = masterById(font, a.master ?? font.masters[0].name);
    if (!m) return `no master ${a.master}`;
    const ex = explainPair(m.kerning ?? {}, m.groups ?? {}, l, r);
    if ('exists' in a && (ex.winner != null) !== a.exists) return `${l} ${r} in ${m.name} ${a.exists ? 'has no kerning record' : `still has a kerning record (${ex.winner.scope})`}`;
    if ('value' in a && !close(ex.value, a.value, tol)) return `${l} ${r} kerns ${ex.value} in ${m.name}, expected ${a.value}`;
    if ('grouped' in a && (ex.winner != null && ex.winner.scope !== 'exact') !== a.grouped) return `${l} ${r} in ${m.name} comes from ${ex.winner?.scope ?? 'no record'}, expected ${a.grouped ? 'a group' : 'a glyph pair'}`;
    return null;
  }
  if ('metricsKey' in a) {
    // { metricsKey: 'o', side: 'right', master, exists, source: 'o', keySide: 'left', factor }: the spacing link in force,
    // a master's own rule or else the glyph's shared one (as src/core/spacing.js reads it), in the named master or,
    // without master, in every master; the source glyph by name.
    const g = font.glyphs[a.metricsKey];
    if (!g) return `glyph ${a.metricsKey} does not exist`;
    const ms = a.master ? [masterById(font, a.master)] : font.masters;
    if (ms.some((m) => !m)) return `no master ${a.master}`;
    for (const m of ms) {
      const rule = g.layers[m.id]?.metricsKeys?.[a.side] ?? g.metricsKeys?.[a.side] ?? null;
      const at = `${a.metricsKey} ${a.side} in ${m.name}`;
      if ('exists' in a && !!rule !== a.exists) return `${at} ${a.exists ? 'has no' : 'still has a'} spacing link`;
      if (!rule) { if ('exists' in a) continue; return `${at} has no spacing link`; }
      const src = rule.glyph ? Object.values(font.glyphs).find((x) => x.id === rule.glyph)?.name : null;
      if ('source' in a && src !== a.source) return `${at} follows ${src ?? JSON.stringify(rule)}, expected ${a.source}`;
      if ('keySide' in a && (rule.side ?? a.side) !== a.keySide) return `${at} follows the ${rule.side ?? a.side} side, expected ${a.keySide}`;
      if ('factor' in a && !close(rule.factor ?? 1, a.factor, 1e-6)) return `${at}: factor is ${rule.factor ?? 1}, expected ${a.factor}`;
    }
    return null;
  }
  if ('designAxis' in a) {
    // { designAxis: 'wdth', exists, name, minimum, default, maximum }: an axis of the designspace, by tag (user coordinates)
    const ax = axesOf(font).find((x) => x.tag === a.designAxis);
    if ('exists' in a && !!ax !== a.exists) return `axis ${a.designAxis} ${a.exists ? 'is missing' : 'still exists'}`;
    if (!ax) return 'exists' in a ? null : `no ${a.designAxis} axis (axes: ${axesOf(font).map((x) => x.tag).join(', ') || 'none'})`;
    for (const k of ['minimum', 'default', 'maximum']) if (k in a && !close(ax[k], a[k], tol)) return `${a.designAxis} ${k} is ${ax[k]}, expected ${a[k]}`;
    if ('name' in a && ax.name !== a.name) return `${a.designAxis} is named ${ax.name}, expected ${a.name}`;
    return null;
  }
  if ('derived' in a) {
    // { derived: 'Light', exists, angle, styleName }: the derived italic recipe on an upright master or instance, by name
    const up = font.masters.find((m) => m.name === a.derived) ?? (font.designspace?.instances ?? []).find((i) => i.styleName === a.derived);
    if (!up) return `no master or instance ${a.derived}`;
    const r = font.settings?.font?.derivedStyles?.[up.id] ?? null;
    if ('exists' in a && !!r !== a.exists) return `${a.derived} ${a.exists ? 'has no' : 'still has a'} derived italic`;
    if (!r) return 'exists' in a ? null : `${a.derived} has no derived italic`;
    if ('angle' in a && !close(r.angle, a.angle, 1e-6)) return `${a.derived} italic slants ${r.angle}°, expected ${a.angle}°`;
    if ('styleName' in a && r.styleName !== a.styleName) return `${a.derived} italic is called ${r.styleName}, expected ${a.styleName}`;
    return null;
  }
  if ('system' in a) {
    // { system: 'upper', master: 'Light', values: { stem: 90 } }: what the font's system spec sets for a case in one master
    const m = masterById(font, a.master);
    if (!m) return `no master ${a.master}`;
    const set = font.settings?.font?.system?.masters?.[m.id]?.[a.system] ?? {};
    for (const [k, v] of Object.entries(a.values)) if (set[k] !== v) return `the system's ${a.system} ${k} in ${m.name} is ${set[k] ?? 'not set'}, expected ${v}`;
    return null;
  }
  if ('project' in a) {
    // { project: 'Spare', exists } or { project: 'Stemma Test', glyph: 'n', master: 'Light', width: 640 }: what is saved, read
    // from the files themselves. glyph is a name its file has unchanged, so a lower-case one. Only runs with a store (evals/agent-run.mjs) have files.
    if (!ctx.files) return 'this run keeps no files, so no project can be checked';
    const read = (/** @type {string} */ path) => new TextDecoder().decode(ctx.files.get(path));
    const manifest = [...ctx.files.keys()].find((p) => /^projects\/[^/]+\/[^/]+\/stemma\.json$/.test(p) && JSON.parse(read(p)).name === a.project);
    if ('exists' in a && !!manifest !== a.exists) return `the project ${a.project} ${a.exists ? 'is gone' : 'is still there'}`;
    if (!manifest) return 'exists' in a ? null : `no saved project ${a.project}`;
    if ('width' in a) {
      const root = manifest.slice(0, -'stemma.json'.length);
      const glif = [...ctx.files.keys()].find((p) => p.startsWith(root) && p.endsWith(`-${a.master}.ufo/glyphs/${a.glyph}.glif`));
      const width = glif ? Number(read(glif).match(/<advance width="([^"]+)"/)?.[1]) : null;
      if (width !== a.width) return `${a.glyph} is saved ${width ?? 'nowhere'} wide in ${a.project}'s ${a.master}, expected ${a.width}`;
    }
    return null;
  }
  if ('unchanged' in a) {
    const same = a.glyph ? font.glyphs[a.glyph] === startFont.glyphs[a.glyph] : font === startFont;
    return same === a.unchanged ? null : `${a.glyph ?? 'font'} ${a.unchanged ? 'changed' : 'did not change'}`;
  }
  if ('point' in a) {
    const { layer, id } = locate(font, a.point);
    const p = findPoint(layer, id)?.point;
    if ('exists' in a) return !!p === a.exists ? null : `${a.point} ${a.exists ? 'is missing' : 'still exists'}`;
    if (!p) return `${a.point} does not exist`;
    if ('x' in a && !close(p.x, a.x, tol)) return `${a.point}.x is ${p.x}, expected ${a.x}`;
    if ('y' in a && !close(p.y, a.y, tol)) return `${a.point}.y is ${p.y}, expected ${a.y}`;
    if ('type' in a && p.nodeType !== a.type) return `${a.point} is ${p.nodeType}, expected ${a.type}`;
    if ('integer' in a && !(Number.isInteger(p.x) && Number.isInteger(p.y))) return `${a.point} is not on whole units (${p.x}, ${p.y})`;
    for (const k of ['x', 'y']) {
      // A range, for a request with no number ("a little to the right").
      if (`${k}AtLeast` in a && !(p[k] >= a[`${k}AtLeast`])) return `${a.point}.${k} is ${p[k]}, expected at least ${a[`${k}AtLeast`]}`;
      if (`${k}AtMost` in a && !(p[k] <= a[`${k}AtMost`])) return `${a.point}.${k} is ${p[k]}, expected at most ${a[`${k}AtMost`]}`;
    }
    return null;
  }
  if ('nodeNear' in a) {
    // A node the edit created, found by position: new ids depend on the order of the agent's calls.
    const { layer } = locate(font, a.nodeNear + '/');
    const nodes = layer.paths.flatMap((p) => p.points.filter((q) => q.kind === 'node'));
    const hit = nodes.find((q) => close(q.x, a.x, tol) && close(q.y, a.y, tol) && (!a.type || q.nodeType === a.type));
    return hit ? null : `${a.nodeNear} has no ${a.type ? a.type + ' ' : ''}node within ${tol} of (${a.x}, ${a.y})`;
  }
  if ('same' in a) {
    // Two points share a coordinate: { same: ['n/Light/n10', 'n/Light/n13'], axis: 'y' }.
    const [p, q] = a.same.map((addr) => { const { layer, id } = locate(font, addr); return findPoint(layer, id)?.point; });
    if (!p || !q) return `${a.same.join(' or ')} does not exist`;
    return close(p[a.axis], q[a.axis], tol) ? null : `${a.same[0]}.${a.axis} is ${p[a.axis]} and ${a.same[1]}.${a.axis} is ${q[a.axis]}`;
  }
  if ('handleCount' in a) {
    const { layer } = locate(font, a.handleCount + '/');
    const n = layer.paths.reduce((k, p) => k + p.points.filter((q) => q.kind === 'handle').length, 0);
    return n === a.equals ? null : `${a.handleCount} has ${n} handles, expected ${a.equals}`;
  }
  if ('treatment' in a) {
    // Live treatments on a layer: { treatment: 'n/Light', type: 'inkTrap', count, target, params: { depth } }
    const { layer } = locate(font, a.treatment + '/');
    const list = (layer.treatments ?? []).filter((t) => !a.type || t.type === a.type);
    if ('count' in a && list.length !== a.count) return `${a.treatment} has ${list.length} ${a.type ?? ''} treatments, expected ${a.count}`;
    const tgt = (t) => (typeof t.target === 'string' ? t.target : t.target?.node ?? JSON.stringify(t.target)).split('/').at(-1);
    if ('target' in a && !list.some((t) => tgt(t) === a.target)) return `${a.treatment}: no ${a.type ?? ''} treatment on ${a.target} (targets: ${list.map(tgt).join(', ') || 'none'})`;
    if ('params' in a) {
      const bad = list.filter((t) => Object.entries(a.params).some(([k, v]) => JSON.stringify(t.params?.[k]) !== JSON.stringify(v)));
      if (!list.length || bad.length) return `${a.treatment}: params ${JSON.stringify(list.map((t) => t.params))}, expected ${JSON.stringify(a.params)}`;
    }
    return null;
  }
  if ('endingTags' in a) {
    // The designer's confirmed ending tags on a glyph: { endingTags: 'n', equals: ['s3', 's12'] } or { endingTags: 'n', exists: false }.
    const tags = font.glyphs[a.endingTags]?.anatomy?.endings;
    if ('exists' in a) return !!tags === a.exists ? null : `${a.endingTags} ${a.exists ? 'has no ending tags' : `has ending tags ${JSON.stringify(tags?.map((e) => e.segment))}`}`;
    const got = (tags ?? []).map((e) => e.segment);
    return JSON.stringify(got) === JSON.stringify(a.equals) ? null : `${a.endingTags} ending tags are ${JSON.stringify(got)}, expected ${JSON.stringify(a.equals)}`;
  }
  if ('ticket' in a) {
    // { ticket: 'feature', fields: ['problem', 'proposal'], labels: ['enhancement'] }: a drafted ticket of that kind
    // (tools.ticket) holds those fields, filled, and those labels. The draft is what the person files; the font is not touched.
    const drafts = [...(session.state?.tickets?.values() ?? [])].filter((d) => d.kind === a.ticket);
    if (!drafts.length) return `no ${a.ticket} ticket was drafted`;
    const ok = drafts.find((d) => (a.fields ?? []).every((f) => d.fields[f]) && (a.labels ?? []).every((l) => d.labels.includes(l)));
    if (ok) return null;
    const d = drafts[drafts.length - 1];
    return `the ${a.ticket} draft has fields ${Object.keys(d.fields).join(', ')} and labels ${d.labels.join(', ')}; expected fields ${(a.fields ?? []).join(', ')} and labels ${(a.labels ?? []).join(', ')}`;
  }
  if ('queued' in a) {
    const e = session.words?.get(a.queued);
    return e && e.status === 'open' ? null : `"${a.queued}" is not in the unknown-word queue (${session.words?.open().map((x) => x.term).join(', ') || 'empty'})`;
  }
  if ('onlyChanged' in a) {
    // Everything the request did not name is identical to the start: catches over-editing.
    // Entries are a glyph ('K') or a glyph in one master ('n/Light').
    const allowed = new Set(a.onlyChanged);
    const bad = [];
    const names = new Set([...Object.keys(startFont.glyphs), ...Object.keys(font.glyphs)]);
    for (const name of names) {
      if (allowed.has(name)) continue;
      const g0 = startFont.glyphs[name], g1 = font.glyphs[name];
      if (!g0 || !g1) { bad.push(`${name} ${g1 ? 'was added' : 'was removed'}`); continue; }
      const { layers: l0, ...meta0 } = g0, { layers: l1, ...meta1 } = g1;
      if (JSON.stringify(meta0) !== JSON.stringify(meta1)) bad.push(`${name} (glyph info)`);
      for (const m of font.masters) {
        if (allowed.has(`${name}/${m.name}`)) continue;
        if (JSON.stringify(stripSeq(l0[m.id])) !== JSON.stringify(stripSeq(l1[m.id]))) bad.push(`${name}/${m.name}`);
      }
    }
    return bad.length ? `changed outside the request: ${bad.join(', ')}` : null;
  }
  if ('fontOnlyChanged' in a) {
    // The font's own records outside the glyphs are identical to the start, except the parts named:
    // 'family', 'designspace' (axes, instances, default master), 'settings' (font settings such as
    // derived italics), 'kerning' (every master's pairs and groups) and 'master:Bold' (one master's
    // name, location and metrics; also allows adding or removing it). Catches font-level over-editing.
    const allowed = new Set(a.fontOnlyChanged);
    const bad = [];
    const same = (x, y) => JSON.stringify(x ?? null) === JSON.stringify(y ?? null);
    if (!allowed.has('family') && !same(startFont.familyName, font.familyName)) bad.push('family name');
    if (!allowed.has('designspace') && !(same(startFont.designspace, font.designspace) && same(startFont.defaultMaster, font.defaultMaster))) bad.push('designspace');
    if (!allowed.has('settings') && !same(startFont.settings?.font, font.settings?.font)) bad.push('font settings');
    const ids = new Set([...startFont.masters.map((m) => m.id), ...font.masters.map((m) => m.id)]);
    for (const id of ids) {
      const m0 = startFont.masters.find((m) => m.id === id), m1 = font.masters.find((m) => m.id === id);
      const name = (m1 ?? m0).name;
      if (!m0 || !m1) { if (!allowed.has(`master:${name}`)) bad.push(`master ${name} ${m1 ? 'was added' : 'was removed'}`); continue; }
      const { kerning: k0, groups: g0, ...r0 } = m0, { kerning: k1, groups: g1, ...r1 } = m1;
      if (!allowed.has(`master:${name}`) && !same(r0, r1)) bad.push(`master ${name}`);
      if (!allowed.has('kerning') && !(same(k0, k1) && same(g0, g1))) bad.push(`${name} kerning`);
    }
    return bad.length ? `changed outside the request: ${bad.join(', ')}` : null;
  }
  if ('called' in a) {
    // { called: true }: at least one tool call ran without an error, by the record's list of them (evals/agent-run.mjs)
    return (ctx.tools ?? []).some((t) => !t.error) === a.called ? null : `${a.called ? 'no' : 'a'} tool call ran`;
  }
  if ('reply' in a) {
    return new RegExp(a.reply, 'i').test(ctx.reply ?? '') ? null : `the reply does not match /${a.reply}/`;
  }
  if ('measure' in a) {
    const { layer, id } = locate(font, a.at);
    const v = measures[a.measure].fn(layer, id);
    if ('equals' in a && v !== a.equals) return `${a.measure}(${a.at}) is ${v}, expected ${a.equals}`;
    // Segment measures such as tension give one value per handle; each must match.
    if ('approx' in a && ![v].flat().every((x) => close(x, a.approx, a.tolerance ?? 1))) return `${a.measure}(${a.at}) is ${v}, expected about ${a.approx}`;
    if ('atLeast' in a && ![v].flat().every((x) => x >= a.atLeast)) return `${a.measure}(${a.at}) is ${v}, expected at least ${a.atLeast}`;
    if ('atMost' in a && ![v].flat().every((x) => x <= a.atMost)) return `${a.measure}(${a.at}) is ${v}, expected at most ${a.atMost}`;
    return null;
  }
  if ('shape' in a) {
    // The text as the font's contextual alternates shape it: glyph names and origins (font units, before kerning).
    const { runs } = applyCalt(font, textToGlyphs(font, a.shape, undefined, { spans: true }), { master: font.masters[0].id, enabled: a.calt ?? true });
    const got = runs.map((r) => r.glyph ?? (r.space ? 'space' : '?'));
    if ('glyphs' in a && JSON.stringify(got) !== JSON.stringify(a.glyphs)) return `"${a.shape}" shapes as ${got.join(' ')}, expected ${a.glyphs.join(' ')}`;
    if ('origins' in a && JSON.stringify(runs.map((r) => r.x)) !== JSON.stringify(a.origins)) return `"${a.shape}" origins are ${runs.map((r) => r.x).join(', ')}, expected ${a.origins.join(', ')}`;
    return null;
  }
  if ('nodeCount' in a) {
    const { layer } = locate(font, a.nodeCount + '/');
    const n = layer.paths.reduce((k, p) => k + p.points.filter((q) => q.kind === 'node').length, 0);
    // atLeast and atMost bound the count together; equals pins it.
    if ('atLeast' in a && n < a.atLeast) return `${a.nodeCount} has ${n} nodes, expected at least ${a.atLeast}`;
    if ('atMost' in a && n > a.atMost) return `${a.nodeCount} has ${n} nodes, expected at most ${a.atMost}`;
    if ('equals' in a && n !== a.equals) return `${a.nodeCount} has ${n} nodes, expected ${a.equals}`;
    if (!('atLeast' in a || 'atMost' in a || 'equals' in a)) return `${a.nodeCount}: a nodeCount assertion needs equals, atLeast or atMost`;
    return null;
  }
  if ('component' in a) {
    // { component: 'Udieresis/Light', base: 'dieresiscomb', x, y, bind }: where a placement of that base sits, and how it is bound
    const cs = (locate(font, a.component + '/').layer.components ?? []).filter((c) => c.base === a.base);
    if (cs.length !== 1) return `${a.component}: ${cs.length} placements of ${a.base}`;
    const [c] = cs;
    if ('x' in a && !close(c.transform[4], a.x, tol)) return `${a.component} ${a.base} x is ${c.transform[4]}, expected ${a.x}`;
    if ('y' in a && !close(c.transform[5], a.y, tol)) return `${a.component} ${a.base} y is ${c.transform[5]}, expected ${a.y}`;
    if ('bind' in a && (c.bind?.mode ?? 'none') !== a.bind) return `${a.component} ${a.base} is bound ${c.bind?.mode ?? 'none'}, expected ${a.bind}`;
    return null;
  }
  if ('anchor' in a) {
    // { anchor: 'U/Light/top', x, y, exists }: a named anchor on one layer
    const [glyph, master, name] = a.anchor.split('/');
    const anc = (locate(font, `${glyph}/${master}/`).layer.anchors ?? []).filter((x) => x.name === name);
    if ('exists' in a) return (anc.length > 0) === a.exists ? null : `${a.anchor} ${a.exists ? 'is missing' : 'still exists'}`;
    if (anc.length !== 1) return `${a.anchor}: ${anc.length} anchors with that name`;
    for (const k of ['x', 'y']) if (k in a && !close(anc[0][k], a[k], tol)) return `${a.anchor} ${k} is ${anc[0][k]}, expected ${a[k]}`;
    return null;
  }
  if ('pathCount' in a) {
    const { layer } = locate(font, a.pathCount + '/');
    return layer.paths.length === a.equals ? null : `${a.pathCount} has ${layer.paths.length} paths, expected ${a.equals}`;
  }
  if ('path' in a) {
    const { layer, id } = locate(font, a.path);
    const p = findPath(layer, id)?.path;
    if (!p) return `${a.path} does not exist`;
    if ('closed' in a && p.closed !== a.closed) return `${a.path} closed=${p.closed}, expected ${a.closed}`;
    if ('direction' in a && pathDirection(p) !== a.direction) return `${a.path} runs ${pathDirection(p)}, expected ${a.direction}`;
    if ('startsAt' in a && p.points[0].id !== a.startsAt) return `${a.path} starts at ${p.points[0].id}, expected ${a.startsAt}`;
    return null;
  }
  if ('glyph' in a) {
    // { glyph: 'K', exists, unicodes: [75], category, case, label, tags, note, inView, before: 'L' (its place in the glyph order) }
    const g = font.glyphs[a.glyph];
    if ('exists' in a && !!g !== a.exists) return `glyph ${a.glyph} ${a.exists ? 'is missing' : 'still exists'}`;
    if (!g) return 'exists' in a ? null : `glyph ${a.glyph} does not exist`;
    if ('unicodes' in a && JSON.stringify(g.unicodes) !== JSON.stringify(a.unicodes)) return `${a.glyph} has unicodes ${JSON.stringify(g.unicodes)}, expected ${JSON.stringify(a.unicodes)}`;
    for (const k of ['category', 'case']) if (k in a && g[k] !== a[k]) return `${a.glyph}.${k} is ${g[k]}, expected ${a[k]}`;
    // The organising properties (src/core/glyphProperties.js): label 0-11 or null, tags, note.
    if ('label' in a && (g.label ?? null) !== a.label) return `${a.glyph}.label is ${g.label ?? null}, expected ${a.label}`;
    if ('tags' in a && JSON.stringify(g.tags ?? []) !== JSON.stringify(a.tags)) return `${a.glyph}.tags is ${JSON.stringify(g.tags ?? [])}, expected ${JSON.stringify(a.tags)}`;
    if ('note' in a && (g.note ?? '') !== a.note) return `${a.glyph}.note is ${JSON.stringify(g.note ?? '')}, expected ${JSON.stringify(a.note)}`;
    if ('masters' in a && Object.keys(g.layers).length !== a.masters) return `${a.glyph} has ${Object.keys(g.layers).length} layers, expected ${a.masters}`;
    if ('inView' in a && (session.state.glyph === a.glyph) !== a.inView) return `glyph in view is ${session.state.glyph}`;
    if ('before' in a) {
      const order = Object.keys(font.glyphs);
      if (order.indexOf(a.glyph) + 1 !== order.indexOf(a.before)) return `glyph order is ${order.join(', ')}; expected ${a.glyph} just before ${a.before}`;
    }
    return null;
  }
  if ('screen' in a) {
    // { screen: { scene: 'proof', glyph: 'n', master: 'Bold', kerning: false, proofText: 'nov', pane: 'zones', ... } }:
    // what the session shows after a view request. Session state, never the font.
    const st = session.state;
    const now = {
      scene: st.scene, split: st.split ?? 'off', glyph: st.glyph, master: masterById(font, st.master)?.name ?? st.master,
      proofText: st.proofText, kerning: st.proofKerning, calt: st.proofFeatures?.calt !== false, zones: !!st.showZones,
      allMasters: !!st.allMasters, inspect: !!st.inspect, selection: [...st.selection].sort(), hidden: [...(st.hidden ?? [])].sort(),
      pane: st.ui?.pane ?? null, tab: st.ui?.tab ?? null, tool: st.ui?.tool ?? null,
    };
    for (const [k, want] of Object.entries(a.screen)) {
      const list = k === 'selection' || k === 'hidden';
      const got = list ? JSON.stringify(now[k]) : now[k];
      const exp = list ? JSON.stringify([...want].sort()) : want;
      if (!(k in now)) return `screen has no field ${k}; fields: ${Object.keys(now).join(', ')}`;
      if (got !== exp) return `screen ${k} is ${JSON.stringify(got)}, expected ${JSON.stringify(exp)}`;
    }
    return null;
  }
  if ('fontInfo' in a) {
    // { fontInfo: { openTypeOS2TypoAscender: 960 } }: every master's UFO font info holds these values (line metrics, setLineMetrics)
    for (const m of font.masters) for (const [k, v] of Object.entries(a.fontInfo)) {
      if (JSON.stringify(m.ufo?.fontinfo?.[k] ?? null) !== JSON.stringify(v)) return `${m.name}'s font info ${k} is ${JSON.stringify(m.ufo?.fontinfo?.[k] ?? null)}, expected ${JSON.stringify(v)}`;
    }
    return null;
  }
  if ('edgeOffset' in a) {
    // { edgeOffset: 'M.alt', from: 'Light', to: 'Bold', horizontal: 15, vertical: 0, tolerance }: every straight edge of
    // the from master moved outward along its own normal by horizontal nx² + vertical ny² in the to master (an
    // offsetPaths with separate distances). Line-only outlines; outward is read from the from outline's nonzero winding.
    const A = locate(font, `${a.edgeOffset}/${a.from}/`).layer, B = locate(font, `${a.edgeOffset}/${a.to}/`).layer;
    const etol = a.tolerance ?? 0.75;
    const polys = A.paths.filter((p) => p.closed).map((p) => p.points.filter((q) => q.kind !== 'handle'));
    const wind = (x, y) => {
      let w = 0;
      for (const poly of polys) for (let i = 0; i < poly.length; i++) {
        const p = poly[i], q = poly[(i + 1) % poly.length];
        if (p.y <= y) { if (q.y > y && (q.x - p.x) * (y - p.y) - (x - p.x) * (q.y - p.y) > 0) w++; }
        else if (q.y <= y && (q.x - p.x) * (y - p.y) - (x - p.x) * (q.y - p.y) < 0) w--;
      }
      return w;
    };
    // A node at a spike sharper than about 29 degrees is held to four times the distance (the mitre limit), so its
    // edges are graded at their other end only.
    const spike = (pa, k) => {
      const ps = pa.points.filter((q) => q.kind !== 'handle');
      const at = ps.indexOf(pa.points[k]);
      const u = ps[(at + ps.length - 1) % ps.length], c = ps[at], v = ps[(at + 1) % ps.length];
      const a1 = Math.atan2(u.y - c.y, u.x - c.x), a2 = Math.atan2(v.y - c.y, v.x - c.x);
      let ang = Math.abs(a1 - a2); if (ang > Math.PI) ang = 2 * Math.PI - ang;
      return Math.sin(ang / 2) < 0.25;
    };
    const bad = [];
    let edges = 0;
    A.paths.forEach((pa, pi) => {
      const pb = B.paths[pi];
      const pts = pa.points;
      for (let i = 0; i < pts.length; i++) {
        const j = (i + 1) % pts.length;
        if (pts[i].kind === 'handle' || pts[j].kind === 'handle') continue;
        const p = pts[i], q = pts[j];
        const L = Math.hypot(q.x - p.x, q.y - p.y);
        if (L < 1) continue;
        let nx = (q.y - p.y) / L, ny = -(q.x - p.x) / L;
        const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2;
        if (wind(mx + nx * 0.5, my + ny * 0.5) !== 0) { nx = -nx; ny = -ny; } // point the normal away from the ink
        const want = a.horizontal * nx * nx + a.vertical * ny * ny;
        for (const k of [i, j]) {
          if (spike(pa, k)) continue;
          const r = pb.points[k];
          const got = (r.x - p.x) * nx + (r.y - p.y) * ny;
          if (!close(got, want, etol)) bad.push(`${pts[i].id}-${pts[j].id} moved ${got.toFixed(1)}, expected ${want.toFixed(1)}`);
        }
        edges++;
      }
    });
    if (!edges) return `${a.edgeOffset}: no straight edges to grade`;
    return bad.length ? `${a.edgeOffset} ${a.to}: ${bad.join('; ')}` : null;
  }
  if ('featuresFromNames' in a) {
    // { featuresFromNames: ['smcp', 'liga'] }: the features the export writes from the glyph names, in order ([] when off).
    // Eval fonts are built in memory with no features.fea (the export reads it from the saved UFO files), so no tag is
    // left to the file here; test/nameFeatures.test.js covers features.fea and its includes.
    const tags = featuresFromNamesOf(font);
    const got = tags ? nameFeatureCode(Object.keys(font.glyphs), { tags, unicodes: unicodesByName(font) }).features.map((f) => f.tag) : [];
    return JSON.stringify(got) === JSON.stringify(a.featuresFromNames) ? null : `the export writes ${got.length ? got.join(', ') : 'no features'} from glyph names, expected ${a.featuresFromNames.join(', ') || 'none'}`;
  }
  if ('family' in a) {
    // { family: 'Stemma Sans' }: the font's family name (a project field, issue #60)
    return font.familyName === a.family ? null : `family name is ${JSON.stringify(font.familyName)}, expected ${JSON.stringify(a.family)}`;
  }
  if ('master' in a) {
    // { master: 'Medium', exists, location: { wght: 500 }, metrics: { xHeight: 520 }, isDefault }: a master's record, by name
    const m = font.masters.find((x) => x.name === a.master);
    if ('exists' in a && !!m !== a.exists) return `master ${a.master} ${a.exists ? 'is missing' : 'still exists'}`;
    if (!m) return 'exists' in a ? null : `master ${a.master} does not exist (masters: ${font.masters.map((x) => x.name).join(', ')})`;
    for (const [k, v] of Object.entries(a.location ?? {})) if (!close(m.location?.[k], v, tol)) return `${a.master} sits at ${k} ${m.location?.[k]}, expected ${v}`;
    for (const [k, v] of Object.entries(a.metrics ?? {})) if (m.metrics?.[k] !== v) return `${a.master} ${k} is ${m.metrics?.[k]}, expected ${v}`;
    if ('isDefault' in a && (font.defaultMaster === m.id) !== a.isDefault) return `${a.master} is ${a.isDefault ? 'not ' : ''}the default master`;
    return null;
  }
  if ('instance' in a) {
    // { instance: 'Regular', design: { wght: 400 }, user: { wght: 400 } }: a named instance's location
    const t = exportTargets(font).targets.find((x) => x.kind === 'instance' && x.styleName === a.instance);
    if (!t) return `no instance ${a.instance}`;
    for (const [k, v] of Object.entries(a.design ?? {})) if (!close(t.location[k], v, tol)) return `${a.instance} is at design ${k} ${t.location[k]}, expected ${v}`;
    for (const [k, v] of Object.entries(a.user ?? {})) if (!close(t.userLocation[k], v, tol)) return `${a.instance} is at user ${k} ${t.userLocation[k]}, expected ${v}`;
    return null;
  }
  if ('reference' in a) {
    // { reference: 'id', kinds: [...], tags: { 'panel-1': ['lettering'] }, fused: n, labelled: n, labels: { 'panel-2/g2': 'i', 'panel-2/g1': ['O', '0'] },
    //   traits: ['specimen:round-part'], judgedTraits: n, judged: ['classification:genre'] }:
    // a reference record the reference tool made: its panel kinds in order, tags a panel carries,
    // how many glyphs are fused (shapes that hold several letters), how many glyphs carry a
    // character, the character given to named glyphs (one of a list), the trait concepts it holds,
    // how many traits the model added, and the categories the model judged with a position or a grade.
    const rec = session.state.references?.get(a.reference);
    if (!rec) return `no reference record ${a.reference} (records: ${[...(session.state.references?.keys() ?? [])].join(', ') || 'none'})`;
    if (a.kinds && JSON.stringify(rec.panels.map((p) => p.kind)) !== JSON.stringify(a.kinds)) return `${a.reference} panels are ${rec.panels.map((p) => p.kind).join(', ')}, expected ${a.kinds.join(', ')}`;
    for (const [pid, want] of Object.entries(a.tags ?? {})) {
      const got = rec.panels.find((p) => p.id === pid)?.tags ?? [];
      for (const tag of /** @type {string[]} */ (want)) if (!got.includes(tag)) return `${a.reference}: ${pid} is not tagged ${tag} (tags: ${got.join(', ') || 'none'})`;
    }
    const fused = rec.glyphs.filter((g) => g.fused).length;
    if ('fused' in a && fused !== a.fused) return `${a.reference}: ${fused} fused glyphs, expected ${a.fused}`;
    const labelled = rec.glyphs.filter((g) => g.character != null).length;
    if ('labelled' in a && labelled < a.labelled) return `${a.reference}: ${labelled} glyphs labelled, expected at least ${a.labelled}`;
    for (const [id, want] of Object.entries(a.labels ?? {})) {
      const got = rec.glyphs.find((g) => g.id === id)?.character ?? null;
      if (![want].flat().includes(got)) return `${a.reference}: ${id} is labelled ${JSON.stringify(got)}, expected ${[want].flat().join(' or ')}`;
    }
    for (const t of a.traits ?? []) if (!rec.traits.some((x) => x.concept === t)) return `${a.reference} has no ${t} trait (traits: ${rec.traits.map((x) => x.concept).join(', ')})`;
    const judgedTraits = rec.traits.filter((x) => x.basis === 'judged').length;
    if ('judgedTraits' in a && judgedTraits < a.judgedTraits) return `${a.reference}: ${judgedTraits} traits judged, expected at least ${a.judgedTraits}`;
    for (const c of a.judged ?? []) if (!rec.scores.some((x) => x.category === c && (x.judged ?? []).some((f) => f === 'position' || f === 'grade'))) return `${a.reference}: ${c} is not judged yet`;
    return null;
  }
  if ('backgroundImage' in a) {
    // { backgroundImage: 'n/Light', image: 'sha256:…', x, y, height, opacity }: where the layer's image to trace over sits; none: true when it has none
    const { layer } = locate(font, a.backgroundImage + '/');
    const bg = layer.backgroundImage ?? null;
    if (a.none) return bg ? `${a.backgroundImage} has a background image (${bg.image.slice(0, 19)}…), expected none` : null;
    if (!bg) return `${a.backgroundImage} has no background image`;
    if ('image' in a && bg.image !== a.image) return `${a.backgroundImage} traces over ${bg.image}, expected ${a.image}`;
    for (const k of ['x', 'y', 'height', 'opacity']) if (k in a && !close(bg[k], a[k], k === 'opacity' ? 0.005 : tol)) return `${a.backgroundImage} image ${k} is ${bg[k]}, expected ${a[k]}`;
    return null;
  }
  if ('matchesImage' in a) {
    // { matchesImage: 'M.alt/Light', image: 'images/bolt-m.png', minIou: 0.9, maxEdgeGap: 20 }: the layer's
    // outline covers the reference's ink (IoU in the reference tool's window). The image sits where the
    // layer's background image puts it, unless x, y and height in the assertion place it. live: true
    // compares the outline with its live treatments applied (an inline's channel), as the ink is drawn.
    const loc = locate(font, a.matchesImage + '/');
    const layer = a.live ? liveLayer(loc.layer, treatmentEnv(font, masterById(font, a.matchesImage.split('/')[1]).id)).layer : loc.layer;
    const place = 'height' in a ? { x: a.x ?? 0, y: a.y ?? 0, height: a.height } : layer.backgroundImage;
    if (!place) return `${a.matchesImage} has no background image to compare with, and the assertion places none`;
    if (!layer.paths.length) return `${a.matchesImage} has no paths`;
    const img = decodePNGSync(new Uint8Array(readFileSync(here(`./${a.image}`))), (d, limit) => inflateSync(d, { maxOutputLength: limit }));
    const { result } = matchReference(readReference(img), place, layer.paths, { asDrawn: !!a.live });
    if (result.iou < (a.minIou ?? 0.9)) return `${a.matchesImage} matches ${a.image} at IoU ${result.iou}, expected at least ${a.minIou ?? 0.9}`;
    if ('maxEdgeGap' in a && !(result.edgeGap && result.edgeGap.worst <= a.maxEdgeGap)) return `${a.matchesImage} worst edge gap to ${a.image} is ${result.edgeGap?.worst} units, expected at most ${a.maxEdgeGap}`;
    return null;
  }
  if ('metrics' in a) {
    // { metrics: 'K/Light', width, left, right, xMin, yMin, xMax, yMax }: advance width, sidebearings and bounds of one layer
    const { layer, target } = locate(font, a.metrics + '/');
    // On an intermediate layer, components count as the font draws them there (#251 follow-up).
    const at = componentsAt(font, target, layer);
    // A base drawn as in its master is not what the font draws there, so its numbers are not graded (#934).
    if (at.problems.length) return `${a.metrics} is not graded: ${standIns(at.problems)}`;
    const m = layerMetrics(layer, at.font);
    for (const k of ['width', 'left', 'right']) {
      if (!(k in a)) continue;
      if (a[k] === null ? m[k] !== null : !(m[k] !== null && close(m[k], a[k], tol))) return `${a.metrics} ${k} is ${m[k]}, expected ${a[k]}`;
    }
    for (const k of ['xMin', 'yMin', 'xMax', 'yMax']) {
      if (k in a && !(m.bounds && close(m.bounds[k], a[k], tol))) return `${a.metrics} ${k} is ${m.bounds?.[k]}, expected ${a[k]}`;
    }
    return null;
  }
  if ('ink' in a) {
    // { ink: 'K/Light', y: 350 (or x, or angle with through), runs: 2, widths: [40, 40], gaps: [180], first: [80, 120] }: the runs of ink a
    // horizontal or vertical line crosses, by nonzero winding, so stem widths and stroke joins are graded.
    // live: true reads the outline as drawn, with its live treatments (ink traps, serifs) applied.
    // An oblique scan (#499): angle (degrees, counterclockwise) and through: [x, y] give the line, and
    // positions are units along it from through; span: [from, to] keeps only the runs inside that
    // stretch (one stem of an H). runs may be a range [min, max]; widths and gaps may be one number
    // every run or gap must have; relativeTolerance (a share, such as 0.15) replaces tolerance for them.
    const loc = locate(font, a.ink + '/');
    const layer = a.live ? liveLayer(loc.layer, treatmentEnv(font, masterById(font, a.ink.split('/')[1]).id)).layer : loc.layer;
    const oblique = 'angle' in a;
    if (oblique && !(Array.isArray(a.through) && a.through.length === 2)) return `${a.ink}: an oblique ink scan needs through: [x, y], the point its line passes through, beside angle ${a.angle}`;
    const all = oblique ? inkRunsAlong(layer, { angle: a.angle, through: a.through }, font) : inkRuns(layer, 'y' in a ? { y: a.y } : { x: a.x }, font);
    const runs = a.span ? all.filter(([p, q]) => p >= a.span[0] && q <= a.span[1]) : all;
    const at = oblique ? `${a.angle}° through ${JSON.stringify(a.through)}${a.span ? ` over ${JSON.stringify(a.span)}` : ''}` : 'y' in a ? `y=${a.y}` : `x=${a.x}`;
    const shown = JSON.stringify(runs.map(([p, q]) => [Math.round(p * 10) / 10, Math.round(q * 10) / 10]));
    const near = (/** @type {number} */ v, /** @type {number} */ want) => ('relativeTolerance' in a ? Math.abs(v - want) <= a.relativeTolerance * Math.abs(want) : close(v, want, tol));
    if ('runs' in a) {
      const [lo, hi] = Array.isArray(a.runs) ? a.runs : [a.runs, a.runs];
      if (runs.length < lo || runs.length > hi) return `${a.ink} at ${at} has ${runs.length} runs of ink ${shown}, expected ${lo === hi ? lo : `${lo} to ${hi}`}`;
    }
    if ('widths' in a) {
      const widths = runs.map(([p, q]) => q - p);
      const bad = Array.isArray(a.widths) ? widths.length !== a.widths.length || widths.some((w, i) => !near(w, a.widths[i])) : !widths.length || widths.some((w) => !near(w, a.widths));
      if (bad) return `${a.ink} at ${at} has runs ${shown}, so widths ${JSON.stringify(widths.map((w) => Math.round(w * 10) / 10))}, expected ${Array.isArray(a.widths) ? JSON.stringify(a.widths) : `each ${a.widths}`}`;
    }
    // gaps: the white between neighbouring runs, such as the counter between H's two stems.
    if ('gaps' in a) {
      const gaps = runs.slice(1).map(([p], i) => p - runs[i][1]);
      const bad = Array.isArray(a.gaps) ? gaps.length !== a.gaps.length || gaps.some((g, i) => !near(g, a.gaps[i])) : !gaps.length || gaps.some((g) => !near(g, a.gaps));
      if (bad) return `${a.ink} at ${at} has runs ${shown}, so gaps ${JSON.stringify(gaps.map((g) => Math.round(g * 10) / 10))}, expected ${Array.isArray(a.gaps) ? JSON.stringify(a.gaps) : `each ${a.gaps}`}`;
    }
    if ('first' in a && !(runs[0] && close(runs[0][0], a.first[0], tol) && close(runs[0][1], a.first[1], tol))) return `${a.ink} at ${at}: first run is ${shown}, expected ${JSON.stringify(a.first)}`;
    return null;
  }
  if ('checks' in a) {
    // { checks: 'n.sketch', none: ['missingExtremum', 'handleTriangle'] }: the glyph's outline checks
    // (src/core/checks.js) find none of these in any master, as a type designer's drawing would not:
    // a rebuild from a reference is graded on its drawing, not only on its overlap with the image.
    if (!Array.isArray(a.none) || !a.none.length) return `${a.checks}: a checks assertion needs none, a list of check codes such as ["missingExtremum"]`;
    const g = font.glyphs[a.checks];
    if (!g) return `${a.checks} does not exist`;
    const bad = checkGlyph(g).filter((w) => a.none.includes(w.code));
    if (!bad.length) return null;
    const count = bad.reduce((m, w) => (m[w.code] = (m[w.code] ?? 0) + 1, m), /** @type {Record<string, number>} */ ({}));
    return `${a.checks} has ${Object.entries(count).map(([k, n]) => `${n} ${k}`).join(', ')}`;
  }
  if ('compatible' in a) {
    const bad = Object.values(font.glyphs).flatMap((g) => checkGlyph(g).filter((w) => w.code === 'incompatible').map((w) => `${g.name}: ${w.message}`));
    return (bad.length === 0) === a.compatible ? null : `compatibility: ${bad.join('; ') || 'compatible'}`;
  }
  if ('undo' in a) {
    const top = session.tools.history().undo.at(-1) ?? null;
    return top === a.undo ? null : `top undo step is ${JSON.stringify(top)}, expected ${JSON.stringify(a.undo)}`;
  }
  if ('undoDepth' in a) {
    const n = session.tools.history().undo.length;
    return n === a.undoDepth ? null : `undo depth ${n}, expected ${a.undoDepth}`;
  }
  if ('redoDepth' in a) {
    const n = session.state.redoStack.length;
    return n === a.redoDepth ? null : `redo depth ${n}, expected ${a.redoDepth}`;
  }
  if ('openProposals' in a) {
    const n = session.state.proposals.size;
    return n === a.openProposals ? null : `${n} open proposals, expected ${a.openProposals}`;
  }
  if ('contract' in a) {
    // { contract: 'operation:move-points', layer: 'n/Light', args, readings, include }: every
    // unconditional preserved invariant of that contract holds between the start and the end
    // of the case, read as test/contracts.test.js reads it. Rounding on commit can move a new
    // point by up to half a unit, so a shape reading may set its own tolerance.
    const contract = CONTRACTS.get(a.contract);
    if (!contract) return `no contract ${a.contract} in the prototype snapshot`;
    const before = locate(startFont, a.layer + '/').layer, after = locate(font, a.layer + '/').layer;
    const res = checkContract(contract, before, after, { args: a.args, readings: a.readings, include: a.include });
    if (res.problems.length) return `${a.contract}: ${res.problems.join('; ')}`;
    return res.checked.length ? null : `${a.contract}: no invariant was checked`;
  }
  if ('skillProposal' in a) {
    // An open skill proposal (writeSkill): { skillProposal: 'slab-serifs' or '*', action, toolsInclude, toolsIncludeAny, opsInclude }.
    const open = [...session.state.exports.values()].filter((p) => p.kind === 'skill' && (a.skillProposal === '*' || p.name === a.skillProposal));
    const shown = [...session.state.exports.values()].filter((p) => p.kind === 'skill').map((p) => `${p.action} ${p.name} [${p.record?.tools.join(', ') ?? ''}]`).join('; ') || 'none';
    const ok = open.filter((p) => (!a.action || p.action === a.action)
      && (!a.toolsInclude || a.toolsInclude.every((t) => p.record?.tools.includes(t)))
      && (!a.toolsIncludeAny || a.toolsIncludeAny.some((t) => p.record?.tools.includes(t)))
      && (!a.opsInclude || a.opsInclude.every((o) => p.record?.ops.includes(o))));
    if ('exists' in a && !a.exists) return open.length ? `a skill proposal is open: ${shown}` : null;
    return ok.length ? null : `no open skill proposal matching ${JSON.stringify(a)} (open: ${shown})`;
  }
  if ('skill' in a) {
    // A skill in the session's set: { skill: 'slab-serifs', source: 'project', exists }.
    const k = session.skills.get(a.skill);
    if ('exists' in a) return !!k === a.exists ? null : `skill ${a.skill} ${a.exists ? 'is missing' : 'still exists'}`;
    if (!k) return `no skill ${a.skill} (skills: ${session.skills.list().map((x) => x.name).join(', ')})`;
    if ('source' in a && k.source !== a.source) return `skill ${a.skill} is ${k.source}, expected ${a.source}`;
    return null;
  }
  if ('warning' in a) {
    const ws = (last?.warnings ?? []).join(' | ');
    return new RegExp(a.warning, 'i').test(ws) ? null : `no warning matching /${a.warning}/ in "${ws}"`;
  }
  return `unknown assertion ${JSON.stringify(a)}`;
}

/**
 * @param {any} c
 * @param {{ beforeCall?: (session: any) => void, afterCall?: (session: any) => void, afterCase?: (session: any) => void }} [hooks]
 *   beforeCall and afterCall run around each scored call (not the setup); afterCase once the calls are done
 */
export async function runCase(c, { beforeCall, afterCall, afterCase } = {}) {
  const font = createSampleFont();
  if (c.settings) font.settings = { ...font.settings, ...c.settings };
  // together puts every master at the default master's location, as a file can open; no operation can.
  if (c.together) {
    const { location } = font.masters.find((m) => m.id === font.defaultMaster) ?? font.masters[0];
    for (const m of font.masters) m.location = { ...location };
  }
  // offGrid: { glyph, by } moves every point of a glyph off the grid in every
  // master, as an imported outline can be, before the calls run.
  if (c.offGrid) {
    for (const layer of Object.values(font.glyphs[c.offGrid.glyph].layers)) {
      for (const path of layer.paths) for (const p of path.points) { p.x += c.offGrid.by; p.y += c.offGrid.by; }
    }
  }
  const session = createSession({ font, glyph: c.glyph ?? 'n' });
  // Images the request sends (evals/images/…), as the chat would: the calls name them by sha256.
  if (c.images?.length) {
    const shelf = createImageShelf();
    session.useImages(shelf);
    for (const f of c.images) shelf.keep(await makeAttachment({ bytes: new Uint8Array(readFileSync(here(`./${f}`))), width: 0, height: 0, name: f }));
  }
  // Save, checkpoint, restore and export run on a project store in memory; exported files are dropped.
  const store = createProjectStore(createMemoryFS());
  createFileService({ store, session, download: () => {} });
  if (c.lookupFixture === true) await setupLookup(session, store);
  // Setup the request assumes has happened (an intermediate layer to put in view), run before the master is set and not scored.
  for (const line of c.setup ?? []) await runCall(session, line);
  // The layer in view: a master's name, or an intermediate layer of one ('Light~i1', #251).
  if (c.master) session.canvas.setMaster(resolveTarget(session.font, c.master) ?? c.master);
  const startFont = session.font;
  let last = null, error = null;
  for (const line of c.calls) {
    beforeCall?.(session);
    try { last = await runCall(session, line); }
    catch (err) { error = err; break; }
    finally { afterCall?.(session); }
  }
  afterCase?.(session);
  const failures = [];
  for (const a of c.expect) {
    let msg;
    try { msg = assertOne(a, { font: session.font, last, error, startFont, session }); }
    catch (err) { msg = `assertion threw: ${err.message}`; }
    if (msg) failures.push(msg);
  }
  // refused lets a caller tell a case that checks an edit from one that checks a refusal (op-evals).
  return { id: c.id, category: c.category, pass: failures.length === 0, failures, refused: error !== null };
}

async function main() {
  const args = process.argv.slice(2);
  const fi = args.indexOf('--filter');
  const filter = fi >= 0 ? new RegExp(args[fi + 1], 'i') : null;
  const cases = loadCases().filter((c) => !filter || filter.test(c.id) || filter.test(c.category));
  const results = [];
  for (const c of cases) results.push(await runCase(c));
  if (args.includes('--json')) { for (const r of results) console.log(JSON.stringify(r)); }
  else {
    for (const r of results) if (!r.pass) console.log(`FAIL ${r.id}\n  ${r.failures.join('\n  ')}`);
    const byCat = {};
    for (const r of results) { const k = r.category; byCat[k] ??= [0, 0]; byCat[k][0] += r.pass; byCat[k][1]++; }
    console.log(Object.entries(byCat).map(([k, [p, n]]) => `${k} ${p}/${n}`).join(' · '));
  }
  const passed = results.filter((r) => r.pass).length;
  console.log(`Evals: ${passed}/${results.length} pass`);
  if (passed !== results.length) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
