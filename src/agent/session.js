// The session: the harness state that the canvas, the agent and the CLI share.
// It holds the font, the current glyph, master and selection, named result
// sets ($c1), open proposals ($p1), the undo history and a log of every step.
//
// Tools (the agent's surface; each has a CLI spelling in cli.js):
//   context  find  inspect  measure  edit  apply  script  render  check  commit  history  describe
//
// edit applies directly as one undo step labelled with its why, unless it touches
// more glyphs than the agent's reviewThreshold (20), uses an operation listed in
// alwaysPropose, or the caller asks to propose. A proposal shows on the canvas
// as a ghost until commit accepts it. Committed coordinates are rounded to the
// font's rounding grid when rounding is on.
// Canvas drags go through the same operations via preview() and commitSteps().

import { registry } from '../ops/index.js';
import { runStepsOnGlyph, localizeArgs } from '../core/compose.js';
import { parseAddress, masterById, findPoint, settingsOf, roundChangedLayers } from '../core/model.js';
import { checkGlyph } from '../core/checks.js';
import { find as findSync, parseSelector, selectorOptions } from '../select/selector.js';
import { measureLayer, measures } from '../measure/index.js';
import { layerToSVG } from '../core/svgpath.js';
import { vocab } from '../vocab/index.js';
import { findInPool } from '../workers/jobs.js';

export function createSession({ font, pool = null, glyph, master } = {}) {
  const s = {
    font,
    pool,
    glyph: glyph ?? Object.keys(font.glyphs)[0],
    master: master ?? font.masters[0].id,
    selection: new Set(),
    agentSelection: false,
    sets: new Map(),
    proposals: new Map(),
    undoStack: [],
    redoStack: [],
    log: [],
    preview: null, // { glyph: name, data: glyph } while a drag is in progress
    highlight: null, // ids from the last find, drawn on the canvas
    allMasters: settingsOf(font).font.moveInAllMasters, // opt-in mode: canvas gestures edit every master at once
  };
  let setCounter = 0, proposalCounter = 0;
  const listeners = new Set();
  const emit = (why) => { for (const fn of listeners) fn(why); };

  // ---------------------------------------------------------------- helpers

  const currentGlyph = () => s.font.glyphs[s.glyph];
  const masterName = (id) => masterById(s.font, id)?.name ?? id;

  /** Apply the font's rounding setting to a glyph about to be committed. */
  function finish(before, after) {
    const { rounding } = settingsOf(s.font).font;
    return rounding.enabled ? roundChangedLayers(before, after, rounding.grid) : after;
  }

  function replaceGlyph(name, data) {
    s.font = { ...s.font, glyphs: { ...s.font.glyphs, [name]: data }, rev: (s.font.rev ?? 0) + 1 };
  }

  /** Expand a $set handle or an id list into local ids for one glyph and master. */
  function resolveIds(ref, glyphName = s.glyph, masterId = s.master) {
    if (typeof ref === 'string' && ref.startsWith('$')) {
      const set = s.sets.get(ref);
      if (!set) throw new Error(`No result set ${ref}. Sets: ${[...s.sets.keys()].join(', ') || 'none yet'}`);
      ref = set.ids;
    }
    if (ref === undefined || ref === '@selection') return [...s.selection];
    if (typeof ref === 'string') ref = [ref];
    const mName = masterName(masterId);
    return ref
      .map(parseAddress)
      .filter((a) => (a.glyph == null || a.glyph === glyphName) && (a.master == null || a.master === '*' || a.master === mName || a.master === masterId))
      .map((a) => a.id ?? a.path);
  }

  function groupStepsByGlyph(steps, defaultGlyph) {
    const groups = new Map();
    for (const step of steps) {
      const args = step.args ?? {};
      const first = [args.ids?.[0], args.segments?.[0], args.handleIds?.[0], args.id, args.segment, args.nodeId, args.path]
        .find((x) => typeof x === 'string' && x.includes('/'));
      const addr = first ? parseAddress(first) : null;
      const g = step.glyph ?? addr?.glyph ?? defaultGlyph;
      let master = step.master;
      if (!master && addr?.master && addr.master !== '*') master = masterById(s.font, addr.master)?.id;
      const allMasters = step.allMasters ?? (addr?.master === '*' ? true : undefined);
      if (!s.font.glyphs[g]) throw new Error(`No glyph ${g}`);
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push({ op: step.op, args: localizeArgs(args), master, allMasters });
    }
    return groups;
  }

  function summarizeWarnings(warnings) {
    const seen = new Set();
    return warnings.filter((w) => {
      const key = `${w.code}|${w.message}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  // ---------------------------------------------------------------- tools

  const tools = {
    /** Current font, glyph, master, selection and open proposals. Read-only. */
    context() {
      return {
        font: s.font.familyName,
        masters: s.font.masters.map((m) => m.name),
        glyphs: Object.keys(s.font.glyphs),
        glyph: s.glyph,
        master: masterName(s.master),
        selection: [...s.selection],
        sets: Object.fromEntries([...s.sets].map(([k, v]) => [k, v.count])),
        proposals: [...s.proposals.values()].map((p) => ({ id: p.id, why: p.why, glyphs: Object.keys(p.after) })),
        canUndo: s.undoStack.length > 0,
      };
    },

    /** Run a selector; store the matches as a named set; highlight them. Read-only. */
    async find(selector, { name, inPool = true } = {}) {
      const ctx = { glyph: s.glyph, master: s.master };
      const sel = parseSelector(selector, selectorOptions(s.font));
      const fontWide = !sel.glyphs.current;
      const result = fontWide && inPool && s.pool ? await findInPool(s.pool, s.font, sel, ctx) : findSync(s.font, sel, ctx);
      const handle = name ?? `$c${++setCounter}`;
      s.sets.set(handle, result);
      s.highlight = result.ids;
      s.log.push({ tool: 'find', selector: String(selector), handle, count: result.count });
      emit('find');
      const { ids, parsed, ...concise } = result;
      return { handle, ...concise, ranIn: fontWide && inPool && s.pool ? 'workers' : 'main thread' };
    },

    /** Details for ids or a set handle: coordinates, types, angles, tensions. Read-only. */
    inspect(ref = '@selection', { full = false } = {}) {
      const out = [];
      const addrs = typeof ref === 'string' && ref.startsWith('$') ? s.sets.get(ref)?.ids ?? [] : null;
      const items = addrs ? addrs.map(parseAddress) : resolveIds(ref).map((id) => ({ glyph: s.glyph, master: masterName(s.master), id }));
      for (const a of items.slice(0, full ? 500 : 20)) {
        const g = s.font.glyphs[a.glyph ?? s.glyph];
        const mid = masterById(s.font, a.master)?.id ?? s.master;
        const layer = g.layers[mid];
        const m = measureLayer(layer);
        const rec = m.nodes.get(a.id) ?? m.handles.get(a.id) ?? m.segments.get(a.id) ?? m.paths.get(a.id);
        out.push({ address: `${g.name}/${masterName(mid)}/${rec?.path ?? ''}/${a.id}`, ...round(rec) });
      }
      return { count: items.length, shown: out.length, items: out };
    },

    /** Measures with units, per master. Read-only. */
    measure(prop, ref = '@selection') {
      const m = measures[vocab.resolve(prop) ?? prop];
      if (!m) throw new Error(`Unknown measure ${prop}. Measures: ${Object.keys(measures).join(', ')}`);
      const ids = resolveIds(ref);
      const per = {};
      for (const mid of Object.keys(currentGlyph().layers)) {
        per[masterName(mid)] = Object.fromEntries(ids.map((id) => [id, round(m.fn(currentGlyph().layers[mid], id))]));
      }
      return { measure: prop, unit: m.unit, perMaster: per };
    },

    /**
     * A list of L0 steps on ids. Applies directly as one undo step when it touches
     * reviewThreshold glyphs or fewer; otherwise, or with propose: true, it returns a
     * proposal and nothing changes until commit.
     */
    edit(steps, { why = '', glyph, master, allMasters, propose = false } = {}) {
      if (!Array.isArray(steps)) steps = [steps];
      const groups = groupStepsByGlyph(steps, glyph ?? s.glyph);
      const before = {}, after = {}, warnings = [];
      for (const [name, gsteps] of groups) {
        const g = s.font.glyphs[name];
        const r = runStepsOnGlyph(registry, g, master ?? s.master, gsteps, { allMasters });
        before[name] = g;
        after[name] = r.glyph;
        warnings.push(...r.warnings.map((w) => ({ ...w, glyph: name })));
      }
      for (const [name, g] of Object.entries(after)) warnings.push(...checkGlyph(g).filter((w) => w.code === 'incompatible').map((w) => ({ ...w, glyph: name })));
      const id = `$p${++proposalCounter}`;
      const proposal = { id, why: why || describeSteps(steps), steps, groups: [...groups].map(([g, st]) => ({ glyph: g, steps: st })), master: master ?? s.master, allMasters, before, after, warnings: summarizeWarnings(warnings), fontRev: s.font.rev };
      const agent = settingsOf(s.font).agent;
      const limit = agent.reviewThreshold.glyphs;
      const glyphCount = Object.keys(after).length;
      const listed = steps.find((st) => agent.alwaysPropose.includes(st.op));
      if (listed) propose = true;
      const warningText = proposal.warnings.map((w) => `${w.code}: ${w.message}`);
      if (!propose && glyphCount <= limit) {
        s.proposals.set(id, proposal);
        s.log.push({ tool: 'edit', proposal: id, steps, direct: true });
        const c = tools.commit(id);
        return { applied: true, why: proposal.why, glyphs: c.accepted, stale: c.stale, steps: steps.length, undoLabel: c.undoLabel, warnings: warningText };
      }
      s.proposals.set(id, proposal);
      s.log.push({ tool: 'edit', proposal: id, steps });
      emit('proposal');
      const reason = listed ? `${listed.op} always asks for review` : propose ? 'asked to propose' : `touches ${glyphCount} glyphs, more than ${limit}`;
      return { proposal: id, reason, why: proposal.why, glyphs: Object.keys(after), steps: steps.length, warnings: warningText };
    },

    /** L2 treatments (inkTrap, roundCorner...) are the next milestone. */
    apply(treatment) {
      const id = vocab.resolve(treatment);
      const c = id && vocab.get(id);
      throw new Error(`apply: ${c ? `${c.prefLabel} (${id})` : treatment} is not implemented in this prototype yet. Use find to select targets and edit with L0 steps; treatments compile to the same steps.`);
    },

    /** Code mode runs in a fresh worker; not in this prototype yet. */
    script() {
      throw new Error('script: code mode is not implemented in this prototype yet.');
    },

    /** SVG of the current glyph or a proposal's after state, for the model to look at. Read-only. */
    render(ref) {
      const p = typeof ref === 'string' && s.proposals.get(ref);
      const g = p ? Object.values(p.after)[0] : currentGlyph();
      const m = masterById(s.font, s.master);
      return layerToSVG(g.layers[s.master], { metrics: m.metrics });
    },

    /** Checks on the current glyph or a proposal. Read-only. */
    check(ref) {
      const p = typeof ref === 'string' && s.proposals.get(ref);
      const glyphs = p ? Object.values(p.after) : [currentGlyph()];
      return glyphs.flatMap((g) => checkGlyph(g).map((w) => ({ glyph: g.name, master: masterName(w.master), code: w.code, message: w.message })));
    },

    /** Accept a proposal (whole or by glyph), or reject it. Changes the font. */
    commit(id, { reject = false, glyphs, exceptGlyphs } = {}) {
      const p = s.proposals.get(id ?? [...s.proposals.keys()].pop());
      if (!p) throw new Error(`No open proposal ${id ?? ''}`.trim());
      s.proposals.delete(p.id);
      if (reject) { s.log.push({ tool: 'commit', proposal: p.id, rejected: true }); emit('commit'); return { rejected: p.id }; }
      const accepted = [], stale = [];
      const entry = { label: p.why, glyphs: {} };
      for (const { glyph: name, steps } of p.groups) {
        if (glyphs && !glyphs.includes(name)) continue;
        if (exceptGlyphs?.includes(name)) continue;
        let next = p.after[name];
        const now = s.font.glyphs[name];
        if (now !== p.before[name]) {
          // The person edited this glyph while the proposal was open: rebase by stable id.
          try { next = runStepsOnGlyph(registry, now, p.master, steps, { allMasters: p.allMasters }).glyph; }
          catch { stale.push(name); continue; }
        }
        next = finish(now, next);
        entry.glyphs[name] = { before: now, after: next };
        replaceGlyph(name, next);
        accepted.push(name);
      }
      if (accepted.length) { s.undoStack.push(entry); s.redoStack = []; }
      pruneSelection();
      s.log.push({ tool: 'commit', proposal: p.id, accepted });
      emit('commit');
      return { accepted, stale, undoLabel: p.why };
    },

    /** Undo, redo, list. Changes the font. */
    history(action = 'list') {
      if (action === 'undo' || action === 'redo') {
        const from = action === 'undo' ? s.undoStack : s.redoStack;
        const to = action === 'undo' ? s.redoStack : s.undoStack;
        const entry = from.pop();
        if (!entry) return { [action]: null };
        for (const [name, { before, after }] of Object.entries(entry.glyphs)) replaceGlyph(name, action === 'undo' ? before : after);
        to.push(entry);
        pruneSelection();
        emit('history');
        return { [action]: entry.label };
      }
      return { undo: s.undoStack.map((e) => e.label), redo: s.redoStack.map((e) => e.label) };
    },

    /** Operations, vocabulary terms and the glossary. Read-only. */
    describe(name) {
      if (!name) return { operations: registry.list().map((o) => `${o.namespace}.${o.name}: ${o.summary}`), tools: Object.keys(tools) };
      if (registry.has(name)) return registry.describe(name);
      const id = vocab.resolve(name);
      if (id) {
        const c = vocab.get(id);
        if (c.scheme === 'operation') return registry.describe(id);
        return { id, scheme: c.scheme, prefLabel: c.prefLabel, altLabel: c.altLabel, definition: c.definition, scopeNote: c.scopeNote, excludes: c.excludes, broader: c.broader };
      }
      throw new Error(`Nothing called "${name}". Try describe() for the list.`);
    },
  };

  function pruneSelection() {
    const layer = currentGlyph().layers[s.master];
    for (const id of [...s.selection]) if (!findPoint(layer, id)) s.selection.delete(id);
  }

  // ---------------------------------------------------------------- canvas side

  const canvas = {
    /** Show a transient glyph during a drag; nothing reaches history. */
    preview(glyphData) {
      s.preview = glyphData ? { glyph: s.glyph, data: glyphData } : null;
      emit('preview');
    },
    /** Run steps from the canvas as one undo step (a gesture). Same operations, same log. */
    commitSteps(steps, label, { allMasters = s.allMasters || undefined } = {}) {
      const g = currentGlyph();
      const r = runStepsOnGlyph(registry, g, s.master, steps, { allMasters });
      const next = finish(g, r.glyph);
      s.preview = null;
      replaceGlyph(s.glyph, next);
      if (allMasters && registry.get(steps[0]?.op)?.masters !== 'all') label = `${label} (all masters)`;
      s.undoStack.push({ label, glyphs: { [s.glyph]: { before: g, after: next } } });
      s.redoStack = [];
      pruneSelection();
      s.log.push({ tool: 'gesture', label, steps });
      emit('gesture');
      return { warnings: summarizeWarnings(r.warnings) };
    },
    setSelection(ids, { byAgent = false } = {}) {
      s.selection = new Set(ids);
      s.agentSelection = byAgent;
      emit('selection');
    },
    setGlyph(name) { if (s.font.glyphs[name]) { s.glyph = name; s.selection.clear(); s.highlight = null; emit('glyph'); } },
    setMaster(id) { if (masterById(s.font, id)) { s.master = masterById(s.font, id).id; s.selection.clear(); emit('master'); } },
    clearHighlight() { s.highlight = null; emit('highlight'); },
    /** The opt-in "move in all masters" mode for gestures. */
    setAllMasters(on) { s.allMasters = !!on; emit('mode'); },
  };

  return {
    state: s,
    tools,
    canvas,
    registry,
    vocab,
    get font() { return s.font; },
    get glyph() { return s.preview?.data ?? currentGlyph(); },
    get layer() { return (s.preview?.data ?? currentGlyph()).layers[s.master]; },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    /** Replace the font with one opened from a file. Clears undo, proposals, sets and selection. */
    loadFont(font, { glyph } = {}) {
      s.font = font;
      s.glyph = glyph && font.glyphs[glyph] ? glyph : Object.keys(font.glyphs)[0];
      s.master = font.masters[0].id;
      s.selection.clear(); s.sets.clear(); s.proposals.clear();
      s.undoStack = []; s.redoStack = []; s.preview = null; s.highlight = null;
      s.allMasters = settingsOf(font).font.moveInAllMasters;
      s.log.push({ tool: 'open', font: font.familyName });
      emit('font');
    },
    /** Record where the font is saved (project id and folder) without touching history. */
    setProject(project) { s.font = { ...s.font, project }; },
  };
}

function describeSteps(steps) {
  return steps.map((st) => st.op).join(', ');
}

function round(rec) {
  if (rec == null) return rec;
  if (typeof rec === 'number') return Math.round(rec * 100) / 100;
  if (Array.isArray(rec)) return rec.map(round);
  if (typeof rec === 'object') return Object.fromEntries(Object.entries(rec).map(([k, v]) => [k, round(v)]));
  return rec;
}
