// The lint checks behind `npm run validate`, one per rubric rule that a script
// can decide. Each check is
//
//   { name, criteria, scan(input) -> [{ key, message }], input(root) -> what scan reads, bad }
//
// scan is pure, so a check's negative control (`bad`, an input it must flag) runs
// without touching the repo: `node scripts/lint/index.mjs --selftest`.
// A violation's key is stable across edits (a name or a file, never a line
// number), so scripts/lint/baseline.json can list the violations main had when
// the check was added; only new ones fail. See the code rubric, sections A to X.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, dirname, posix } from 'node:path';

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

// ------------------------------------------------------------ A3, A4, A7, M3: layers

// Which src folders each folder may import from. Imports point down the stack:
// core, then ops (L0), measure (L1), treatments (L2), jobs and tools, the agent, the UI.
// Slice 5 moves this table into a module.json per folder.
export const MAY_IMPORT = {
  core: [],
  vocab: [],
  pathops: ['core'],
  formats: [], // file syntaxes (XML, plist, designspace, file names): no model, no I/O
  ops: ['core', 'pathops', 'vocab', 'treatments'], // ops/index.js composes the registry, treatment ops included
  measure: ['core', 'vocab'],
  select: ['core', 'measure', 'vocab'],
  treatments: ['core', 'measure', 'pathops', 'vocab'],
  draw: ['core', 'measure', 'vocab'],
  workers: ['core', 'measure', 'pathops', 'select', 'treatments', 'vocab'],
  store: ['core', 'vocab', 'skills', 'export', 'formats'],
  export: ['core', 'pathops', 'treatments', 'vocab', 'vendor', 'formats'],
  tools: ['core', 'export'], // the model-facing tool list and the CLI command table
  skills: ['core', 'ops', 'select', 'vocab', 'tools'],
  diag: ['core'],
  data: ['core', 'ops'],
  agent: ['core', 'ops', 'measure', 'select', 'treatments', 'draw', 'workers', 'store', 'vocab', 'skills', 'pathops', 'diag', 'tools'],
  canvas: ['core', 'ops', 'measure', 'treatments', 'pathops', 'vocab', 'vendor'],
  ui: ['core', 'agent', 'store', 'diag', 'vocab', 'skills', 'tools', 'vendor'], // vendor: Solid, for panels
  vendor: [],
  '(root)': null, // app.js and preview.js wire everything together
};

const layers = {
  name: 'layers',
  criteria: 'A3 A4 A7 M3',
  input: (root) => readSources(root, ['src']),
  scan(files) {
    const out = [];
    const edges = new Map();
    for (const { file, text } of files) {
      const from = folderOf(file);
      for (const spec of importsOf(text)) {
        if (!spec.startsWith('.')) continue;
        const target = posix.normalize(posix.join(posix.dirname(file), spec));
        const to = folderOf(target);
        if (!to || to === from) continue;
        const key = `${from} -> ${to}`;
        if (!edges.has(key)) edges.set(key, file);
        const allowed = MAY_IMPORT[from];
        if (allowed && !allowed.includes(to)) out.push({ key, message: `${file} imports ${spec}: ${from}/ may import only ${allowed.join(', ') || 'nothing in src'}` });
      }
      if (/\b(document|window)\./.test(text) && !['ui', 'canvas', '(root)', 'agent', 'diag'].includes(from)) {
        out.push({ key: `dom in ${file}`, message: `${file} touches the DOM outside ui/, canvas/ and the app` });
      }
    }
    return dedupe(out);
  },
  bad: [{ file: 'src/core/x.js', text: "import { a } from '../ops/util.js';\n" }],
};

// ------------------------------------------------------------ N2, N3, S1, S2: ops

const VERBS = ['add', 'insert', 'delete', 'move', 'set', 'convert', 'split', 'join', 'close', 'open', 'reverse', 'align',
  'balance', 'round', 'attach', 'detach', 'bake', 'create', 'rename', 'restore', 'decompose', 'remove', 'correct', 'connect', 'reshape', 'line', 'curve', 'tag', 'nudge', 'tidy', 'transform'];

const opNames = {
  name: 'op-names',
  criteria: 'N2 N3',
  input: async () => (await import('../../src/ops/index.js')).registry.list(),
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
  input: async () => { const { registry } = await import('../../src/ops/index.js'); return registry.names().map((n) => registry.describe(n)); },
  scan(ops) {
    const out = [];
    for (const o of ops) {
      for (const k of Object.keys(o.args?.properties ?? {})) {
        if (/[a-z](Id|Ids)$/.test(k)) out.push({ key: `${o.name}.${k}`, message: `${o.name}: argument ${k} should be id or ids (the kind of thing is in the op name)` });
      }
    }
    return out;
  },
  bad: [{ name: 'retract', args: { properties: { handleIds: {} } } }],
};

const opEffects = {
  name: 'op-effects',
  criteria: 'S1',
  input: async () => (await import('../../src/ops/index.js')).registry.list(),
  scan: (ops) => ops.filter((o) => o.effects.structural && o.masters !== 'all')
    .map((o) => ({ key: o.name, message: `${o.name} is structural but runs in one master; structural edits run in every master` })),
  bad: [{ name: 'addPath', effects: { structural: true }, masters: 'local' }],
};

const opPairs = {
  name: 'op-pairs',
  criteria: 'S2',
  input: async () => { const { registry } = await import('../../src/ops/index.js'); return registry.names().map((n) => registry.get(n)); },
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
    const { registry } = await import('../../src/ops/index.js');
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
  bad: { src: [{ file: 'src/a.js', text: 'export function lonely() {}\n' }], users: [] },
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

// ------------------------------------------------------------ N1: glossary

const UFO_ONLY = /\b(contours?|offcurves?|off-curve points?|glif|glyph ?sets?)\b/i;

const glossary = {
  name: 'glossary',
  criteria: 'N1',
  input: async () => {
    const { registry } = await import('../../src/ops/index.js');
    const { schemes } = await import('../../src/vocab/index.js');
    return {
      ops: registry.list().map((o) => ({ key: `op ${o.name}`, text: o.summary })),
      labels: schemes.flatMap((s) => [{ key: `scheme ${s.id}`, text: s.prefLabel ?? '' }, ...(s.concepts ?? []).map((c) => ({ key: `concept ${c.id}`, text: c.prefLabel ?? '' }))]),
    };
  },
  scan: ({ ops, labels }) => [...ops, ...labels].filter((x) => UFO_ONLY.test(x.text))
    .map((x) => ({ key: x.key, message: `${x.key}: "${x.text.match(UFO_ONLY)[0]}" is a UFO word; say it the Glyphs way (path, handle) and keep the UFO word as an altLabel` })),
  bad: { ops: [{ key: 'op x', text: 'Reverse a contour.' }], labels: [] },
};

function dedupe(list) {
  const seen = new Set();
  return list.filter((v) => { const k = `${v.key}|${v.message}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

export const CHECKS = [layers, opNames, argNames, opEffects, opPairs, cliParity, uniqueExports, duplicates,
  unusedExports, deps, silentCatch, noIndexAddress, noDirectGeometry, glossary];
