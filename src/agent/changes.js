// What an edit changes, for the session: steps normalized to full addresses, the glyph and kerning
// diffs a proposal shows, the changes applied as one undo entry, components an edit would break, and
// the project fields it read and wrote. Split from session.js; each helper reads the session state s, and
// applyGlyphChanges replaces s.font.

import { registry } from '../kernel/index.js';
import { addressesOf, localizeArgs, localizeNested, checkStep } from '../core/compose.js';
import { masterById, resolveTarget, splitTarget, brokenComponents, everyLayer, targetLabel, glyphNamed } from '../core/model.js';
import { ensureGlyphIds, glyphNameOf, ulid } from '../core/ids.js';
import { kerningChanges } from '../core/kerning.js';
import { PROJECT_FIELDS, fieldsDiff, applyFields, fieldChanges, readField, fieldHash, isScalarLeaf, fieldLabel } from '../core/projectFields.js';

/** Operation namespaces whose structural edits may run in one master, as a repair. */
const LOCAL_REPAIR = new Set(['node', 'handle', 'segment', 'path']);

const RENAMES = new Set(['renameGlyph', 'renameGlyphs']);

/**
 * @param {any} s the session state
 * @param {{ masterName: (id: string) => string, mintId?: (name: string, taken: Set<string>) => string, useOps?: (names: string[]) => void }} helpers
 *   mintId: makes a created glyph's id (the session script's, which reuses an id a replayed script recorded)
 *   useOps: told the ops of every edit, for the saved script's "# ops" line
 */
export function changeHelpers(s, { masterName, mintId = () => ulid(), useOps = () => {} }) {
  /**
   * Normalize edit steps: local ids in the arguments, and the glyph and master a
   * full address names (n/Bold/p1/n4). A step with no glyph keeps none: it runs
   * on the glyph the edit created last, else the edit's default glyph.
   * @param {any[]} steps @param {boolean} [everyMaster] the edit's own allMasters, for the steps that say nothing
   */
  function normalizeSteps(steps, everyMaster) {
    useOps(steps.map((step) => step?.op));
    // The masters the edit names itself, which an address can name before the font has them.
    const named = new Set(steps.filter((step) => step.op === 'addMaster' || step.op === 'setMaster').flatMap((step) => [step.args?.id, step.args?.name]));
    return steps.map((step) => {
      checkStep(step);
      const args = step.args ?? {};
      const addrs = addressesOf(args), addr = addrs[0] ?? null, star = addrs.some((a) => a.master === '*');
      const glyph = step.glyph ?? addr?.glyph ?? undefined;
      let master = step.master ? resolveTarget(s.font, step.master) ?? step.master : undefined;
      if (!master && addr?.master && !star) master = resolveTarget(s.font, addr.master) ?? addr.master;
      const allMasters = stepScope(step) ?? step.allMasters ?? (star ? true : undefined);
      if (star && (allMasters === false || master)) throw new Error(`${step.op}: an address in it names every master (*), and the step is for ${master ? targetLabel(s.font, master) : 'one'}. Give one or the other`);
      oneLayer(step, addrs, registry.get(step.op).scope === 'font' ? args.glyph ?? glyph : glyph, master, allMasters ?? everyMaster, named);
      const out = { op: step.op, args: localizeNested(registry.has(step.op) && registry.get(step.op).scope === 'font' ? args : localizeArgs(args)) };
      if (glyph !== undefined) out.glyph = glyph;
      if (master !== undefined) out.master = master;
      if (step.scope !== undefined) out.scope = step.scope;
      if (allMasters !== undefined) out.allMasters = allMasters;
      // Drawing one master at a time: an addPath that names its master adds the path there only.
      else if (step.op === 'addPath' && step.master) out.allMasters = false;
      return out;
    });
  }

  /**
   * Refuse a step with an address it would not follow (#1057): a step runs on one glyph, in one layer or in every master.
   * @param {any} step @param {{ glyph: string | null, master: string | null }[]} addrs @param {string | undefined} glyph @param {string | undefined} master
   * @param {boolean | undefined} allMasters @param {ReadonlySet<string>} own the masters the edit adds or renames, by those names
   */
  function oneLayer(step, addrs, glyph, master, allMasters, own) {
    const other = addrs.find((a) => a.glyph !== glyph);
    if (other) throw new Error(`${step.op}: the step is on ${glyph}, and an address in it names ${other.glyph}. Give each glyph a step of its own`);
    const named = addrs.map((a) => a.master).filter((m) => m && m !== '*'), unknown = named.find((m) => !resolveTarget(s.font, m) && !own.has(splitTarget(m)[0]));
    if (unknown) throw new Error(`${step.op}: no master ${unknown}, which an address in it names. Masters: ${s.font.masters.map((/** @type {any} */ m) => m.name).join(', ')}; an intermediate layer is Master~id, such as Light~i1`);
    if (allMasters ?? registry.get(step.op).masters === 'all') return;
    const layer = named.find((m) => (resolveTarget(s.font, m) ?? m) !== master);
    if (layer) throw new Error(`${step.op}: the step is on ${targetLabel(s.font, String(master))}, and an address in it names ${layer}. Give each layer a step of its own`);
  }

  /**
   * A step's explicit master scope: "this" (its master only) or "all" (every master,
   * failing whole if any master cannot take it), as allMasters; undefined for the
   * operation's own default. "this" on a structural operation is a repair of one
   * master, allowed for nodes, handles, segments and paths only.
   */
  function stepScope(step) {
    if (step.scope === undefined) return undefined;
    if (step.scope !== 'this' && step.scope !== 'all') throw new Error(`${step.op}: scope is "this" (the step's master only) or "all" (every master), not "${step.scope}"`);
    if (step.allMasters !== undefined && step.allMasters !== (step.scope === 'all')) throw new Error(`${step.op}: scope "${step.scope}" and allMasters ${step.allMasters} disagree; give one`);
    const def = registry.get(step.op);
    if (step.scope === 'this' && def.masters === 'all' && !LOCAL_REPAIR.has(def.namespace)) {
      throw new Error(`${step.op} runs in every master, so the masters stay compatible; scope "this" is for repairing one master's nodes, handles, segments or paths`);
    }
    return step.scope === 'all';
  }

  /** The master ids a step runs in, in font order: what scope resolves to. */
  function stepMasters(step, m, allMasters) {
    const def = registry.get(step.op);
    const ids = s.font.masters.map((x) => x.id);
    if (def.scope === 'font') return ids;
    const all = step.allMasters ?? allMasters ?? (def.masters === 'all' && ids.length > 1);
    return all ? ids : [step.master ?? m];
  }

  /** The glyphs that differ between two fonts, by identity: { before, after } with undefined for absent. */
  function diffGlyphs(a, b) {
    const before = {}, after = {};
    for (const name of new Set([...Object.keys(a.glyphs), ...Object.keys(b.glyphs)])) {
      const was = glyphNamed(a, name), now = glyphNamed(b, name);
      if (was === now) continue;
      before[name] = was;
      after[name] = now;
    }
    return { before, after };
  }

  /**
   * The glyph pairs whose kerning an edit changes, per master: { pairs: n, masters: { Bold: [{ pair, before, after }] } },
   * or null when no master's groups or pairs changed. A master the edit adds is compared with itself as it was
   * added (notingMasters), so the pairs it was given with its drawing are not changes and those set after it are.
   * @param {any[]} beforeMasters @param {any[]} afterMasters @param {Map<string, any>} [added]
   */
  function kerningPreview(beforeMasters, afterMasters, added = new Map()) {
    if (beforeMasters === afterMasters) return null;
    const out = {};
    let pairs = 0, touched = false;
    for (const m of afterMasters) {
      const old = beforeMasters.find((x) => x.id === m.id), was = old ?? added.get(m.id);
      if (!was || (was.groups === m.groups && was.kerning === m.kerning)) continue;
      const changes = kerningChanges(was, m);
      if (old || changes.length) touched = true;
      if (changes.length) { out[m.name] = changes; pairs += changes.length; }
    }
    // A master added, moved or renamed changes no pair, and a count of 0 read as a font with no kerning (#747).
    return touched ? { pairs, masters: out } : null;
  }

  /**
   * The registry to run the steps with, and the masters they add, by id, each as its addMaster left it: the one run
   * notes them, so a report compares with them at no cost. Steps that add none get the registry itself.
   * @param {any[]} steps
   */
  function notingMasters(steps) {
    /** @type {Map<string, any>} */
    const added = new Map();
    if (!steps.some((st) => st.op === 'addMaster')) return { registry, added };
    const def = registry.get('addMaster');
    const fn = (/** @type {any} */ font, /** @type {any} */ args, /** @type {any} */ ctx) => {
      const r = /** @type {any} */ (def.fn(font, args, ctx)), id = r.info.master.id;
      added.set(id, r.font.masters.find((/** @type {any} */ m) => m.id === id));
      return r;
    };
    return { registry: { ...registry, get: (/** @type {string} */ op) => (op === 'addMaster' ? { ...def, fn } : registry.get(op)) }, added };
  }

  /**
   * Set, add or (with undefined) remove glyphs as one font revision; order sets the glyph order,
   * masters the masters and meta whole-value project fields, in the same revision.
   */
  function applyGlyphChanges(changes, order, masters, meta = null) {
    const glyphs = { ...s.font.glyphs };
    for (const [name, g] of Object.entries(changes)) {
      if (g === undefined) delete glyphs[name];
      else glyphs[name] = g;
    }
    let ordered = glyphs;
    if (order) {
      ordered = {};
      for (const name of order) if (Object.hasOwn(glyphs, name)) ordered[name] = glyphs[name];
      for (const name of Object.keys(glyphs)) if (!Object.hasOwn(ordered, name)) ordered[name] = glyphs[name];
    }
    s.font = { ...(meta ? applyFields(s.font, meta) : s.font), glyphs: ordered, ...(masters ? { masters } : {}), rev: (s.font.rev ?? 0) + 1 };
    // A glyph an edit created gets its id here, not in the op, so ops stay deterministic. The script
    // records the id it minted and a replay reuses it, unless another glyph already holds it.
    const taken = new Set();
    for (const g of Object.values(s.font.glyphs)) if (g.id) taken.add(g.id);
    ensureGlyphIds(s.font, (name) => { const id = mintId(name, taken); taken.add(id); return id; });
  }

  /**
   * Component placements that `changes` would break (a missing base or a loop) and
   * that are not broken already, so an older defect in the font never blocks an edit.
   */
  function newlyBrokenComponents(changes) {
    if (!Object.keys(changes).length) return [];
    const glyphs = { ...s.font.glyphs };
    for (const [name, g] of Object.entries(changes)) {
      if (g === undefined) delete glyphs[name];
      else glyphs[name] = g;
    }
    const candidate = { ...s.font, glyphs };
    // The changed glyphs, and every glyph that places one of them.
    const hosts = new Set(Object.keys(changes).filter((n) => glyphs[n]));
    for (const g of Object.values(glyphs)) {
      if (everyLayer(g).some(([, l]) => l.components?.some((c) => Object.hasOwn(changes, c.base)))) hosts.add(g.name);
    }
    const idOf = (font, name) => glyphNamed(font, name)?.id ?? name;
    const key = (font, b) => [idOf(font, b.host), b.target, b.placement, b.base, b.reason].join('|');
    const ids = new Set([...hosts].map((n) => idOf(candidate, n)));
    const was = Object.keys(s.font.glyphs).filter((n) => ids.has(idOf(s.font, n)) || hosts.has(n));
    const before = new Set(brokenComponents(s.font, was).map((b) => key(s.font, b)));
    return brokenComponents(candidate, [...hosts]).filter((b) => !before.has(key(candidate, b)));
  }

  /**
   * The error commit throws for a partial accept that would break components. required: the names to pick as well, as the
   * proposal has them, which is how a pick is read; the message says the name a glyph has now beside it where they differ.
   * @param {any} p @param {any[]} broken @param {Set<string>} inProposal @param {Record<string, any>} changes
   * @param {{ toPick: (name: string) => string | undefined, say: (name: string) => string, missing: (name: string) => boolean, whole: boolean }} names for one of the font's names, the proposal's to pick as well and both for a message; missing: whether the font lost that glyph since; whole: whether nothing was left out, so there is no selection to revise
   */
  function componentRefusal(p, broken, inProposal, changes, { toPick, say, missing, whole }) {
    const needed = [...new Set(broken.flatMap((b) => [b.base, b.host]))]
      .filter((n) => inProposal.has(n) && !Object.hasOwn(changes, n) && toPick(n) !== undefined);
    const required = [...new Set(needed.map(toPick))];
    const byPlacement = new Map();
    for (const b of broken) {
      const k = `${b.host}|${b.placement}|${b.base}|${b.reason}`;
      if (!byPlacement.has(k)) byPlacement.set(k, { ...b, masters: [] });
      byPlacement.get(k).masters.push(targetLabel(s.font, b.target));
    }
    const list = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : xs[0]);
    // A component the font has already can be taken out of the way first, and one that the proposal places cannot. The edit can rename the glyph
    // that places it and its base, so for a whole accept both are said as the font has them.
    const inFont = (/** @type {any} */ b) => {
      const id = changes[b.host]?.id, host = id == null || glyphNamed(s.font, b.host)?.id === id ? b.host : glyphNameOf(s.font, id) ?? b.host;
      const placed = everyLayer(glyphNamed(s.font, host) ?? { layers: {} }).flatMap(([, l]) => l.components ?? []).find((/** @type {any} */ c) => c.id === b.placement);
      // A record can put the component on another glyph: then its base of today is not the one that goes.
      const goes = () => !Object.values({ ...s.font.glyphs, ...changes }).some((g) => g?.id === glyphNamed(s.font, placed.base)?.id);
      return whole && placed && Object.hasOwn(changes, placed.base) && (placed.base === b.base || goes()) ? { host, base: placed.base } : null;
    };
    const lines = [...byPlacement.values()].map((b) => (b.reason === 'cycle'
      ? `${say(b.host)} would place ${say(b.base)} (${b.placement}) in a loop in ${list(b.masters)}.`
      : `${say(inFont(b)?.host ?? b.host)} uses ${say(inFont(b)?.base ?? b.base)} (${b.placement}) in ${list(b.masters)}, which ${missing(b.base) ? 'is not in the font any more' : `${whole ? 'the proposal' : 'this selection'} ${whole || Object.hasOwn(changes, b.base) ? 'renames or deletes' : 'leaves out'}`}.`));
    const fix = required.length ? ` Include ${list(needed.map(say))} to keep the new component, or revise your selection.` : !whole ? ' Revise your selection.' : broken.every(inFont) ? ` Decompose or change ${list([...new Set(broken.map((b) => say(inFont(b)?.host ?? b.host)))])} first, or reject the proposal.` : ' Reject the proposal, and make the edit again without that component.';
    const err = new Error(`${p.id} was not accepted. ${lines.join(' ')}${fix} ${p.id} is still open.`);
    Object.assign(err, { code: 'component-broken', proposal: p.id, broken: [...byPlacement.values()], required });
    return err;
  }

  /**
   * Typed project changes (issue #60, src/core/projectFields.js). A proposal and an undo entry carry
   * the whole-value fields an edit changes (meta: family name, default master, designspace, derived
   * italics) next to the glyph changes and the masters record (masters with their metrics and
   * kerning), as one step. fields lists the exact leaves for review; reads holds a hash of each
   * written leaf as it was, so a commit can tell that a leaf changed since (see editTools commit).
   */
  const metaDiff = (a, b) => fieldsDiff(a, b);
  const metaStale = (meta) => !!meta && meta.keys.some((k) => PROJECT_FIELDS[k].get(s.font) !== meta.before[k]);
  /** The written leaves whose value now differs from what the proposal read: [{ key, label }]. */
  function staleReads(p) {
    if (!p.reads) return [];
    // A rename carries the names in a derived style's swaps as they are when it runs, so it overwrites no change there.
    const onlyRenames = p.steps.every((/** @type {any} */ st) => RENAMES.has(st.op) || registry.get(st.op).scope !== 'font');
    return Object.entries(p.reads).filter(([key, h]) => isScalarLeaf(key) && !(onlyRenames && key.startsWith('derivedStyles/')) && fieldHash(readField(s.font, key)) !== h)
      .map(([key]) => ({ key, label: fieldLabel(s.font, key) }));
  }
  /**
   * The leaves a proposal's steps change now and it did not show: they set each to the value it had then, so it was changed since (#1036).
   * A master made since is no such change, nor are the names in a derived style's swaps, which a rename carries along.
   * @param {any} p @param {import('../core/projectFields.js').FieldChange[]} changes @param {(key: string) => boolean} showed @param {any[]} results of the run that made the changes @returns {string[]}
   */
  function ownValuesChanged(p, changes, showed, results) {
    // A derived style no step set changes only as a rename carries its swaps. Each step says the id it set.
    const styles = new Set(results.flatMap((r) => (r.op === 'setDerivedStyle' ? [`derivedStyles/${r.target}`] : [])));
    return changes.map((f) => f.key).filter((key) => isScalarLeaf(key) && !showed(key) && (!key.startsWith('derivedStyles/') || styles.has(key)) && (!key.startsWith('masters/') || p.masterIds.includes(key.split('/')[1])));
  }
  /** The leaves an edit writes and a hash of each as it was: { fields, reads }. */
  function fieldRecord(a, b) {
    const fields = fieldChanges(a, b);
    return { fields, reads: Object.fromEntries(fields.map((f) => [f.key, fieldHash(f.before)])) };
  }
  return { normalizeSteps, stepMasters, diffGlyphs, kerningPreview, notingMasters, applyGlyphChanges, newlyBrokenComponents, componentRefusal, metaDiff, metaStale, staleReads, ownValuesChanged, fieldRecord };
}
