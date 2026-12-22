// The session's tools that adjust what is already drawn: recipes (accented letters built from
// components), spacing (metrics-key links) and tune (a treatment placement's parameters). Each change
// goes through edit, as one undo step or a proposal.

import { planRecipes } from './recipes.js';
import { masterById, layerMetrics, layerInView, masterOfTarget, resolveLayerTarget, glyphNamed, sourceTargets, splitTarget } from '../core/model.js';
import { validate } from '../core/schema.js';
import { treatments, liveLayer, treatmentEnv, treatmentDefaults, targetId, effectiveParams, relevantParams } from '../treatments/index.js';
import { resolveSpacing, refreshSteps } from '../core/spacing.js';
import { fmtLength, round, noGlyph } from './toolOutput.js';

/** shared: the session's state and helpers, built by createSession in session.js. */
export function tuneTools(shared) {
  const { s, masterName } = shared;

  return {
    /**
     * Plan accented letters from recipes ("U+dieresiscomb+acutecomb=Udieresisacute"),
     * classifying each as ready or by what blocks it (src/agent/recipes.js). With
     * build: true, the ready ones are built as one edit, their marks bound live to
     * the anchors they attach by; blocked ones are reported and never built. With plan: true
     * the build is a dry run: its diff, nothing changed.
     * @param {any} lines
     * @param {{ build?: boolean, replace?: boolean, why?: string, propose?: boolean, plan?: boolean }} [opts]
     */
    recipes(lines, { build = false, replace = false, why = '', propose = false, plan = false } = {}) {
      const plans = planRecipes(s.font, lines, { replace });
      const shown = plans.map(({ steps, ...p }) => p);
      const ready = plans.filter((p) => p.status === 'ready');
      if (!build) return { recipes: shown, ready: ready.length, blocked: plans.length - ready.length };
      if (!ready.length) return { recipes: shown, ready: 0, blocked: plans.length, built: [] };
      const r = shared.tools.edit(ready.flatMap((p) => p.steps), { why: why || `Build ${ready.map((p) => p.target).join(', ')} from components`, propose, plan });
      if (plan) return { recipes: shown, ready: ready.length, blocked: plans.length - ready.length, ...r };
      return { recipes: shown, ready: ready.length, blocked: plans.length - ready.length, built: ready.map((p) => p.target), ...r };
    },
    /**
     * Spacing links (metrics keys). action 'status' (read-only): every linked sidebearing per master,
     * with its rule, where it reads from (chain), the actual and target values, and its status, listed
     * as stale, unresolved, overridden (a master's own link over the shared one) and ok.
     * action 'refresh': bring every stale sidebearing to its target as one edit (one undo step),
     * in dependency order; any unresolved link stops the whole refresh and nothing changes.
     */
    spacing({ action = 'status', glyphs = undefined, master = undefined, why = undefined } = {}) {
      let names = typeof glyphs === 'string' ? glyphs.split(',').map((x) => x.trim()).filter(Boolean) : glyphs ?? null;
      if (names && !names.length) names = null;
      const missing = (names ?? []).filter((n) => !glyphNamed(s.font, n));
      if (missing.length) throw noGlyph(s.font, missing);
      let mids = s.font.masters.map((m) => m.id);
      if (master) {
        const mm = masterById(s.font, masterOfTarget(/** @type {string} */ (resolveLayerTarget(s.font, master)))); // spacing links are per master: Light~i1 reads Light's
        if (!mm) throw new Error(`No master ${master}. Masters: ${s.font.masters.map((x) => x.name).join(', ')}`);
        mids = [mm.id];
      }
      if (action === 'refresh') {
        const { steps, blocked } = refreshSteps(s.font, mids, { glyphs: names });
        if (blocked.length) return { refreshed: false, blocked: blocked.map((b) => ({ ...b, master: masterName(b.master) })), note: 'Nothing changed: fix or remove these links, then refresh again.' };
        if (!steps.length) return { refreshed: false, note: 'Every linked sidebearing already matches its link.' };
        const r = /** @type {any} */ (shared.tools.edit(steps, { why: why || 'Refresh spacing links' }));
        const achieved = {};
        for (const st of steps) {
          const m = layerMetrics(layerInView(s.font.glyphs[st.glyph], st.master), s.font);
          (achieved[st.glyph] ??= {})[masterName(st.master)] = { left: round(m.left), right: round(m.right), target: st.args };
        }
        return { refreshed: !!r.applied, ...(r.proposal ? { proposal: r.proposal, reason: r.reason } : {}), undoLabel: r.undoLabel, order: steps.map((st) => `${st.glyph}/${masterName(st.master)}`), achieved, warnings: r.warnings };
      }
      if (action !== 'status') throw new Error(`spacing: action is status or refresh, not ${action}`);
      const out = { stale: [], unresolved: [], overridden: [], ok: [] };
      for (const mid of mids) {
        for (const f of resolveSpacing(s.font, mid).fields) {
          if (names && !names.includes(f.glyph)) continue;
          const row = { glyph: f.glyph, master: masterName(mid), side: f.side, rule: f.rule, scope: f.scope, actual: f.actual == null ? null : round(f.actual), target: f.target == null ? null : round(f.target), chain: f.chain, ...(f.reason ? { reason: f.reason } : {}) };
          if (f.status === 'unresolved') out.unresolved.push(row);
          else if (f.status === 'stale') out.stale.push(row);
          else out.ok.push(row);
          if (f.overridden) out.overridden.push(row);
        }
      }
      return { unit: 'fontUnit', note: 'A rule\'s target is factor × the source sidebearing + offset, read in the same master. Stale sidebearings change only when refreshed (spacing refresh).', ...out };
    },
    /**
     * Change some params of placed treatments and keep everything else (set merges into their
     * overrides; clear removes overrides so the font default applies again). refs: treatment
     * ids (t1), target ids (nx4x7) or addresses (T/Light/nx4x7) in the glyph. Every master and
     * intermediate layer is evaluated first: if a placement would not be drawn in one, nothing
     * changes and the answer names it and the reason. preview: true returns the same report with an
     * open proposal (the canvas shows its ghost) to accept or reject. Otherwise one undo step.
     * With no set and no clear it changes nothing and reports the current values (inspect: true).
     * @param {string | string[]} refs
     * @param {{ set?: Record<string, any>, clear?: string[], glyph?: string, preview?: boolean, why?: string }} [o]
     */
    tune(refs, { set = {}, clear = [], glyph, preview = false, why } = {}) {
      const list = (Array.isArray(refs) ? refs : String(refs ?? '').split(/[\s,]+/)).filter(Boolean);
      if (!list.length) throw new Error('tune: name the treatments to change, such as tune t1 --depth 40 (cuts lists them)');
      // With nothing to set or clear, tune only reports: the current values, per master.
      const inspect = !Object.keys(set).length && !clear.length;
      const both = clear.filter((k) => k in set);
      if (both.length) throw new Error(`tune: ${both.join(', ')} is both set and cleared`);
      const byGlyph = new Map();
      for (const ref of list) {
        const parts = String(ref).split('/');
        const gname = parts.length > 1 ? parts[0] : glyph ?? s.glyph;
        const key = parts[parts.length - 1];
        const g = glyphNamed(s.font, gname);
        if (!g) throw new Error(`tune: no glyph ${gname}`);
        const placed = new Map();
        for (const layer of Object.values(g.layers)) for (const t of layer.treatments ?? []) placed.set(t.id, t);
        let ids = placed.has(key) ? [key] : [...placed.values()].filter((t) => targetId(t.target) === key).map((t) => t.id);
        if (!ids.length) throw new Error(`tune: no treatment ${key} in ${gname}. Placed: ${[...placed.values()].map((t) => `${t.id} at ${targetId(t.target)}`).join(', ') || 'none'}; apply one first`);
        if (ids.length > 1) throw new Error(`tune: ${key} in ${gname} carries ${ids.join(' and ')}; name one of them`);
        if (!byGlyph.has(gname)) byGlyph.set(gname, new Set());
        byGlyph.get(gname).add(ids[0]);
      }
      const keysOf = (t) => Object.keys(treatments[t.type].params.properties ?? {});
      const placements = [];
      const steps = [];
      let rejected = false;
      const affected = new Set();
      /** @param {Record<string, any> | undefined} p */
      const tuned = (p) => { const q = { ...(p ?? {}), ...set }; for (const k of clear) delete q[k]; return q; };
      for (const [gname, ids] of byGlyph) {
        const g = glyphNamed(s.font, gname);
        for (const id of ids) {
          const anyLayer = Object.values(g.layers).find((l) => l.treatments?.some((t) => t.id === id));
          const stored = anyLayer.treatments.find((t) => t.id === id);
          const T = treatments[stored.type];
          const unknown = [...Object.keys(set), ...clear].filter((k) => !keysOf(stored).includes(k));
          if (unknown.length) throw new Error(`tune: ${stored.type} has no param ${unknown.join(', ')}. Params: ${keysOf(stored).join(', ')}`);
          const problems = validate(T.params, set, 'set');
          if (problems.length) throw new Error(`tune ${id}: ${problems.join('; ')}`);
          const params = { ...(stored.params ?? {}), ...set };
          for (const k of clear) delete params[k];
          const perMaster = {};
          // Every master, then the glyph's intermediate layers, which the step changes too (#727).
          for (const target of [...s.font.masters.map((m) => m.id), ...sourceTargets(g).filter((t) => splitTarget(t)[1])]) {
            const layer = layerInView(g, target);
            if (!layer?.treatments?.some((t) => t.id === id)) continue;
            const name = masterName(target);
            const env = treatmentEnv(s.font, target);
            // Inspecting changes nothing, so the layer as it stands is both before and after.
            // Every placement this call tunes in the glyph changes at once, so two that share a side are judged together.
            const hyp = inspect ? layer : { ...layer, treatments: layer.treatments.map((t) => (ids.has(t.id) ? { ...t, params: tuned(t.params) } : t)) };
            const after = liveLayer(hyp, env);
            const before = inspect ? after : liveLayer(layer, env);
            const done = after.applied.find((a) => a.id === id);
            const wasDrawn = before.applied.some((a) => a.id === id);
            // A new value can also push a neighbour off (two cuts that would meet on a shared side):
            // that master would draw one placement fewer than the others, so it is refused too.
            const lost = before.applied.filter((a) => a.id !== id && !after.applied.some((b) => b.id === a.id));
            if (!inspect && JSON.stringify(after.layer.paths) !== JSON.stringify(before.layer.paths)) affected.add(`${gname}/${name}`);
            if (done && !lost.length) {
              // A line-fill's pattern and an inline's end are words, not numbers, but they say what the master drew.
              const resolved = Object.fromEntries([
                ...['pattern', 'end'].filter((k) => typeof done[k] === 'string').map((k) => [k, done[k]]),
                ...['depth', 'aperture', 'radius', 'drawnRadius', 'length', 'turn', 'extend', 'thickness', 'bracket', 'count', 'weight', 'inset', 'width', 'offset', 'endWall', 'angle', 'step', 'lineCount', 'dropped', 'contours', 'stem'].filter((k) => typeof done[k] === 'number').map((k) => [k, round(done[k])]),
                // Set, but with no effect on this drawing: an end wall on an inline that runs through its ends.
                ...(done.ignored?.length ? [['ignored', done.ignored]] : []),
              ]);
              perMaster[name] = { drawn: true, ...resolved };
            } else {
              rejected = true;
              const reason = done
                ? lost.map((a) => `${a.id} would no longer be drawn: ${after.skipped.find((k) => k.id === a.id)?.reason ?? 'not drawn'}`).join('; ')
                : after.skipped.find((k) => k.id === id)?.reason ?? 'not drawn';
              perMaster[name] = { drawn: false, reason, ...(wasDrawn ? {} : { invalidated: true }) };
            }
          }
          const defaults = treatmentDefaults(s.font, stored.type);
          placements.push({
            glyph: gname, id, type: stored.type, target: stored.target,
            explicit: params,
            inherited: Object.fromEntries(Object.entries(defaults).filter(([k]) => !(k in params))),
            effective: relevantParams(stored.type, effectiveParams({ type: stored.type, params }, { defaults: { [stored.type]: defaults } })),
            perMaster,
          });
          steps.push({ op: 'setTreatmentParams', glyph: gname, args: { id, ...(Object.keys(set).length ? { set } : {}), ...(clear.length ? { clear } : {}) }, allMasters: true });
        }
      }
      // Several placements at once: a param they disagree on shows as mixed.
      const keys = [...new Set(placements.flatMap((p) => Object.keys(p.effective)))];
      const values = Object.fromEntries(keys.map((k) => {
        const vs = [...new Set(placements.map((p) => JSON.stringify(p.effective[k] ?? null)))];
        return [k, vs.length === 1 ? JSON.parse(vs[0]) : 'mixed'];
      }));
      const skippedMasters = placements.flatMap((p) => Object.entries(p.perMaster).filter(([, v]) => !v.drawn).map(([mname, v]) => ({ glyph: p.glyph, id: p.id, master: mname, reason: v.reason, ...(v.invalidated ? { invalidated: true } : {}) })));
      const report = { placements, values, skippedMasters, affected: [...affected] };
      if (inspect) return { inspect: true, placements, values, skippedMasters };
      if (rejected) {
        s.log.push({ tool: 'tune', refs: list, set, clear, result: 'rejected' });
        return { applied: false, rejected: true, ...report, note: 'Nothing changed: every placement must still be drawn in every master. Change the value for the masters or intermediate layers named (a length can be per master, such as { Light: 20, Bold: 40 }; an intermediate layer takes its master\'s value) or pick other targets.' };
      }
      // A count, an angle, a pattern or a switch is not a length: only lengths read as units.
      const plain = (/** @type {string} */ k, /** @type {any} */ v) => typeof v === 'boolean' || placements.some((p) => {
        const sc = treatments[p.type].params.properties?.[k];
        return sc?.type === 'integer' || sc?.type === 'number' || !!sc?.enum;
      });
      const what = [...Object.entries(set).map(([k, v]) => `${k} ${plain(k, v) ? v : fmtLength(v)}`), ...clear.map((k) => `${k} back to the default`)].join(', ');
      const label = why ?? `Tune ${placements.map((p) => `${p.glyph} ${p.id}`).join(', ')}: ${what}`;
      const opts = { why: label, propose: preview, proposeReason: preview ? 'a preview: accept it to keep the change, reject it to leave everything as it was' : undefined };
      const r = /** @type {any} */ (shared.tools.edit(steps, /** @type {any} */ (opts)));
      s.log.push({ tool: 'tune', refs: list, set, clear, result: r.proposal ?? 'applied' });
      return { ...r, ...report };
    },
  };
}
