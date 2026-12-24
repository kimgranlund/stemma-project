// The lint checks behind `npm run validate`, one per rubric rule that a script
// can decide. Each check is
//
//   { name, criteria, scan(input) -> [{ key, message }], input(root) -> what scan reads, bad, expect? }
//
// expect, for a check with several rules, lists a key per rule that `bad` must produce.
//
// scan is pure, so a check's negative control (`bad`, an input it must flag) runs
// without touching the repo: `node scripts/lint/index.mjs --selftest`.
// A violation's key is stable across edits (a name or a file, never a line
// number), so scripts/lint/baseline.json can list the violations main had when
// the check was added; only new ones fail. See the code rubric, sections A to X.

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, dirname, posix } from 'node:path';
// The surfaces module loads every manifest as it is imported, so a broken manifest must become a
// finding of surface-needs, never a crash of the whole lint run.
/** @type {any} */
let surfaces = null;
let surfacesError = '';
try { surfaces = await import('../../src/surfaces/index.js'); } catch (err) { surfacesError = String(/** @type {any} */ (err)?.message ?? err); }

// ------------------------------------------------------------ files

export function walk(dir, { ext = /\.(js|mjs)$/, skip = /\/(vendor|node_modules|fixtures)\// } = {}) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (skip.test(p + '/')) continue;
    if (statSync(p).isDirectory()) out.push(...walk(p, { ext, skip }));
    else if (ext.test(name)) out.push(p);
  }
  return out.sort();
}

/** { file (relative, '/'-separated), text } for every source file under the given folders. */
export function readSources(root, folders) {
  return folders.flatMap((f) => walk(join(root, f))).map((p) => ({ file: relative(root, p).split('\\').join('/'), text: readFileSync(p, 'utf8') }));
}

/** Static imports and dynamic import('...') specifiers of a module's text. */
export function importsOf(text) {
  const out = [];
  const re = /(?:^|\n)\s*(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g;
  let m;
  while ((m = re.exec(text))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

const folderOf = (file) => file.split('/')[1] && file.startsWith('src/') ? (file.split('/').length > 2 ? file.split('/')[1] : '(root)') : null;

// ------------------------------------------------------------ A3, A4, A7, A8, M3: layers

// Which src folders each folder may import from lives in that folder's
// module.json (`mayImport`), with whether it may touch the DOM (`dom`) and
// where it runs (`runsIn`: page, worker, node), and which of its files other
// folders may import (`public`). Imports point down the stack:
// core, then ops (L0), measure (L1), treatments (L2), jobs and tools, the
// agent, the UI. app.js and preview.js, at the root, wire everything together.

const MODULE_KEYS = { id: 'string', layer: 'string', mayImport: 'array', runsIn: 'array', dom: 'boolean', public: 'array', note: 'string' };
const LAYERS = ['foundation', 'L0', 'L1', 'L2', 'L3', 'L4', 'io', 'app', 'ui', 'vendor'];
// A3: the stack, bottom first. A folder may import only folders of its own rank or lower;
// same-rank imports are allowed when listed and acyclic. io sits above L2 (export bakes
// treatments) and below L4 (the agent and the tools save and export). Decision of
// 13 December 2026, docs/design/code-rubric.md.
export const LAYER_RANK = { foundation: 0, vendor: 0, L0: 1, L1: 2, L2: 3, L3: 4, io: 5, L4: 6, ui: 7, app: 8 };
const RUNS_IN = ['page', 'worker', 'node'];
// The files a Web Worker starts from: everything they reach must run in a worker.
const WORKER_ENTRIES = ['src/workers/worker.js', 'src/store/storeWorker.js'];

const existsIn = (root, name) => { try { return statSync(join(root, 'src', name, 'module.json')).isFile(); } catch { return false; } };

/** { folder: manifest } for every folder under src/. A folder with no module.json maps to null. */
export function readModules(root) {
  const out = {};
  for (const name of readdirSync(join(root, 'src'))) {
    if (!statSync(join(root, 'src', name)).isDirectory()) continue;
    let rec = null;
    try { rec = JSON.parse(readFileSync(join(root, 'src', name, 'module.json'), 'utf8')); } catch (err) { if (err.code !== 'ENOENT') rec = { error: err.message }; }
    if (rec === null || typeof rec !== 'object' || Array.isArray(rec)) rec = rec === null && existsIn(root, name) ? { error: 'it must be one JSON object' } : rec;
    out[name] = rec;
  }
  return out;
}

/** The cycles in the mayImport graph, each as a list of folders starting at its alphabetically first one. */
function importCycles(mods) {
  const out = new Map();
  const next = (n) => (Array.isArray(mods[n]?.mayImport) ? mods[n].mayImport.filter((m) => m !== n && Object.hasOwn(mods, m)) : []); // a self-listing is reported on its own
  const walkFrom = (start, n, path) => {
    for (const m of next(n)) {
      if (m === start) {
        const cyc = [...path];
        const i = cyc.indexOf([...cyc].sort()[0]);
        const rot = [...cyc.slice(i), ...cyc.slice(0, i)];
        out.set(rot.join(' -> '), rot);
      } else if (!path.includes(m) && m > start) walkFrom(start, m, [...path, m]);
    }
  };
  for (const n of Object.keys(mods).sort()) walkFrom(n, n, [n]);
  return [...out.values()];
}

/** R3: every src folder has a well-formed module.json, and its mayImport names real folders and its public list names real files. A3: no folder lists one of a higher tier, and the lists hold no cycle. */
const modules = {
  name: 'modules',
  criteria: 'R3 A3',
  input: (root) => ({ mods: readModules(root), files: new Set(walk(join(root, 'src'), { ext: /./, skip: /\/node_modules\// }).map((p) => relative(join(root, 'src'), p).split('\\').join('/'))) }),
  scan({ mods, files }) {
    const out = [];
    for (const [name, rec] of Object.entries(mods)) {
      const at = `src/${name}/module.json`;
      if (!rec) { out.push({ key: `missing ${name}`, message: `${at} is missing. Copy src/core/module.json and set id (${name}), layer (${LAYERS.join(' | ')}), mayImport (the src folders it imports), runsIn (${RUNS_IN.join(' | ')}), dom (true only for code that touches the page) and public (the files other folders may import, [] if none). Rule R3, .claude/rules/modules.md.` }); continue; }
      if (rec.error) { out.push({ key: `json ${name}`, message: `${at} is not JSON: ${rec.error}` }); continue; }
      for (const [k, type] of Object.entries(MODULE_KEYS)) {
        const ok = type === 'array' ? Array.isArray(rec[k]) : typeof rec[k] === type;
        if (!ok && !(k === 'note' && rec[k] === undefined)) out.push({ key: `${name}.${k}`, message: `${at}: ${k} must be a${type === 'array' ? 'n array' : ` ${type}`}` });
      }
      for (const k of Object.keys(rec)) if (!MODULE_KEYS[k]) out.push({ key: `${name}.${k}`, message: `${at}: unknown key ${k} (keys: ${Object.keys(MODULE_KEYS).join(', ')})` });
      if (rec.id !== name) out.push({ key: `${name}.id`, message: `${at}: id is ${rec.id}; it must be the folder name, ${name}` });
      if (typeof rec.layer === 'string' && !LAYERS.includes(rec.layer)) out.push({ key: `${name}.layer`, message: `${at}: layer ${rec.layer} is not one of ${LAYERS.join(', ')}` });
      for (const r of Array.isArray(rec.runsIn) ? rec.runsIn : []) if (!RUNS_IN.includes(r)) out.push({ key: `${name}.runsIn`, message: `${at}: runsIn ${r} is not one of ${RUNS_IN.join(', ')}` });
      for (const m of Array.isArray(rec.mayImport) ? rec.mayImport : []) if (m === name) out.push({ key: `${name}.mayImport.${m}`, message: `${at}: a folder does not list itself in mayImport` });
      else if (!Object.hasOwn(mods, m)) out.push({ key: `${name}.mayImport.${m}`, message: `${at}: mayImport names ${m}, which is not a folder in src/` });
      else if (LAYER_RANK[mods[m]?.layer] > LAYER_RANK[rec.layer]) out.push({ key: `${name}.mayImport.${m}.up`, message: `${at}: ${name} (${rec.layer}) lists ${m} (${mods[m].layer}), a higher tier. Imports point down the stack (${Object.entries(LAYER_RANK).map(([k, v]) => `${k} ${v}`).join(', ')}): move the shared code down, or compose both from a folder above them, as src/kernel/ composes ops and treatments. Rule A3, .claude/rules/layering.md.` });
      const pub = Array.isArray(rec.public) ? rec.public : [];
      for (const f of pub) {
        if (typeof f !== 'string' || f.startsWith('/') || f.split('/').includes('..')) out.push({ key: `${name}.public.${f}`, message: `${at}: public entry ${JSON.stringify(f)} must be a path inside src/${name}/, such as index.js` });
        else if (!files.has(`${name}/${f}`)) out.push({ key: `${name}.public.${f}`, message: `${at}: public lists ${f}, but src/${name}/${f} does not exist. Remove it, or fix the path after a move.` });
      }
      if (new Set(pub).size !== pub.length) out.push({ key: `${name}.public.duplicate`, message: `${at}: public lists a file twice` });
      if (rec.dom && rec.runsIn?.includes('worker')) out.push({ key: `${name}.dom`, message: `${at}: a folder that runs in a worker cannot touch the DOM` });
    }
    for (const cyc of importCycles(mods)) out.push({ key: `cycle ${cyc.join(' -> ')}`, message: `src/*/module.json: the mayImport lists form a cycle, ${[...cyc, cyc[0]].join(' -> ')}. Break it by moving the shared code to the lowest folder (rule A3).` });
    return out;
  },
  bad: {
    mods: {
      core: { id: 'core', layer: 'L9', mayImport: ['nowhere', 'core'], runsIn: ['moon'], dom: false, public: ['model.js', 'gone.js', '../ops/index.js', 'model.js', 3, '/abs.js', 'data.json'], extra: 1 },
      ops: null,
      pathops: { id: 'path', layer: 'L0', mayImport: 'core', runsIn: ['worker'], dom: true },
      draw: { error: 'Unexpected token' },
      measure: { id: 'measure', layer: 'L1', mayImport: ['treatments'], runsIn: ['page'], dom: false, public: [] },
      treatments: { id: 'treatments', layer: 'L2', mayImport: ['select'], runsIn: ['page'], dom: false, public: [] },
      select: { id: 'select', layer: 'L1', mayImport: ['measure'], runsIn: ['page'], dom: false, public: [] },
    },
    files: new Set(['core/model.js', 'core/data.json']),
  },
  expect: ['measure.mayImport.treatments.up', 'cycle measure -> treatments -> select', 'missing ops', 'json draw', 'core.layer', 'core.runsIn', 'core.extra', 'core.mayImport.nowhere', 'core.mayImport.core', 'core.public.gone.js', 'core.public.../ops/index.js', 'core.public.duplicate', 'core.public.3', 'core.public./abs.js', 'pathops.id', 'pathops.mayImport', 'pathops.public', 'pathops.dom'],
};

const layers = {
  name: 'layers',
  criteria: 'A3 A4 A7 A8 M3 R3',
  input: (root) => ({ files: readSources(root, ['src']), modules: readModules(root) }),
  scan({ files, modules: mods }) {
    const out = [];
    const edges = new Map();
    const byFile = new Map(files.map((f) => [f.file, f]));
    const deps = new Map();
    for (const { file, text } of files) {
      const from = folderOf(file);
      const mine = [];
      for (const spec of importsOf(text)) {
        if (!spec.startsWith('.')) continue;
        const target = posix.normalize(posix.join(posix.dirname(file), spec));
        mine.push(target);
        const to = folderOf(target);
        if (!to || to === from) continue;
        const key = `${from} -> ${to}`;
        if (!edges.has(key)) edges.set(key, file);
        const allowed = from === '(root)' ? null : mods[from]?.mayImport;
        if (allowed && !allowed.includes(to)) out.push({ key, message: `${file} imports ${spec}: ${from}/ may import only ${allowed.join(', ') || 'nothing in src'} (src/${from}/module.json)` });
        const pub = mods[to]?.public;
        const rel = target.slice(`src/${to}/`.length);
        if (Array.isArray(pub) && !pub.includes(rel)) out.push({ key: `${from} -> ${to}/${rel}`, message: `${file} imports ${spec}, which src/${to}/module.json does not list in public. Import one of ${pub.join(', ') || '(nothing)'}, or add ${rel} to public if other folders should use it (rule A8).` });
      }
      deps.set(file, mine);
      if (/\b(document|window)\./.test(text) && from !== '(root)' && !mods[from]?.dom) {
        out.push({ key: `dom in ${file}`, message: `${file} touches the DOM, but src/${from}/module.json says dom: false` });
      }
    }
    // R3: what a Web Worker loads must say it runs in a worker. `via` keeps the chain for the message.
    const via = new Map();
    const reached = new Set();
    const visit = (f, from) => {
      const folder = folderOf(f);
      if (folder && !reached.has(folder)) { reached.add(folder); via.set(folder, [from, f].filter(Boolean)); }
      if (via.has(f) || !byFile.has(f)) return; // vendor files are not read, but their folder counts
      via.set(f, from);
      for (const d of deps.get(f) ?? []) visit(d, f);
      if (/import\(\s*[^'"\s]/.test(byFile.get(f).text)) out.push({ key: `worker import in ${f}`, message: `${f} is loaded by a Web Worker and imports a computed path; write the path as a string so the checks can follow it` });
    };
    for (const e of WORKER_ENTRIES) visit(e, null);
    for (const folder of reached) {
      if (folder === '(root)' || !mods[folder] || mods[folder].runsIn?.includes('worker')) continue;
      const [from, to] = via.get(folder);
      out.push({ key: `worker loads ${folder}`, message: `a Web Worker loads src/${folder}/ (${from ?? 'entry'} imports ${to}), but src/${folder}/module.json runsIn does not list worker. Add "worker" to runsIn and set dom: false, or stop importing it from worker code.` });
    }
    return dedupe(out);
  },
  bad: {
    files: [
      { file: 'src/core/x.js', text: "import { a } from '../ops/util.js';\ndocument.body;\n" },
      { file: 'src/workers/worker.js', text: "import '../ui/y.js';\nimport '../vendor/v.js';\nconst m = await import(name);\n" },
      { file: 'src/ui/y.js', text: '' },
    ],
    modules: { core: { mayImport: [], dom: false, runsIn: ['page'] }, ops: { mayImport: [], public: ['index.js'] }, workers: { mayImport: ['core', 'ui', 'vendor'], runsIn: ['worker'] }, ui: { mayImport: [], runsIn: ['page'], dom: true }, vendor: { mayImport: [], runsIn: ['page'] } },
  },
  expect: ['core -> ops', 'core -> ops/util.js', 'dom in src/core/x.js', 'worker loads ui', 'worker loads vendor', 'worker import in src/workers/worker.js'],
};

// ------------------------------------------------------------ N2, N3, S1, S2: ops

const VERBS = ['add', 'insert', 'delete', 'move', 'set', 'convert', 'split', 'join', 'close', 'open', 'reverse', 'align',
  'balance', 'round', 'attach', 'detach', 'bake', 'create', 'rename', 'restore', 'decompose', 'remove', 'correct', 'connect', 'reshape', 'line', 'curve', 'tag', 'nudge', 'tidy', 'transform', 'offset'];

const opNames = {
  name: 'op-names',
  criteria: 'N2 N3',
  input: async () => (await import('../../src/kernel/index.js')).registry.list(),
  scan(ops) {
    const out = [];
    for (const o of ops) {
      const m = o.name.match(/^([a-z]+)([A-Z][A-Za-z]*)$/);
      if (!m) out.push({ key: o.name, message: `${o.name}: an op name is verbNoun in camelCase, such as insertNode` });
      else if (!VERBS.includes(m[1])) out.push({ key: o.name, message: `${o.name}: "${m[1]}" is not one of the op verbs (${VERBS.join(', ')})` });
      else if (m[1] === 'remove' && o.name !== 'removeOverlap') out.push({ key: o.name, message: `${o.name}: use delete; remove is kept for Remove Overlap only` });
    }
    return out;
  },
  bad: [{ name: 'nudge' }, { name: 'removeThing' }],
};

const argNames = {
  name: 'arg-names',
  criteria: 'N4',
  input: async () => { const { registry } = await import('../../src/kernel/index.js'); return registry.names().map((n) => registry.describe(n)); },
  scan(ops) {
    const out = [];
    for (const o of ops) {
      for (const k of Object.keys(o.args?.properties ?? {})) {
        if (/[a-z](Id|Ids)$/.test(k)) out.push({ key: `${o.name}.${k}`, message: `${o.name}: argument ${k} should be id or ids (the kind of thing is in the op name)` });
        // The glyph an op works on is glyph, never name: name is a label of the thing the op makes (an axis, an anchor).
        if (k === 'name' && o.args.properties[k]?.format === 'glyph-name') out.push({ key: `${o.name}.${k}`, message: `${o.name}: the glyph it works on is the argument glyph, not name (keep name in formerArgs for one release)` });
      }
    }
    return out;
  },
  bad: [{ name: 'retract', args: { properties: { handleIds: {} } } }, { name: 'deleteGlyph', args: { properties: { name: { format: 'glyph-name' } } } }],
  expect: ['retract.handleIds', 'deleteGlyph.name'],
};

const opEffects = {
  name: 'op-effects',
  criteria: 'S1',
  input: async () => (await import('../../src/kernel/index.js')).registry.list(),
  scan: (ops) => ops.filter((o) => o.effects.structural && o.masters !== 'all')
    .map((o) => ({ key: o.name, message: `${o.name} is structural but runs in one master; structural edits run in every master` })),
  bad: [{ name: 'addPath', effects: { structural: true }, masters: 'local' }],
};

const opPairs = {
  name: 'op-pairs',
  criteria: 'S2',
  input: async () => { const { registry } = await import('../../src/kernel/index.js'); return registry.names().map((n) => registry.get(n)); },
  scan(ops) {
    const names = new Set(ops.map((o) => o.name));
    return ops.filter((o) => /^(add|insert|create|attach)[A-Z]/.test(o.name)).filter((o) => !(o.inverse && names.has(o.inverse)))
      .map((o) => ({ key: o.name, message: `${o.name} names no inverse op (an \`inverse\` field naming the op that takes it out)` }));
  },
  bad: [{ name: 'addThing' }],
};

// ------------------------------------------------------------ N5: CLI parity

const cliParity = {
  name: 'cli-parity',
  criteria: 'N5',
  input: async () => {
    const { registry } = await import('../../src/kernel/index.js');
    const { createModelTools } = await import('../../src/tools/modelTools.js');
    const { COMMANDS } = await import('../../src/tools/commands.js');
    return { tools: createModelTools(registry).names(), commands: COMMANDS };
  },
  scan: ({ tools, commands }) => tools.filter((t) => !commands.includes(t))
    .map((t) => ({ key: t, message: `model tool ${t} has no CLI command of the same name` })),
  bad: { tools: ['project'], commands: ['save'] },
};

// ------------------------------------------------------------ N6: unique exports

function exportedNames(text) {
  const names = [];
  const re = /(?:^|\n)export\s+(?:async\s+)?(?:function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/g;
  let m;
  while ((m = re.exec(text))) names.push(m[1]);
  return names;
}

const uniqueExports = {
  name: 'unique-exports',
  criteria: 'N6',
  input: (root) => readSources(root, ['src']),
  scan(files) {
    const where = new Map();
    for (const { file, text } of files) for (const n of exportedNames(text)) where.set(n, [...(where.get(n) ?? []), file]);
    // register, plan and apply are interfaces: every ops file registers, every treatment plans and applies.
    return [...where].filter(([n, fs]) => fs.length > 1 && !['register', 'plan', 'apply'].includes(n))
      .map(([n, fs]) => ({ key: n, message: `${n} is exported by ${fs.join(' and ')}; one name, one meaning` }));
  },
  bad: [{ file: 'src/a/x.js', text: 'export function f() {}\n' }, { file: 'src/b/y.js', text: 'export function f() {}\n' }],
};

// ------------------------------------------------------------ M4, C5: duplicates

/** Named functions with their bodies: function f(...) { ... } and const f = (...) => ... */
export function functionsOf(text) {
  const out = [];
  const re = /(?:^|\n)[ \t]*(?:export\s+)?(?:async\s+)?(?:function\s+([A-Za-z_$][\w$]*)\s*\(|(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\([^)]*\)\s*=>)/g;
  let m;
  while ((m = re.exec(text))) {
    const name = m[1] ?? m[2];
    let i = re.lastIndex;
    // the body: a brace block, or an arrow's expression to the end of its line
    const open = text.indexOf('{', i);
    const eol = text.indexOf('\n', i);
    let body;
    if (m[2] && (open < 0 || (eol >= 0 && eol < open))) body = text.slice(i, eol < 0 ? text.length : eol);
    else {
      let depth = 0, j = open;
      for (; j < text.length; j++) { if (text[j] === '{') depth++; else if (text[j] === '}' && --depth === 0) break; }
      body = text.slice(open, j + 1);
    }
    out.push({ name, body });
  }
  return out;
}

const duplicates = {
  name: 'duplicates',
  criteria: 'M4 I4 C5',
  input: (root) => readSources(root, ['src']),
  scan(files) {
    const seen = new Map();
    for (const { file, text } of files) {
      for (const { name, body } of functionsOf(text)) {
        const norm = body.replace(/\/\/[^\n]*/g, '').replace(/\s+/g, ' ').trim();
        if (norm.length < 60) continue;
        seen.set(norm, [...(seen.get(norm) ?? []), `${name}@${file}`]);
      }
    }
    return [...seen.values()].filter((w) => w.length > 1)
      .map((w) => ({ key: w[0].split('@')[0], message: `the same function body is in ${w.join(', ')}` }));
  },
  bad: [0, 1].map((i) => ({ file: `src/m${i}.js`, text: "function esc(s) { return String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;' }[c])); }\n" })),
};

// ------------------------------------------------------------ W4: unused exports

const unusedExports = {
  name: 'unused-exports',
  criteria: 'W4',
  input: (root) => ({ src: readSources(root, ['src']), users: readSources(root, ['src', 'test', 'scripts', 'evals', 'gateway']) }),
  scan({ src, users }) {
    const used = new Set();
    const whole = new Set();
    for (const { file, text } of users) {
      const re = /import\s*(?:(\w+)\s*,?\s*)?(?:\{([^}]*)\}|\*\s+as\s+\w+)?\s*from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|export\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g;
      let m;
      while ((m = re.exec(text))) {
        const spec = m[3] ?? m[4] ?? m[6];
        const target = posix.normalize(posix.join(posix.dirname(file), spec));
        const list = m[2] ?? m[5];
        if (!list) { whole.add(target); continue; }
        for (const part of list.split(',')) {
          const n = part.trim().split(/\s+as\s+/)[0];
          if (n) used.add(`${target}#${n}`);
        }
      }
    }
    // export * from './x.js' passes every name through: a name used from the barrel is used in x.js.
    const star = [];
    for (const { file, text } of users) {
      for (const m of text.matchAll(/export\s*\*\s*from\s*['"]([^'"]+)['"]/g)) star.push([file, posix.normalize(posix.join(posix.dirname(file), m[1]))]);
    }
    for (let changed = true; changed;) {
      changed = false;
      for (const [barrel, inner] of star) {
        if (whole.has(barrel) && !whole.has(inner)) { whole.add(inner); changed = true; }
        for (const key of [...used]) {
          if (!key.startsWith(`${barrel}#`)) continue;
          const k = `${inner}#${key.slice(barrel.length + 1)}`;
          if (!used.has(k)) { used.add(k); changed = true; }
        }
      }
    }
    const out = [];
    for (const { file, text } of src) {
      if (whole.has(file)) continue;
      for (const n of exportedNames(text)) {
        if (used.has(`${file}#${n}`)) continue;
        // used inside its own file still counts as dead as an export, but not as dead code
        out.push({ key: `${file}#${n}`, message: `${file} exports ${n}, which nothing imports` });
      }
    }
    return out;
  },
  // A barrel passes names through, but only the names someone imports from it: lonely stays unused.
  bad: (() => {
    const src = [
      { file: 'src/a.js', text: 'export function lonely() {}\nexport function used() {}\n' },
      { file: 'src/b.js', text: "export * from './a.js';\n" },
    ];
    return { src, users: [...src, { file: 'src/c.js', text: "import { used } from './b.js';\n" }] };
  })(),
  expect: ['src/a.js#lonely'],
};

// ------------------------------------------------------------ C1, C4, I3, A1: greps

const deps = {
  name: 'deps',
  criteria: 'C1',
  input: (root) => JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')),
  scan: (pkg) => Object.keys(pkg.dependencies ?? {}).map((d) => ({ key: d, message: `runtime dependency ${d}: Stemma has none unless Kim approves one` })),
  bad: { dependencies: { leftpad: '1.0.0' } },
};

const silentCatch = {
  name: 'silent-catch',
  criteria: 'C4',
  input: (root) => readSources(root, ['src']),
  scan: (files) => files.flatMap(({ file, text }) => [...text.matchAll(/catch\s*(\([^)]*\))?\s*\{\s*\}/g)]
    .map(() => ({ key: file, message: `${file}: an empty catch with no comment saying why` }))),
  bad: [{ file: 'src/a.js', text: 'try { f(); } catch {}\n' }],
};

/**
 * The calls to addEventListener in a source file, each with its argument text (strings,
 * template literals and comments skipped while matching brackets).
 * @param {string} text
 */
export function listenerCalls(text) {
  const out = [];
  for (const m of text.matchAll(/addEventListener\(/g)) {
    let depth = 0, i = m.index + m[0].length - 1, quote = null, line = false, block = false;
    const commas = [];
    for (; i < text.length; i++) {
      const c = text[i], n = text[i + 1];
      if (line) { if (c === '\n') line = false; continue; }
      if (block) { if (c === '*' && n === '/') { block = false; i++; } continue; }
      if (quote) { if (c === '\\') i++; else if (c === quote) quote = null; continue; }
      if (c === '/' && n === '/') { line = true; continue; }
      if (c === '/' && n === '*') { block = true; continue; }
      if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
      if ('([{'.includes(c)) depth++;
      else if (')]}'.includes(c)) { depth--; if (depth === 0) break; }
      else if (c === ',' && depth === 1) commas.push(i);
    }
    const args = text.slice(m.index + m[0].length, i);
    const third = commas.length >= 2 ? text.slice(commas[1] + 1, i) : '';
    const receiver = text.slice(Math.max(0, m.index - 30), m.index).match(/([\w$]+)\??\.$/)?.[1] ?? null;
    out.push({ args, third, receiver, line: text.slice(0, m.index).split('\n').length });
  }
  return out;
}

/** The text with its comments taken out (roughly: a // inside a string is kept when a : or \\ comes before it). @param {string} text */
const withoutComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\'"`])\/\/.*$/gm, '$1');

// P7: a listener at a render edge goes with its mount's dispose, through an AbortSignal (the
// options object names signal, or is the mount's own { signal } object, spelled on).
// A file that exports a mount (mount*, or a create* that adds listeners) hands back a dispose
// (a property or method named dispose, not the word in a comment) or takes its owner's signal.
const MOUNT_EXPORT = /export\s+(?:async\s+)?(?:function\s+|const\s+)(mount[A-Z]\w*|create[A-Z]\w*)/g;
const listenerSignal = {
  name: 'listener-signal',
  criteria: 'P7',
  input: (root) => readSources(root, ['src/ui', 'src/canvas']).concat(readSources(root, ['src/agent']).filter((f) => /^src\/agent\/(chatPanel|chatSettings)\.js$/.test(f.file))),
  scan: (files) => files.flatMap(({ file, text }) => {
    const calls = listenerCalls(text);
    const missing = calls
      // An abort listener on the signal itself is how dispose() reaches a subscription.
      .filter((c) => c.receiver !== 'signal' && !/\bsignal\b/.test(c.third) && c.third.trim() !== 'on')
      .map((c) => ({ key: `${file}:${c.line}`, message: `${file}:${c.line}: addEventListener without an AbortSignal; pass { signal } from the mount's AbortController, so dispose() removes it` }));
    const code = withoutComments(text);
    const mounts = [...code.matchAll(MOUNT_EXPORT)].map((m) => m[1]).filter((n) => n.startsWith('mount') || calls.length);
    const stops = /\bdispose\s*[:(]|\bdispose\s*=|return render\(/.test(code) || /export\s+function\s+(?:mount|create)\w*\(\{[^)]*\bsignal\b/.test(code);
    return mounts.length && !stops ? [...missing, { key: `${file}:dispose`, message: `${file}: a mount (${mounts.join(', ')}) that returns no dispose (P7); return one that aborts its listeners and stops its effects` }] : missing;
  }),
  bad: [
    { file: 'src/ui/a.js', text: "el.addEventListener('click', () => go(1, 2));\nel.addEventListener('keydown', f, { once: true });\nel.addEventListener('input', f, { signal });\nsignal.addEventListener('abort', stop);\nexport function mountThing() {}\n" },
    // The word in a comment is not a dispose.
    { file: 'src/ui/b.js', text: "// dispose() would go here\nexport function mountOther() { return {}; }\n" },
    // A create* that adds listeners is a mount too, and so is an exported const.
    { file: 'src/ui/c.js', text: "export function createBar(el) { el.addEventListener('x', f, { signal: s }); return {}; }\n" },
    { file: 'src/ui/d.js', text: "export const mountArrow = () => ({});\n" },
  ],
  expect: ['src/ui/a.js:1', 'src/ui/a.js:2', 'src/ui/a.js:dispose', 'src/ui/b.js:dispose', 'src/ui/c.js:dispose', 'src/ui/d.js:dispose'],
};

const noIndexAddress = {
  name: 'no-index-address',
  criteria: 'I3',
  input: (root) => readSources(root, ['src/agent', 'src/ui', 'src/canvas']),
  scan: (files) => files.flatMap(({ file, text }) => [...text.matchAll(/\.points\[\s*\d+\s*\]/g)]
    .map(() => ({ key: file, message: `${file}: a point read by a fixed index; address points by id` }))),
  bad: [{ file: 'src/agent/a.js', text: 'const p = path.points[3];\n' }],
};

const noDirectGeometry = {
  name: 'no-direct-geometry',
  criteria: 'A1',
  input: (root) => readSources(root, ['src/agent', 'src/ui', 'src/canvas', 'src/select', 'src/measure', 'src/workers', 'src/draw']),
  scan: (files) => files.flatMap(({ file, text }) => [...text.matchAll(/\.(paths|points|components)\s*=(?!=)|\.(x|y)\s*(?:\+|-)?=(?!=)/g)]
    .filter(() => !/^src\/workers\/snapshot\.js$/.test(file))
    .map((m) => ({ key: `${file}:${m[1] ?? m[2]}`, message: `${file}: writes .${m[1] ?? m[2]} directly; change geometry with an L0 op` }))),
  bad: [{ file: 'src/agent/a.js', text: 'layer.paths = [];\n' }],
};

// ------------------------------------------------------------ P1: signal-writes

// Only the session writes state; the view state's signals are copies of it, set in one place.
// Three rules, each keyed by file and rule:
//   state  - session.state written (assigned, or a list or map changed in place) outside src/agent/,
//            the session's own folder: other code calls a session method that writes and emits.
//   solid  - Solid imported outside the render edges (src/ui/, src/canvas/, src/app.js,
//            src/agent/chatPanel.js), so nothing below the screen can make or set a signal.
//   root   - a signal seeded from the session's state outside src/ui/viewState.js, the one bridge
//            that copies the state roots into signals on each emit.
// Reads through an alias (const s = session.state; s.log.push(...)) are not seen; review catches those.
const RENDER_EDGES = /^src\/(ui|canvas)\/|^src\/app\.js$|^src\/agent\/chatPanel\.js$/;
const STATE_WRITE = /\bsession\.state\.([A-Za-z_$][\w$]*)(?:\s*(?:[+\-*/]?=(?!=)|\+\+|--)|\.(?:push|pop|shift|unshift|splice|sort|reverse|delete|set|add|clear)\()/g;
const signalWrites = {
  name: 'signal-writes',
  criteria: 'P1',
  input: (root) => readSources(root, ['src']),
  scan: (files) => files.flatMap(({ file, text }) => {
    const out = [];
    if (!file.startsWith('src/agent/')) for (const m of text.matchAll(STATE_WRITE)) out.push({ key: `${file} state`, message: `${file}: writes session.state.${m[1]}; only the session writes its state, so call a session method that writes and emits` });
    if (!RENDER_EDGES.test(file) && importsOf(text).some((s) => /\/vendor\/solid\//.test(s))) out.push({ key: `${file} solid`, message: `${file}: imports Solid outside the render edges; signals are made and read only in src/ui/, src/canvas/ and src/app.js` });
    if (file !== 'src/ui/viewState.js') for (const m of text.matchAll(/\bcreateSignal\s*\(([^;]*?\bstate\b[^;]*?)\)/g)) out.push({ key: `${file} root`, message: `${file}: a signal seeded from the session's state (${m[1].trim().slice(0, 40)}); state roots live in src/ui/viewState.js, set from the session's emits` });
    return out;
  }),
  bad: [
    { file: 'src/store/a.js', text: 'session.state.log.push({ tool: "x" });\nsession.state.glyph = "n";\n' },
    { file: 'src/export/b.js', text: "import { createSignal } from '../vendor/solid/solid-js/solid.js';\n" },
    { file: 'src/ui/c.js', text: 'const [g, setG] = createSignal(session.state.glyph);\n' },
  ],
  expect: ['src/store/a.js state', 'src/export/b.js solid', 'src/ui/c.js root'],
};

// ------------------------------------------------------------ N1: glossary

export const UFO_ONLY = /\b(contours?|offcurves?|off-curve points?|glif|glyph ?sets?)\b/i;

// Folders whose job is the file formats, where the UFO words are the right ones (rule N1).
const UFO_FOLDERS = /^src\/(store|formats|vendor)\//;

/**
 * The string literals of a JS source file that may be prose, in one pass that tracks comments,
 * quotes, regex literals and nested template literals. Returns [{ line, text }]; a template's
 * ${...} parts read as "…", and a template nested inside one is its own string. Strings that look
 * like ids or paths (one lower-case word or a module path, such as 'contour' or './schemes/contour.json') are left out.
 */
export function proseStrings(src) {
  const out = [];
  const isId = (s) => /^[a-z.@/][\w:.\-/#@]*$/.test(s) || s.trim() === ''; // ids, paths and import specifiers
  const unescape = (s) => s.replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\(.)/g, '$1');
  const push = (text, line) => { const t = unescape(text); if (!isId(t)) out.push({ line, text: t }); };
  let i = 0, line = 1;
  const n = src.length;
  // Code-mode stack: each entry is the brace depth of a `${` code part, or null for the top level.
  const stack = [];
  let prev = ''; // last significant code token character, for the regex-literal guess
  const regexAllowed = () => prev === '' || /[(,=:[!&|?{};+\-*%<>~^]$/.test(prev) || /\b(return|typeof|case|in|of|void|delete|throw|yield|await|else|do)$/.test(prev);
  function template(startLine) {
    // At the char after the opening backtick. Reads to the closing backtick.
    let text = '';
    while (i < n) {
      const c = src[i];
      if (c === '\\') { text += src.slice(i, i + 2); i += 2; continue; }
      if (c === '\n') line++;
      if (c === '`') { i++; push(text, startLine); return; }
      if (c === '$' && src[i + 1] === '{') { i += 2; text += '…'; code(true); continue; }
      text += c; i++;
    }
    push(text, startLine);
  }
  function code(inTemplate) {
    let depth = 0;
    while (i < n) {
      const c = src[i], d = src[i + 1];
      if (c === '\n') { line++; i++; continue; }
      if (/\s/.test(c)) { i++; continue; }
      if (c === '/' && d === '/') { while (i < n && src[i] !== '\n') i++; continue; }
      if (c === '/' && d === '*') { const end = src.indexOf('*/', i + 2); const stop = end < 0 ? n : end + 2; line += (src.slice(i, stop).match(/\n/g) ?? []).length; i = stop; continue; }
      if (c === "'" || c === '"') {
        const q = c, startLine = line; let text = ''; i++;
        while (i < n && src[i] !== q && src[i] !== '\n') { if (src[i] === '\\') { text += src.slice(i, i + 2); i += 2; } else text += src[i++]; }
        i++; push(text, startLine); prev = 'a'; continue;
      }
      if (c === '`') { const startLine = line; i++; template(startLine); prev = 'a'; continue; }
      if (c === '/' && regexAllowed()) {
        i++; let inClass = false;
        while (i < n && src[i] !== '\n') { const r = src[i]; if (r === '\\') { i += 2; continue; } if (r === '[') inClass = true; else if (r === ']') inClass = false; else if (r === '/' && !inClass) break; i++; }
        i++; while (i < n && /[a-z]/.test(src[i])) i++; prev = 'a'; continue;
      }
      if (c === '{') depth++;
      if (c === '}') { if (inTemplate && depth === 0) { i++; return; } depth--; }
      if (/[\w$]/.test(c)) { let w = ''; while (i < n && /[\w$]/.test(src[i])) w += src[i++]; prev = w; continue; }
      prev = c; i++;
    }
  }
  code(false);
  return out;
}

const glossary = {
  name: 'glossary',
  criteria: 'N1',
  input: async (root) => {
    const { registry } = await import('../../src/kernel/index.js');
    const { schemes } = await import('../../src/vocab/index.js');
    return {
      ops: registry.list().map((o) => ({ key: `op ${o.name}`, text: o.summary })),
      labels: schemes.flatMap((s) => [{ key: `scheme ${s.id}`, text: [s.prefLabel, s.definition].filter(Boolean).join(' / ') }, ...(s.concepts ?? []).map((c) => ({ key: `concept ${c.id}`, text: [c.prefLabel, c.definition, c.scopeNote].filter(Boolean).join(' / ') }))]),
      // Messages, labels and help the designer or the agent reads, in every folder but the format ones.
      strings: readSources(root, ['src']).filter((f) => !UFO_FOLDERS.test(f.file))
        .flatMap((f) => proseStrings(f.text).map((x) => ({ key: `text ${f.file}`, where: `${f.file}:${x.line}`, text: x.text }))),
      // Keys of the results the agent's tools return: the model reads them as words too.
      keys: readSources(root, ['src/agent', 'src/tools']).flatMap((f) => resultKeys(f.file, f.text)),
    };
  },
  scan: ({ ops, labels, strings = [], keys = [] }) => [...ops, ...labels, ...strings, ...keys].filter((x) => UFO_ONLY.test(x.text))
    .map((x) => ({ key: x.key, message: `${x.where ?? x.key}: "${x.text.match(UFO_ONLY)[0]}" is a UFO word; say it the Glyphs way (path, handle) and keep the UFO word as an altLabel` })),
  bad: {
    ops: [{ key: 'op x', text: 'Reverse a contour.' }],
    labels: [],
    strings: proseStrings("// a contour in a comment is fine\nconst id = 'contour';\nshow(tpl`<Show fallback=${tpl`<p>Select closed contours</p>`}>`);\n").map((x) => ({ key: 'text src/ui/x.js', where: `src/ui/x.js:${x.line}`, text: x.text })),
    keys: resultKeys('src/agent/x.js', '// contours: in a comment is fine\nreturn {\n  contours: r.contours.map(f),\n};\n'),
  },
  expect: ['op x', 'text src/ui/x.js', 'key src/agent/x.js'],
};

/** Object keys written as `name:` in code (comments left out), as glossary entries. */
function resultKeys(file, text) {
  return text.split('\n').flatMap((line, i) => {
    const code = line.replace(/\/\/.*$/, '');
    return [...code.matchAll(/(?:^|[{,])\s*([A-Za-z_$][\w$]*)\s*:(?!:)/g)].map((m) => ({ key: `key ${file}`, where: `${file}:${i + 1}`, text: m[1] }));
  });
}

function dedupe(list) {
  const seen = new Set();
  return list.filter((v) => { const k = `${v.key}|${v.message}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

// ------------------------------------------------------------ N9: the engineering glossary (issue #416)

/**
 * The rows of docs/glossary.md's table: { term, home, aliases, retired }. Aliases in backticks are code
 * spellings (a JSON key, a CSS property) that live in their home file, so they are kept apart from words.
 */
export function glossaryRows(text) {
  const rows = text.split('\n').filter((l) => /^\|/.test(l) && !/^\|\s*-/.test(l)).map((l) => l.replace(/^\|\s*|\s*\|\s*$/g, '').split(/\s*\|\s*/));
  if (!rows.length) return [];
  const head = rows[0].map((h) => h.toLowerCase());
  const col = (name) => head.indexOf(name);
  const list = (cell = '') => cell.split(/[;,]\s*/).map((s) => s.trim()).filter(Boolean);
  return rows.slice(1).map((r) => {
    const aliases = list(r[col('aliases')]);
    return {
      term: (r[col('term')] ?? '').trim().toLowerCase(),
      home: (r[col('home')] ?? '').replace(/`/g, '').trim(),
      words: aliases.filter((a) => !a.startsWith('`')).map((a) => a.toLowerCase()),
      code: aliases.filter((a) => a.startsWith('`')),
      retired: list(r[col('retired')]).map((a) => a.toLowerCase()),
    };
  });
}

// Where a retired phrase must not come back: the code, the scripts, the tests and every doc an agent reads.
const TERM_FOLDERS = ['src', 'scripts', 'test', 'docs', 'evals', 'gateway', 'bin', '.claude/rules'];
const TERM_FILES = ['README.md', 'CLAUDE.md', 'AGENTS.md', 'index.html'];
const TERM_SKIP = /^docs\/glossary\.md$/;

const terms = {
  name: 'terms',
  criteria: 'N9',
  input: async (root) => {
    const { schemes } = await import('../../src/vocab/index.js');
    const designer = new Set();
    for (const s of schemes) for (const c of [s, ...(s.concepts ?? [])])
      for (const l of [c.prefLabel, ...(c.altLabel ?? []), ...(c.hiddenLabel ?? [])].filter(Boolean)) designer.add(l.toLowerCase());
    const files = [...TERM_FOLDERS.flatMap((f) => walk(join(root, f), { ext: /\.(m?js|cjs|md|json|css|html)$/, skip: /\/(vendor|node_modules|fixtures|runs|replay)\// })), ...TERM_FILES.map((f) => join(root, f))]
      .map((p) => relative(root, p).split('\\').join('/')).filter((f) => !TERM_SKIP.test(f))
      .flatMap((file) => { try { return [{ file, text: readFileSync(join(root, file), 'utf8') }]; } catch { return []; } }); // a listed root file may be absent
    // A home is one or more paths; a glob's folder part must exist.
    const homeMissing = (home) => home.split(/,\s*/).filter(Boolean).filter((h) => !existsSync(join(root, h.split('*')[0])));
    const rows = glossaryRows(readFileSync(join(root, 'docs', 'glossary.md'), 'utf8')).map((r) => ({ ...r, missing: homeMissing(r.home) }));
    return { rows, designer: [...designer.keys()], files };
  },
  scan: ({ rows, designer, files }) => {
    const out = [];
    const owner = new Map(); // word -> the term it means
    const claim = (word, term) => {
      if (owner.has(word) && owner.get(word) !== term) out.push({ key: `two senses: ${word}`, message: `docs/glossary.md: "${word}" means both ${owner.get(word)} and ${term}; give one of them another word and retire the old phrase` });
      else owner.set(word, term);
    };
    const seen = new Set();
    for (const r of rows) {
      if (seen.has(r.term)) out.push({ key: `twice: ${r.term}`, message: `docs/glossary.md: "${r.term}" has two rows; one term, one meaning` });
      seen.add(r.term);
      if (!r.home) out.push({ key: `no home: ${r.term}`, message: `docs/glossary.md: "${r.term}" names no home; say which file or folder defines it` });
      for (const h of r.missing ?? []) out.push({ key: `no home: ${r.term}`, message: `docs/glossary.md: "${r.term}" is homed at ${h}, which does not exist` });
      for (const w of [r.term, ...r.words]) claim(w, r.term);
      for (const w of [r.term, ...r.words]) if (designer.includes(w) && !r.home.startsWith('src/vocab/schemes/'))
        out.push({ key: `designer word: ${w}`, message: `docs/glossary.md: "${w}" is a designer word in src/vocab/schemes/; keep its designer sense and name the scheme as its home, or call the engineering thing something else` });
    }
    const retired = rows.flatMap((r) => r.retired.map((p) => ({ p, term: r.term, re: new RegExp(`(^|[^\\w-])${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/'/g, "['’]")}(?![\\w-])`, 'i') })));
    for (const { file, text } of files) text.split('\n').forEach((line, i) => {
      for (const { p, term, re } of retired) if (re.test(line))
        out.push({ key: `retired in ${file}`, message: `${file}:${i + 1}: "${p}" is a retired sense; say it as docs/glossary.md says (${term} keeps its one meaning)` });
    });
    return out;
  },
  bad: {
    rows: glossaryRows([
      '| Term | Meaning | Home | Aliases | Retired |', '|---|---|---|---|---|',
      `| surface | a deployment | \`src/surfaces/\` | | tool ${'surface'} |`,
      '| surface | a painted pane | `src/ui/` | | |',
      '| tool table | the tools | `src/tools/` | shared tools | |',
      '| tool list | the model tools | `src/tools/` | shared tools | |',
      '| layer | a module rank | `src/*/module.json` | | |',
      // Good parts, which exact keeps unflagged: a code alias shared by two rows, a designer word homed at its scheme.
      '| tier | a module rank | `src/*/module.json` | `layer` | |',
      '| material layer | base or overlay | `src/ui/uiMaterial.js` | `layer` | |',
      '| part | an anatomy part | `src/vocab/schemes/anatomy.json` | | |',
      '| door | an entry | `src/gone/` | | |',
    ].join('\n')).map((r) => ({ ...r, missing: r.home === 'src/gone/' ? ['src/gone/'] : [] })),
    designer: ['layer', 'part'],
    files: [
      { file: 'src/tools/INDEX.md', text: `The tool ${'surface'} every caller shares.\n` },
      { file: 'src/ui/uiMaterial.js', text: '// a material layer, base or overlay; the surface manifest; a tool-surface-ish word\nconst x = { layer: "base" };\n' },
    ],
  },
  exact: true,
  expect: ['twice: surface', 'two senses: shared tools', 'designer word: layer', 'no home: door', 'retired in src/tools/INDEX.md'],
};

// ------------------------------------------------------------ F5: rule text has one home (issue #414)

const normText = (t) => t.replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * What a rules file says that the rubric must not copy: each rule's opening sentences, read on until they
 * reach eight words (so a short first sentence still counts), and the file's intro paragraph under its title.
 * Returns [{ id, sentence }]; the intro's id is `intro`.
 */
export function ruleSentences(text) {
  const opening = (body) => {
    // A sentence ends at a period followed by a space or the end, never inside a name such as CLAUDE.md.
    const parts = body.split(/(?<=\.)\s+/);
    let out = '';
    for (const p of parts) { out = `${out} ${p}`.trim(); if (out.split(/\s+/).length >= 8) break; }
    return normText(out);
  };
  const rules = [...text.matchAll(/^- \*\*([A-Z]\d+)\b[^*]*\*\*\s*(.+)$/gm)].map((m) => ({ id: m[1], sentence: opening(m[2]) }));
  const intro = text.replace(/^---[\s\S]*?---\n/, '').split(/\n\s*\n/).map((p) => p.trim()).find((p) => p && !p.startsWith('#') && !p.startsWith('-'));
  if (intro) rules.push({ id: 'intro', sentence: opening(intro) });
  return rules.filter((r) => r.sentence.split(' ').length >= 8);
}

const rubricRules = {
  name: 'rubric-rules',
  criteria: 'F5',
  input: (root) => ({
    rubric: readFileSync(join(root, 'docs', 'design', 'code-rubric.md'), 'utf8'),
    rules: readdirSync(join(root, '.claude', 'rules')).filter((f) => f.endsWith('.md')).flatMap((f) => ruleSentences(readFileSync(join(root, '.claude', 'rules', f), 'utf8')).map((r) => ({ ...r, file: f }))),
  }),
  scan: ({ rubric, rules }) => {
    const out = [];
    rubric.split('\n').forEach((line, i) => {
      const m = line.match(/^\|\s*([A-Z]\d+)\s*\|/);
      if (m) out.push({ key: `row ${m[1]}`, message: `docs/design/code-rubric.md:${i + 1}: a table row for ${m[1]}; a rule's text lives only in .claude/rules/, so name the rule file and keep the reasons here` });
    });
    const flat = normText(rubric);
    for (const r of rules) if (flat.includes(r.sentence))
      out.push({ key: `copy ${r.file} ${r.id}`, message: `docs/design/code-rubric.md copies ${r.id === 'intro' ? 'the intro' : `${r.id}'s text`} from .claude/rules/${r.file}; link to the rule instead` });
    return out;
  },
  bad: {
    rubric: [
      '| Id | Severity | Passes when |', '| --- | --- | --- |',
      '| A1 | Blocker | Font data changes only through the registry. |',
      '| F3 | Major | The public API block matches. |',
      'An edit is { op, args }. Routing is **one envelope**, the same from the canvas, the CLI and a worker everywhere.',
      'A thread changes one folder freely, and shared contracts go first alone.',
      'The root AGENTS.md routes. Every folder has an INDEX.md file kept current.',
      'Only L0 ops change geometry, and imports point down the stack always.',
      // Good parts, which exact keeps unflagged: a bare id in prose, a practice table keyed by name, a short shared phrase, a paraphrase.
      'A1 came from the first cleanup slice.', 'Why: an edit is data so it can be replayed.', '| **Checks that bite** | the prototype |', 'An edit is data.',
    ].join('\n'),
    rules: ruleSentences([
      '---', 'paths:', '  - "src/**"', '---', '', '# Layering (A)', '', 'Only L0 ops change geometry, and imports point down the stack always.', '',
      '- **A2, blocker.** An edit is `{ op, args }`. Routing is one envelope, the same from the canvas, the CLI and a worker everywhere.',
      '- **X9.** A thread changes one folder freely, and shared contracts go first alone.',
      '- **F1, major.** The root AGENTS.md routes. Every folder has an INDEX.md file kept current.',
      '- **A9, major.** Short rule.',
    ].join('\n')).map((r) => ({ ...r, file: 'layering.md' })),
  },
  exact: true,
  expect: ['row A1', 'row F3', 'copy layering.md A2', 'copy layering.md X9', 'copy layering.md F1', 'copy layering.md intro'],
};

// ------------------------------------------------------------ A6, P2, T2, X4, C7, F5 (decision of 13 December 2026)

// A6: a session tool produces L0 steps and runs them through edit. Only the commit path
// (changes.js), the gesture commit (canvasSide.js), loading (sessionApi.js) and the
// session itself (session.js) replace the font; a tool family file (src/agent/*Tools.js) never does.
const fontWriters = {
  name: 'font-writers',
  criteria: 'A6',
  input: (root) => readSources(root, ['src/agent']),
  scan: (files) => files.filter(({ file }) => /^src\/agent\/[A-Za-z]+Tools\.js$/.test(file)).flatMap(({ file, text }) =>
    [...text.matchAll(/\b(?:s|session|state|this)\.font\s*=(?!=)|\b(?:s|session|state)\.font\.(?:glyphs|masters)\s*(?:\[[^\]]*\])?\s*=(?!=)|Object\.assign\(\s*(?:s|session|state)\.font\b|\breplaceGlyph\s*\(|\.layers\s*(?:\[[^\]]*\])?\s*=(?!=)/g)]
      .map((m) => ({ key: `${file} writes the font`, message: `${file}: ${m[0].trim()} writes the font from a session tool. Build L0 steps and run them through edit (rule A6), so they get one undo step, proposals and rounding.` }))),
  bad: [{ file: 'src/agent/editTools.js', text: 's.font = next;\nreplaceGlyph(name, g);\nsession.font.glyphs[n] = g;\nObject.assign(s.font, x);\n' }],
};

// A9: who may act directly is the caller policy's to say. Only src/core/policy.js reads the settings
// that split its columns; src/core/model.js holds their defaults and src/data/ the sample font's.
// Only property reads are matched (.alwaysPropose, ['reviewThreshold'], or destructured), after line
// and trailing // comments are taken off, so a file may still name the settings in a comment or a string.
const POLICY_HOMES = /^src\/core\/(policy|model)\.js$|^src\/data\//;
const policyReaders = {
  name: 'policy-readers',
  criteria: 'A9',
  input: (root) => readSources(root, ['src']),
  scan: (files) => files.filter(({ file }) => !POLICY_HOMES.test(file)).flatMap(({ file, text }) =>
    text.split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).map((line) => line.replace(/(^|[^:'"`])\/\/.*$/, '$1'))
      .flatMap((line) => [...line.matchAll(/(?:\.|\[\s*['"`])(alwaysPropose|reviewThreshold)\b|\{[^}]*\b(alwaysPropose|reviewThreshold)\b[^}]*\}\s*=[^=]/g)])
      .map((m) => /** @type {RegExpMatchArray} */ (Object.assign(m, { 1: m[1] ?? m[2] })))
      .map((m) => ({ key: `${file}:${m[1]}`, message: `${file}: reads ${m[1]}; ask decide(caller, act, settings) in src/core/policy.js whether this caller acts directly (rule A9)` }))),
  bad: [
    { file: 'src/agent/editTools.js', text: 'const listed = agent.alwaysPropose.includes(op);\nif (n > agent.reviewThreshold.glyphs) hold();\n' },
    { file: 'src/agent/sessionApi.js', text: "const { alwaysPropose } = agent;\n" },
    { file: 'src/agent/cli.js', text: "if (s['reviewThreshold']) hold();\n" },
    // Good parts, which exact keeps unflagged: comments, a string and a URL, and the homes of the settings.
    { file: 'src/store/fileExport.js', text: "// held while alwaysPropose lists export\n * past reviewThreshold glyphs\nhold(); // see agent.alwaysPropose\nthrow new Error('alwaysPropose lists export');\nconst u = 'https://x.test/reviewThreshold';\n" },
    { file: 'src/core/policy.js', text: 'settings.alwaysPropose.includes(op);\n' },
    { file: 'src/core/model.js', text: 'reviewThreshold: { glyphs: 20 },\n' },
  ],
  exact: true,
  expect: ['src/agent/editTools.js:alwaysPropose', 'src/agent/editTools.js:reviewThreshold', 'src/agent/sessionApi.js:alwaysPropose', 'src/agent/cli.js:reviewThreshold'],
};

// R5: what a surface has and what an op or a model tool needs are written in one vocabulary
// (src/surfaces/capabilities.json). Every need must be a known capability with known values, every
// manifest must say something valid about every capability, and a manifest's name is its file name,
// so a refusal can name the surfaces that would serve (docs/design/foundation-gaps.md, "Surface manifest").
const surfaceNeeds = {
  name: 'surface-needs',
  criteria: 'R5',
  input: async (root) => {
    const { registry } = await import('../../src/kernel/index.js');
    const { createModelTools } = await import('../../src/tools/modelTools.js');
    const tools = createModelTools(registry);
    const dir = join(root, 'src', 'surfaces', 'manifests');
    return {
      vocabulary: JSON.parse(readFileSync(join(root, 'src', 'surfaces', 'capabilities.json'), 'utf8')).capabilities,
      needs: [
        ...registry.list().flatMap(({ name }) => registry.get(name).needs.map((need) => ({ where: `op ${name}`, need }))),
        ...tools.names().flatMap((name) => tools.needs(name).map((need) => ({ where: `tool ${name}`, need }))),
      ],
      manifests: readdirSync(dir).filter((n) => n.endsWith('.json')).map((file) => {
        try { return { file, manifest: JSON.parse(readFileSync(join(dir, file), 'utf8')) }; } catch (err) { return { file, manifest: null, unreadable: String(/** @type {any} */ (err)?.message ?? err) }; }
      }),
      loadError: surfacesError,
    };
  },
  scan: ({ vocabulary, needs, manifests, loadError = '' }) => loadError || !surfaces ? [{ key: 'surfaces unreadable', message: `src/surfaces/index.js could not load (${loadError || 'not loaded'}): fix the manifest or capabilities.json it names, then run node scripts/build-registries.mjs (rule R5)` }] : [
    ...surfaces.vocabularyProblems(vocabulary).map((p) => ({ key: `vocabulary ${p.split(':')[0]}`, message: `src/surfaces/capabilities.json: ${p} (rule R5)` })),
    ...needs.flatMap(({ where, need }) => { const p = surfaces.needProblem(need); return p ? [{ key: `${where} needs ${need}`, message: `${where}: ${p} (rule R5)` }] : []; }),
    ...manifests.flatMap(({ file, manifest, unreadable }) => unreadable ? [{ key: `manifest ${file} unreadable`, message: `src/surfaces/manifests/${file}: not JSON (${unreadable}) (rule R5)` }] : [
      ...surfaces.manifestProblems(manifest).map(({ capability, problem }) => ({ key: `manifest ${file}${capability ? ` ${capability}` : ''}`, message: `src/surfaces/manifests/${file}: ${problem} (rule R5)` })),
      ...(manifest?.name === file.slice(0, -5) ? [] : [{ key: `manifest ${file} file name`, message: `src/surfaces/manifests/${file}: its name is ${JSON.stringify(manifest?.name)}; name it "${file.slice(0, -5)}", as its file is called (rule R5)` }]),
    ]),
  ],
  bad: {
    vocabulary: { storage: { values: ['opfs', 'memory'], label: 'Where' }, smell: { flag: true, values: ['rose'], label: 'Both' }, colour: { label: 'Neither' } },
    needs: [{ where: 'op traceImage', need: 'images:jpeg' }, { where: 'tool reference', need: 'pixels' }, { where: 'op readPicture', need: 'images:all:png' }, { where: 'op decodeImage', need: 'images:all|png' }],
    manifests: [
      // One broken rule per capability, each its own key, so every rule is proven: a bad value, a bad
      // flag, one left out (gateway), one the vocabulary lacks, and a name that is not the file's.
      { file: 'tv.json', manifest: { name: 'television', description: 'A TV.', capabilities: { storage: 'tape', render: 'svg', images: 'all', workers: 'yes', export: true, smell: true } } },
      { file: 'bare.json', manifest: { name: 'bare', capabilities: [] } },
      { file: 'node.json', manifest: { name: 'node', description: 'Node.', capabilities: { storage: 'memory', render: 'none', images: 'png', workers: false, export: true, gateway: false } } },
      { file: 'broken.json', manifest: null, unreadable: 'Unexpected token' },
    ],
  },
  exact: true,
  expect: ['vocabulary capability smell', 'vocabulary capability colour', 'op traceImage needs images:jpeg', 'tool reference needs pixels', 'op readPicture needs images:all:png',
    'manifest tv.json storage', 'manifest tv.json workers', 'manifest tv.json gateway', 'manifest tv.json smell', 'manifest tv.json file name', 'manifest bare.json', 'manifest broken.json unreadable'],
};

// P2: derived state is a memo, not a copy kept in sync by a switch on event names. A render edge
// that subscribes to the session and tests the reason (why === 'preview') is that switch; read
// the view state's signals (src/ui/viewState.js) instead.
const eventSwitch = {
  name: 'event-switch',
  criteria: 'P2',
  input: (root) => readSources(root, ['src']),
  scan: (files) => files.filter(({ file }) => file !== 'src/ui/viewState.js').flatMap(({ file, text }) =>
    [...text.matchAll(/\bsubscribe\s*\(\s*(?:async\s*)?(?:function\s*\w*\s*)?\(?\s*(\w+)[^)=]*\)?\s*(?:=>)?\s*\{?[\s\S]{0,300}?(?:\b\1\s*[!=]==?\s*['"`]|['"`]\w[\w-]*['"`]\s*[!=]==?\s*\1\b|\[[^\]]*\]\.includes\(\s*\1\s*\)|switch\s*\(\s*\1\s*\))|\bswitch\s*\(\s*why\s*\)/g)]
      .map(() => ({ key: `${file} event switch`, message: `${file}: a session subscriber tests the event name. Derived state is a memo over the view state's roots (src/ui/viewState.js, ui.effect), not a switch on why (rule P2).` }))),
  bad: [
    { file: 'src/ui/a.js', text: "session.subscribe((why) => { if (why === 'preview') return; draw(); });\n" },
    { file: 'src/ui/b.js', text: "session.subscribe(function (reason) { if (['gesture', 'commit'].includes(reason)) draw(); });\n" },
    { file: 'src/ui/c.js', text: "session.subscribe((e) => { switch (e) { case 'x': draw(); } });\n" },
  ],
};

// T2: the model's shapes are typed once, in src/core/types.js, and imported.
const MODEL_TYPES = ['Vec', 'Cubic', 'Point', 'Path', 'Layer', 'Glyph', 'Master', 'Font'];
const modelTypedefs = {
  name: 'model-typedefs',
  criteria: 'T2',
  input: (root) => readSources(root, ['src']),
  scan: (files) => files.filter(({ file }) => file !== 'src/core/types.js' && !file.startsWith('src/vendor/')).flatMap(({ file, text }) =>
    [...text.matchAll(new RegExp(`@(?:typedef|callback)\\s+(?:\\{[\\s\\S]*?\\}\\s+)?(${MODEL_TYPES.join('|')})\\b`, 'g'))]
      .map((m) => ({ key: `${file} ${m[1]}`, message: `${file}: types ${m[1]} again; import it with /** @import { ${m[1]} } from '../core/types.js' */ (rule T2)` }))),
  bad: [{ file: 'src/ops/a.js', text: '/** @typedef {{ x: number, y: number }} Vec */\n' }],
};

// X4: the agent's prompt stays names and one-line summaries; arguments, examples and recipes load
// on demand. The budgets sit a little above today's sizes (13 December 2026, after PR 240: system.md 1,348
// words, the longest tool description 1,114 characters, all tool text 34,992 characters); raising one is
// a visible change to this file, made on purpose in review.
const PROMPT_BUDGET = { systemWords: 1500, descriptionChars: 1200, toolChars: 39400 }; // toolChars to 39400 on 16 December 2026 (Kim) for the Glyphs parity ops (setGlyphProperties, convertPathsToShadow, tidyKerning); from 38000 on 14 December 2026, for ticket's kinds and fields, then to 39200 the same day for reference's specimen and label actions (docs/design/code-rubric.md)
const promptBudget = {
  name: 'prompt-budget',
  criteria: 'X4',
  input: async (root) => {
    const { registry } = await import('../../src/kernel/index.js');
    const { createModelTools } = await import('../../src/tools/modelTools.js');
    return { system: readFileSync(join(root, 'gateway', 'system.md'), 'utf8'), tools: createModelTools(registry).definitions() };
  },
  scan({ system, tools }) {
    const out = [];
    const words = system.split(/\s+/).filter(Boolean).length;
    if (words > PROMPT_BUDGET.systemWords) out.push({ key: 'system.md words', message: `gateway/system.md is ${words} words, over its budget of ${PROMPT_BUDGET.systemWords}. Move recipes and examples to a skill or to describe, and keep the prompt to names and one-line summaries (rule X4).` });
    let total = 0;
    for (const t of tools) {
      total += t.description.length + JSON.stringify(t.input_schema).length;
      if (t.description.length > PROMPT_BUDGET.descriptionChars) out.push({ key: `tool ${t.name} description`, message: `the ${t.name} tool's description is ${t.description.length} characters, over ${PROMPT_BUDGET.descriptionChars}. Say what it does in a line or two; arguments and examples load through describe (rule X4).` });
      if (/```|\bExample:/.test(t.description)) out.push({ key: `tool ${t.name} example`, message: `the ${t.name} tool's description holds an example; examples load on demand through describe (rule X4)` });
    }
    if (total > PROMPT_BUDGET.toolChars) out.push({ key: 'tool text', message: `the tool list is ${total} characters of descriptions and schemas, over its budget of ${PROMPT_BUDGET.toolChars} (rule X4)` });
    return out;
  },
  bad: { system: 'word '.repeat(2000), tools: [{ name: 'x', description: 'd'.repeat(1200) + ' Example: x', input_schema: { s: 's'.repeat(40000) } }] },
  expect: ['system.md words', 'tool x description', 'tool x example', 'tool text'],
};

// C7: code that follows a source cites it with a version or the date checked. A comment that names
// a web address has a year within its comment block (the address's line or the three around it).
const citations = {
  name: 'citations',
  criteria: 'C7',
  input: (root) => readSources(root, ['src']),
  scan: (files) => files.filter(({ file }) => !file.startsWith('src/vendor/')).flatMap(({ file, text }) => {
    const lines = text.split('\n');
    const out = [];
    lines.forEach((line, i) => {
      if (!/^\s*(\/\/|\*|\/\*)/.test(line) || !/https?:\/\/[^\s)…]+\.[a-z]/i.test(line)) return;
      const near = lines.slice(Math.max(0, i - 3), i + 4).filter((l) => /^\s*(\/\/|\*|\/\*)/.test(l)).join(' ').replace(/https?:\/\/\S+/g, ''); // a year inside an address is not a date checked
      if (!/\b(19|20)\d\d\b/.test(near)) out.push({ key: `${file} citation`, message: `${file}:${i + 1}: a source cited with no version or date; add the date you checked it ("checked 13 December 2026") or the spec version (rule C7)` });
    });
    return out;
  }),
  bad: [
    { file: 'src/export/a.js', text: '// Spec: https://example.org/spec/table.html\nexport const a = 1;\n' },
    { file: 'src/export/b.js', text: '// Spec: https://example.org/2024/spec.html\nexport const b = 1;\n' },
  ],
};

// F5: a decision has one home, dated, in its design doc's Decisions section.
const DATED = /\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2} (January|February|March|April|May|June|July|August|September|October|November|December) \d{4}\b/;
const decisions = {
  name: 'decisions',
  criteria: 'F5',
  input: (root) => readdirSync(join(root, 'docs', 'design')).filter((n) => n.endsWith('.md')).map((n) => ({ file: `docs/design/${n}`, text: readFileSync(join(root, 'docs', 'design', n), 'utf8') })),
  scan: (files) => files.flatMap(({ file, text }) => {
    // Every section whose heading starts "## Decisions" (a doc may have more than one, such as
    // "## Decisions on the open questions" beside "## Decisions").
    const sections = [...text.matchAll(/^## Decisions[^\n]*\n([\s\S]*?)(?=^## |(?![\s\S]))/gm)].map((m) => m[1]);
    if (!sections.length) return [{ key: `${file} no decisions`, message: `${file} has no "## Decisions" section; add one, and record each decision there, dated (rule F5)` }];
    return sections.flatMap((body) => body.split('\n')).filter((l) => /^- /.test(l) && !DATED.test(l.slice(0, 160)))
      .map((l) => ({ key: `${file} undated decision`, message: `${file}: a decision with no date near its start ("${l.slice(2, 60)}…"); start it with the date, such as **2026-12-13.** (rule F5)` }));
  }),
  bad: [{ file: 'docs/design/a.md', text: '# A\n\n## Decisions on the open questions\n\n- **2026-12-12. Use W.** Because.\n\n## Decisions\n\n- **Use X.** Because.\n- **2026-12-13. Use Y.** Because.\n' }, { file: 'docs/design/b.md', text: '# B\n' }],
  expect: ['docs/design/a.md undated decision', 'docs/design/b.md no decisions'],
};

// U1: every length of the chrome is a token from src/tokens.css (docs/design/ui-geometry.md), so a stray px can't
// drift from the system again. Scanned: every .css file under src/ but the generated tokens.css and vendor/, and the
// inline styles (a line with style and a px value) in index.html and src/. Negative lengths count. Not flagged:
// comments, the condition of an @media rule (var() is valid only in a property value: CSS Custom Properties Level 1,
// https://www.w3.org/TR/css-variables-1/#using-variables, checked 2026-12-15), though a one-line rule's body is, and a line whose own comment starts "raw px:" and says why. The canvas
// draws its marks in unitless SVG stroke widths, so font space never trips it.
const PX = /(?<![\w-])-?\d*\.?\d+px\b/;
/** Lines of CSS outside comments, each with its line text for the "raw px:" escape. @param {string} text */
function cssLines(text) {
  const out = [];
  let inComment = false;
  for (const line of text.split('\n')) {
    let code = '';
    for (let i = 0; i < line.length; i++) {
      if (inComment) { if (line.startsWith('*/', i)) { inComment = false; i++; } continue; }
      if (line.startsWith('/*', i)) { inComment = true; i++; continue; }
      code += line[i];
    }
    out.push({ code, line });
  }
  return out;
}
const rawPx = {
  name: 'raw-px',
  criteria: 'U1',
  input: (root) => [
    ...walk(join(root, 'src'), { ext: /\.(css|js|mjs)$/ }).filter((f) => !/\/(vendor)\/|\/src\/tokens\.css$/.test(f))
      .map((f) => ({ file: relative(root, f).split('\\').join('/'), text: readFileSync(f, 'utf8') })),
    { file: 'index.html', text: readFileSync(join(root, 'index.html'), 'utf8') },
  ],
  scan: (files) => files.flatMap(({ file, text }) => {
    const css = file.endsWith('.css');
    const lines = css ? cssLines(text) : text.split('\n').map((line) => ({ code: /\bstyle\b/.test(line) ? line : '', line }));
    return lines.map(({ code, line }) => ({ code: code.replace(/@media[^{]*/, ''), line }))
      .filter(({ code, line }) => PX.test(code) && !/raw px:/.test(line))
      .map(({ code }) => ({ key: file, message: `${file}: a raw px length (${code.match(PX)?.[0]}); use a token from src/tokens.css, or add a "raw px:" comment saying why (rule U1)` }));
  }),
  bad: [
    { file: 'src/a.css', text: '/* 4px in a comment */\n.a { padding: 4px; }\n@media (max-width: 720px) { .b { gap: var(--inset); } }\n.c { width: 1px; /* raw px: why */ }\n.d { gap: var(--inset); }\n' },
    { file: 'src/b.js', text: "const t = `<div style=\"gap: 8px\">`;\nconst s = '12px is not a style';\n" },
    { file: 'src/c.css', text: '.e { margin-top: -2px; }\n.f { --gap-2px: var(--inset); }\n' },
    { file: 'src/d.css', text: '@media (max-width: 860px) { .g { padding: 3px 6px; } }\n' },
    { file: 'index.html', text: '<div style="height: var(--control-h)"></div>\n' },
  ],
  exact: true,
  expect: ['src/a.css', 'src/b.js', 'src/c.css', 'src/d.css'],
};

// U4: every colour of the chrome and the canvas is a token (docs/design/ui-colors.md): a role of the generated system in
// src/colors.css, named in src/ui/uiColors.js and written into src/tokens.css. A literal colour anywhere else fails, so
// a colour can't drift from the system or miss its contrast check: a hex, a colour function (rgb(), hsl(), hwb(), lab(),
// lch(), oklab(), oklch(), color()), a colour the browser derives (color-mix(), light-dark()), which no contrast check
// sees, or a CSS named colour, in any case. Scanned: every declaration of the stylesheets under src/ but the two
// generated files and vendor/, joined across lines (CSS Color Level 4, named colours, https://www.w3.org/TR/css-color-4/#named-colors,
// checked 2026-12-15); in index.html and src/ scripts, style attributes, fill and stroke attributes, setAttribute of
// them, canvas fillStyle and strokeStyle, and element.style assignments. A named colour counts only in a property that
// paints (so `white-space`, an animation's name or a font called Black never trips it); a hex inside url(#id) is an id.
// Not flagged: comments, currentColor, transparent, the system colours forced colours use (Canvas, CanvasText,
// Highlight…), and a declaration or line with a "raw colour:" comment saying why.
const NAMED = 'aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen';
const NAMED_RE = new RegExp(`(?<![\\w-])(?:${NAMED.split(' ').join('|')})(?![\\w-])`, 'i');
const COLOR_FN = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark)\(/i;
const PAINTS = /^(?:color|background(?:-color)?|border(?:-[a-z]+)*|outline(?:-color)?|box-shadow|text-shadow|text-decoration(?:-color)?|caret-color|accent-color|column-rule(?:-color)?|fill|stroke|stop-color|flood-color|lighting-color|scrollbar-color|--[\w-]+)$/i;
/** The colour literal in a value, if any: a hex or colour function anywhere (but a url()), a name where it paints. */
function colourIn(/** @type {string} */ value, /** @type {boolean} */ paints) {
  const v = value.replace(/url\([^)]*\)/gi, '');
  return v.match(COLOR_FN)?.[0] ?? (paints ? v.match(NAMED_RE)?.[0] : undefined);
}
/** Every declaration of a stylesheet, joined across lines, its comments dropped but a "raw colour:" one kept as a mark. */
function cssDeclarations(/** @type {string} */ text) {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, (c) => (/raw colou?r:/.test(c) ? ' RAW_COLOUR ' : ' '));
  return [...code.matchAll(/(?<![\w-])([a-z-]+|--[\w-]+)\s*:\s*([^;{}]*)/gi)].map((m) => ({ prop: m[1], value: m[2] }));
}
/** The colour values a script writes: style attributes, fill and stroke, setAttribute, canvas styles, element.style. */
function scriptColours(/** @type {string} */ line) {
  const found = [];
  for (const m of line.matchAll(/\bstyle=(["'`])(.*?)\1/g)) for (const d of cssDeclarations(m[2])) found.push({ ...d, paints: PAINTS.test(d.prop) });
  for (const m of line.matchAll(/\b(fill|stroke|stop-color|color)=(["'`])(.*?)\2/g)) found.push({ prop: m[1], value: m[3], paints: true });
  for (const m of line.matchAll(/setAttribute\(\s*['"](fill|stroke|color)['"]\s*,\s*(['"`])(.*?)\2/g)) found.push({ prop: m[1], value: m[3], paints: true });
  for (const m of line.matchAll(/\b(fillStyle|strokeStyle|shadowColor)\s*=\s*(['"`])(.*?)\2/g)) found.push({ prop: m[1], value: m[3], paints: true });
  for (const m of line.matchAll(/\.style\.([a-zA-Z]+)\s*=\s*(['"`])(.*?)\2/g)) found.push({ prop: m[1].replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`), value: m[3], paints: PAINTS.test(m[1].replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)) });
  return found;
}
const rawColor = {
  name: 'raw-color',
  criteria: 'U4',
  input: (root) => [
    ...walk(join(root, 'src'), { ext: /\.(css|js|mjs)$/ }).filter((f) => !/\/(vendor)\/|\/src\/(tokens|colors)\.css$/.test(f))
      .map((f) => ({ file: relative(root, f).split('\\').join('/'), text: readFileSync(f, 'utf8') })),
    { file: 'index.html', text: readFileSync(join(root, 'index.html'), 'utf8') },
  ],
  scan: (files) => files.flatMap(({ file, text }) => {
    const found = file.endsWith('.css')
      ? cssDeclarations(text).filter((d) => !d.value.includes('RAW_COLOUR')).map((d) => colourIn(d.value, PAINTS.test(d.prop)))
      : text.split('\n').filter((l) => !/raw colou?r:/.test(l)).flatMap((l) => scriptColours(l).map((d) => colourIn(d.value, d.paints)));
    return found.filter(Boolean).map((c) => ({ key: file, message: `${file}: a literal colour (${c}); use a colour token from src/tokens.css (src/ui/uiColors.js), or add a "raw colour:" comment saying why (rule U4)` }));
  }),
  bad: [
    { file: 'src/a.css', text: '/* #fff in a comment */\n.a { color: #fff; }\n.b { white-space: nowrap; background: var(--panel); animation-name: red; font-family: Inter, Black; }\n.c { color: white; /* raw colour: why */ }\n.h { mask: url(#abc); }\n' },
    { file: 'src/b.css', text: '.d { box-shadow:\n  0 0 0 1px rgba(0, 0, 0, 0.4); }\n' },
    { file: 'src/c.css', text: '@media (forced-colors: active) { .e { color: CanvasText; border-color: currentColor; } }\n.f { --gray-text: var(--muted); }\n' },
    { file: 'src/d.js', text: "const t = `<div style=\"color: oklch(0.5 0.1 200)\">`;\nconst s = 'red is a word';\n" },
    { file: 'src/e.css', text: '.g { background: color-mix(in srgb, var(--accent) 35%, transparent); }\n' },
    { file: 'src/f.css', text: '.k { border-color: Tomato; }\n' },
    { file: 'src/g.js', text: "ctx.fillStyle = '#fff';\n" },
    { file: 'src/h.js', text: "el.setAttribute('fill', 'navy');\n" },
    { file: 'src/i.js', text: 'const m = `<circle stroke="#e5484d"/>`;\n' },
    { file: 'src/j.js', text: "el.style.backgroundColor = 'silver';\nel.style.whiteSpace = 'nowrap';\nctx.fillStyle = '#000'; // raw colour: a picture for the model, not the chrome\n" },
    { file: 'index.html', text: '<div style="color: var(--ink)"></div>\n' },
  ],
  exact: true,
  expect: ['src/a.css', 'src/b.css', 'src/d.js', 'src/e.css', 'src/f.css', 'src/g.js', 'src/h.js', 'src/i.js', 'src/j.js'],
};

// U7: src/app.css declares its cascade layers once, on its first line, ending with forced, and every rule sits inside one
// of them (docs/design/ui-components.md, Decisions of 21 December 2026). Under layers the order of the layers decides
// between two rules before their specificity does, so a rule left outside every layer would beat them all, a layer
// missing from the first line would take its place from wherever it first appears, and a lost brace would nest every
// later layer inside the one before it. Flagged: a first statement that is not the order, an order whose last layer is
// not forced, a rule, an at-rule or a block at the top level outside an @layer block (an @import among them), an @layer
// block whose name the order does not declare, braces that do not balance, a layer named twice, an empty name, or a name out of
// CSS_LAYERS' order, a layer inside another, and a forced-colours block outside forced and controls (its one exception, in U7).
/** The layers' order, and the one home of it: moving a name here is a change of which rules win, so it goes with a dated
 * decision in docs/design/ui-components.md. A sheet declares all of these or some of them, in this order. */
const CSS_LAYERS = ['base', 'controls', 'icons', 'layout', 'panes', 'chat', 'canvas', 'menus', 'scenes', 'panels', 'forced'];
/** The top-level statements of a stylesheet (each block's prelude, or a statement ending in a semicolon), read with its
 * strings and comments both skipped in one pass, so neither can hide the other, each with the preludes of the at-rules
 * inside it, and whether its braces balance. */
function topLevel(/** @type {string} */ text) {
  /** @type {{ prelude: string, block: boolean, inside: string[] }[]} */
  const out = [];
  let depth = 0, prelude = '', balanced = true;
  /** A prelude read to its end: a statement of its own at the top, or an at-rule inside the block it sits in. */
  const end = (/** @type {boolean} */ block) => {
    const text = prelude.trim();
    if (depth === 0) out.push({ prelude: text, block, inside: [] });
    else if (text.startsWith('@')) out[out.length - 1].inside.push(text);
    prelude = '';
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '/' && text[i + 1] === '*') { const close = text.indexOf('*/', i + 2); i = close < 0 ? text.length : close + 1; continue; }
    if (c === '"' || c === "'") { let j = i + 1; while (j < text.length && text[j] !== c) j += text[j] === '\\' ? 2 : 1; prelude += text.slice(i, j + 1); i = j; continue; }
    if (c === '{') { end(true); depth++; }
    else if (c === '}') { depth--; if (depth < 0) { balanced = false; depth = 0; } prelude = ''; }
    else if (c === ';') end(false);
    else prelude += c;
  }
  if (depth !== 0 || prelude.trim()) balanced = false;
  return { statements: out, balanced };
}
const cssLayers = {
  name: 'css-layers',
  criteria: 'U7',
  input: (root) => [{ file: 'src/app.css', text: readFileSync(join(root, 'src/app.css'), 'utf8') }],
  scan: (files) => files.flatMap(({ file, text }) => {
    const { statements: [first, ...rest], balanced } = topLevel(text);
    const found = balanced ? [] : [{ key: file, message: `${file}: its braces do not balance, so a later layer nests inside the one before it; find the lost { or } (rule U7)` }];
    const order = first && !first.block && /^@layer\s/.test(first.prelude) ? first.prelude.slice(7).split(',').map((s) => s.trim()) : null;
    if (!order) return [...found, { key: file, message: `${file}: the first statement is not the layer order (@layer a, b, …, forced;); declare every layer there (rule U7)` }];
    if (order.at(-1) !== 'forced') found.push({ key: file, message: `${file}: the layer order ends with ${order.at(-1)}, not forced; forced colours must come last so no family's own colour wins there (rule U7)` });
    const empty = order.some((l) => !l), twice = order.find((l, i) => order.indexOf(l) !== i), unknown = order.find((l) => !CSS_LAYERS.includes(l));
    if (empty) found.push({ key: file, message: `${file}: the layer order has an empty name, so a browser drops the whole line and takes the order from the blocks; remove the extra comma (rule U7)` });
    else if (twice) found.push({ key: file, message: `${file}: the layer order names ${twice} twice, and a repeated name keeps its first place; name it once (rule U7)` });
    else if (unknown) found.push({ key: file, message: `${file}: the layer ${unknown} has no place in the order; add it to CSS_LAYERS in scripts/lint/checks.mjs where it belongs, with a dated decision in docs/design/ui-components.md (rule U7)` });
    else {
      const out = order.find((l, i) => i > 0 && CSS_LAYERS.indexOf(l) < CSS_LAYERS.indexOf(order[i - 1]));
      if (out && order.at(-1) === 'forced') found.push({ key: file, message: `${file}: the layer ${out} comes after ${order[order.indexOf(out) - 1]}, which changes which rules win; the order is ${CSS_LAYERS.join(', ')} (rule U7)` });
    }
    return [...found, ...rest.flatMap(({ prelude, block, inside }) => {
      if (/^@import\b/.test(prelude)) return [{ key: file, message: `${file}: an @import brings in rules this check cannot see, outside every layer unless it names one; fold that sheet's rules into one of the layers here instead (rule U7)` }];
      const m = prelude.match(/^@layer\s+([\w-]+)$/);
      if (!block || !m) return [{ key: file, message: `${file}: "${prelude.slice(0, 60)}" is outside every layer; put it in one of ${order.join(', ')} (rule U7)` }];
      if (!order.includes(m[1])) return [{ key: file, message: `${file}: the layer ${m[1]} is not in the order on the first line (rule U7)` }];
      const sub = inside.find((p) => /^@layer\b/i.test(p));
      if (sub) return [{ key: file, message: `${file}: "${sub.slice(0, 60)}" sits inside the layer ${m[1]}, so its rules lose to the rest of that layer; put them in one of ${order.join(', ')} (rule U7)` }];
      const early = m[1] !== 'forced' && m[1] !== 'controls' && inside.find((p) => /^@media\b.*forced-colors(?!\s*:\s*none)/is.test(p));
      return early ? [{ key: file, message: `${file}: a forced-colours block sits in the layer ${m[1]}, where a later layer's own colour beats it; put it in forced (rule U7)` }] : [];
    })];
  }),
  bad: [
    { file: 'src/app.css', text: '/* the order */\n@layer base, forced;\n@layer base { .a { color: var(--ink); } }\n.b { color: var(--ink); }\n' },
    { file: 'src/b.css', text: '@layer base, forced;\n@layer base { .a { content: "}"; } }\n@layer extra { .c { gap: 0; } }\n' },
    { file: 'src/c.css', text: '.a { gap: 0; }\n@layer base, forced;\n' },
    { file: 'src/d.css', text: '@layer base, controls, menus, forced;\n@layer controls { @media (forced-colors: active) { .a { color: CanvasText; } } }\n@layer menus { .b { gap: 0; } }\n@layer base { .c { content: "/*"; } }\n' },
    { file: 'src/e.css', text: '@layer base, forced;\n@layer base { .a { gap: 0; }\n@layer forced { .b { gap: 0; } }\n' },
    { file: 'src/f.css', text: '@layer base, forced, menus;\n@layer base { .a { gap: 0; } }\n' },
    { file: 'src/g.css', text: '@layer base, forced;\n@import url(x.css);\n' },
    { file: 'src/h.css', text: '@layer base, forced;\n@layer base { .a { content: "/*"; } }\n.b { gap: 0; }\n' },
    { file: 'src/i.css', text: '@layer base, base, forced;\n@layer base { .a { gap: 0; } }\n' },
    { file: 'src/j.css', text: '@layer base, layout, icons, forced;\n@layer icons { .a { gap: 0; } }\n' },
    { file: 'src/k.css', text: '@layer extra, base, forced;\n@layer extra { .a { gap: 0; } }\n' },
    { file: 'src/l.css', text: '@layer base, forced;\n@layer base { @media (width > 1px) { @layer sub { .a { gap: 0; } } } }\n' },
    { file: 'src/m.css', text: '@layer base, forced;\n@layer base { @media (forced-colors: active) { .a { color: CanvasText; } } }\n' },
    { file: 'src/n.css', text: '@layer base, controls, forced;\n@layer base { .a { content: "@layer x {"; } /* @layer y { */ @media (forced-colors: none) { .b { gap: 0; } } }\n@layer forced { @media (forced-colors: active) { .b { gap: 0; } } }\n' },
    { file: 'src/o.css', text: '@layer base, , forced;\n@layer base { .a { gap: 0; } }\n' },
    { file: 'src/p.css', text: '@layer base, forced;\n@layer base { @media (forced-colors) { .a { color: CanvasText; } } }\n' },
  ],
  exact: true,
  expect: ['src/app.css', 'src/b.css', 'src/c.css', 'src/e.css', 'src/f.css', 'src/g.css', 'src/h.css', 'src/i.css', 'src/j.css', 'src/k.css', 'src/l.css', 'src/m.css', 'src/o.css', 'src/p.css'],
};

// X10: every op is exercised by at least one geometric eval case. The cases run with each op's
// function wrapped, so an op counts however a case reaches it (edit, propose then commit, tune,
// derive, anatomy --tag, a restore). An op counts only if a call that ran it, or the commit that
// accepted its proposal, pushed an undo step that is still on the stack when the case ends, and only in a case that passes and ends without a
// refusal: a refusal, a proposal left open or an undone edit pins no op's geometry. Setup lines do
// not count. Today's gaps are in the baseline; a new op must arrive with a case (rule X10).
const opEvals = {
  name: 'op-evals',
  criteria: 'X10',
  input: async () => {
    const { registry } = await import('../../src/kernel/index.js');
    const { loadCases, runCase } = await import('../../evals/run.mjs');
    const ops = registry.list().map((o) => o.name);
    /** @type {Set<string> | null} */
    let seen = null;
    const restore = [];
    for (const name of ops) {
      const d = registry.get(name);
      const fn = d.fn;
      d.fn = (...a) => { const r = fn(...a); seen?.add(name); return r; };
      restore.push(() => { d.fn = fn; });
    }
    const cases = [];
    try {
      for (const c of loadCases()) {
        /** @type {{ ops: string[], pushed: number[] }[]} */
        const calls = [];
        // Each undo entry gets a number, so scan can tell a new entry from one a redo pushed back.
        const ids = new Map();
        const idOf = (e) => { if (!ids.has(e)) ids.set(e, ids.size); return ids.get(e); };
        let before = new Set();
        let kept = [];
        const r = await runCase(c, {
          beforeCall: (session) => { seen = new Set(); before = new Set(session.state.undoStack); },
          afterCall: (session) => {
            calls.push({ ops: [...(seen ?? [])], pushed: session.state.undoStack.filter((e) => !before.has(e)).map(idOf) });
            seen = null;
          },
          afterCase: (session) => { kept = session.state.undoStack.map(idOf); },
        });
        cases.push({ id: c.id, pass: r.pass, refused: r.refused, calls, kept });
      }
    } finally { seen = null; for (const f of restore) f(); }
    return { ops, cases };
  },
  scan({ ops, cases }) {
    const covered = new Set();
    for (const c of cases.filter((x) => x.pass && !x.refused)) {
      const kept = new Set(c.kept);
      const known = new Set();
      // A commit runs no op itself: it keeps what the calls since the last commit proposed, so it takes their ops
      // (all of them, not only the proposal it accepted). A redo pushes back an entry an earlier call pushed:
      // that call keeps the credit, and the redo is not a commit.
      let proposed = [];
      for (const k of c.calls) {
        const fresh = k.pushed.filter((e) => !known.has(e));
        for (const e of fresh) known.add(e);
        if (!fresh.length) { proposed.push(...k.ops); continue; }
        if (fresh.some((e) => kept.has(e))) for (const o of k.ops.length ? k.ops : proposed) covered.add(o);
        if (!k.ops.length) proposed = [];
      }
    }
    return ops.filter((o) => !covered.has(o))
      .map((o) => ({ key: o, message: `${o}: no passing case in evals/geometric.json runs this op and keeps it on the undo stack; add one that checks its geometry (rule X10)` }));
  },
  // Each case lists its calls (the ops each ran, the undo entries it pushed) and the entries left at the end.
  bad: {
    ops: ['insertNode', 'closePath', 'deleteNodes', 'moveNodes', 'setWidth', 'addPath', 'removeOverlap', 'reversePath', 'splitPath', 'setAnchor', 'balanceHandles'],
    cases: [
      { id: 'edit', pass: true, refused: false, calls: [{ ops: ['insertNode'], pushed: [0] }], kept: [0] },
      { id: 'fails', pass: false, refused: false, calls: [{ ops: ['closePath'], pushed: [0] }], kept: [0] },
      { id: 'refused-after-an-edit', pass: true, refused: true, calls: [{ ops: ['deleteNodes'], pushed: [0] }], kept: [0] },
      { id: 'two-edits-one-undone', pass: true, refused: false, calls: [{ ops: ['moveNodes'], pushed: [0] }, { ops: ['setWidth'], pushed: [1] }, { ops: [], pushed: [] }], kept: [1] },
      { id: 'proposal-accepted', pass: true, refused: false, calls: [{ ops: ['addPath'], pushed: [] }, { ops: [], pushed: [0] }], kept: [0] },
      { id: 'proposal-left-open', pass: true, refused: false, calls: [{ ops: ['removeOverlap'], pushed: [] }, { ops: ['insertNode'], pushed: [0] }], kept: [0] },
      { id: 'proposal-committed-then-undone', pass: true, refused: false, calls: [{ ops: ['reversePath'], pushed: [] }, { ops: [], pushed: [0] }, { ops: [], pushed: [] }, { ops: [], pushed: [1] }], kept: [1] },
      { id: 'edit-undone-proposal-then-redo', pass: true, refused: false, calls: [{ ops: ['setWidth'], pushed: [0] }, { ops: [], pushed: [] }, { ops: ['splitPath'], pushed: [] }, { ops: [], pushed: [0] }], kept: [0] },
      { id: 'proposal-edit-then-commit', pass: true, refused: false, calls: [{ ops: ['balanceHandles'], pushed: [] }, { ops: ['insertNode'], pushed: [0] }, { ops: [], pushed: [1] }], kept: [0, 1] },
      { id: 'edit-undo-redo', pass: true, refused: false, calls: [{ ops: ['setAnchor'], pushed: [0] }, { ops: [], pushed: [] }, { ops: [], pushed: [0] }], kept: [0] },
    ],
  },
  exact: true,
  expect: ['closePath', 'deleteNodes', 'moveNodes', 'removeOverlap', 'reversePath', 'splitPath'],
};

export const CHECKS = [layers, modules, opNames, argNames, opEffects, opPairs, cliParity, uniqueExports, duplicates,
  unusedExports, deps, silentCatch, noIndexAddress, noDirectGeometry, signalWrites, listenerSignal, glossary, terms, rubricRules,
  fontWriters, policyReaders, surfaceNeeds, eventSwitch, modelTypedefs, promptBudget, citations, decisions, rawPx, rawColor, cssLayers, opEvals];
