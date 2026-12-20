// The session's read-only tools about text: kerning (pairs, groups and why a pair has the value
// it has) and sample (saved proof samples, their text and the fonts built for them). Split from
// readTools.js. Each has a CLI spelling in cli.js.

import { masterById, masterOfTarget, resolveLayerTarget, glyphNamed } from '../core/model.js';
import { explainPair, groupName, groupProblems, kerningMembership } from '../core/kerning.js';
import { noGlyph } from './toolOutput.js';
import { proofTrace } from '../core/alternates.js';
import { defaultProofText } from '../core/text.js';

/** shared: the session's state and helpers, built by createSession in session.js. */
export function textTools(shared) {
  const { s, glyphsInView } = shared;

  return {
    /**
     * Kerning, read-only. pair "T odieresis" (or ["T", "odieresis"]): why the pair has its value in
     * each master (the first glyph's right group, the second's left group, the four candidate records
     * strongest first, the winner). One glyph name: its groups in each master. Nothing: every kerning
     * group with its members, glyphs in two groups on one side, and groups that differ between masters.
     */
    kerning(query, { master = undefined } = {}) {
      const parts = Array.isArray(query) ? query : String(query ?? '').trim().split(/\s+/).filter(Boolean);
      let ms = s.font.masters;
      if (master) {
        const mm = masterById(s.font, masterOfTarget(/** @type {string} */ (resolveLayerTarget(s.font, master)))); // kerning is per master: Light~i1 reads Light's
        if (!mm) throw new Error(`No master ${master ?? s.master}. Masters: ${s.font.masters.map((x) => x.name).join(', ')}`);
        ms = [mm];
      }
      for (const g of parts) if (!glyphNamed(s.font, g)) throw noGlyph(s.font, g);
      const note = 'Right group: the glyph\'s group when it comes first in a pair (UFO public.kern1). Left group: when it comes second (public.kern2). Precedence: exact pair, glyph-group, group-glyph, group-group; an explicit 0 suppresses inheritance.';
      if (parts.length === 2) {
        const perMaster = {};
        for (const m of ms) {
          const e = explainPair(m.kerning, m.groups, parts[0], parts[1]);
          perMaster[m.name] = {
            // stored: false means no record applies (the pair is unkerned), which differs from a stored 0.
            value: e.value, stored: !!e.winner, rightGroup: e.rightGroup && groupName(e.rightGroup), leftGroup: e.leftGroup && groupName(e.leftGroup),
            winner: e.winner ? { scope: e.winner.scope, first: e.winner.first, second: e.winner.second, value: e.winner.value } : null,
            candidates: e.candidates.map((c) => ({ scope: c.scope, first: c.first, second: c.second, stored: c.value !== undefined, value: c.value ?? null, ...(c.missing ? { missing: c.missing } : {}) })),
            ...(e.ambiguous.length ? { ambiguous: e.ambiguous } : {}),
          };
        }
        return { pair: parts, unit: 'fontUnit', note, perMaster };
      }
      if (parts.length === 1) {
        const g = parts[0];
        const perMaster = {};
        for (const m of ms) {
          const { first, second } = kerningMembership(m.groups);
          const rows = Object.entries(m.kerning ?? {});
          perMaster[m.name] = {
            rightGroup: (first.get(g) ?? []).map(groupName), leftGroup: (second.get(g) ?? []).map(groupName),
            exceptions: rows.filter(([l, row]) => l === g || (row && g in row)).reduce((n, [l, row]) => n + (l === g ? Object.keys(row).length : 1), 0),
          };
        }
        return { glyph: g, note, perMaster };
      }
      if (parts.length) throw new Error('Give one glyph, two glyphs (a pair), or nothing.');
      const perMaster = {};
      const sigs = new Map();
      for (const m of ms) {
        const groups = Object.fromEntries(Object.entries(m.groups ?? {}).filter(([k]) => k.startsWith('public.kern')).map(([k, l]) => [k, l]));
        sigs.set(m.name, JSON.stringify(Object.keys(groups).sort().map((k) => [k, [...groups[k]].sort()])));
        perMaster[m.name] = { groups, pairs: Object.values(m.kerning ?? {}).reduce((n, row) => n + Object.keys(row ?? {}).length, 0), problems: groupProblems(m.groups) };
      }
      return { note, groupsDiffer: new Set(sigs.values()).size > 1, perMaster };
    },
    /**
     * Saved proof samples and comparison with a built font, through the files
     * service: { action: list | save | recall | next | prev | cancel | compare | trace, ... }.
     * trace needs no store: the Proof's calt simulation of text (else the Proof's own text) in the
     * master in view, row by row, as `scene trace` prints it (#69).
     * View state only; nothing here is an undo step.
     * @param {{ action?: string, name?: string, text?: string, size?: number, group?: string, at?: string, build?: string }} [input]
     */
    async sample({ action = 'list', name, text, size, group, at, build } = {}) {
      if (action === 'trace') {
        const t = text ?? s.proofText ?? defaultProofText(s.font, glyphsInView());
        return proofTrace(s.font, t, { master: masterOfTarget(s.master), enabled: s.proofFeatures.calt !== false });
      }
      const f = shared.api.files;
      if (!f) throw new Error('sample: no project store is attached to this session.');
      switch (action) {
        case 'list': return f.sample({ action: 'list' });
        case 'save': return f.sample({ action: 'save', name, text, size, group, occurrence: at, ...(build ? { from: { kind: 'build', digest: build } } : {}) });
        case 'recall': return f.sample({ action: 'recall', name, occurrence: at });
        case 'next': return f.sample({ action: 'step', by: 1 });
        case 'prev': return f.sample({ action: 'step', by: -1 });
        case 'cancel': return f.sample({ action: 'cancel' });
        // Deleting a designer's saved sample is the person's own step (CLI: sample delete NAME).
        case 'compare': return f.compare({ sample: name ?? null, text: name ? null : text ?? null, digest: build ?? null, occurrence: at ?? null });
        default: throw new Error(`sample: action is list, save, recall, next, prev, cancel, compare or trace, not ${action}${action === 'delete' ? '; deleting a saved sample is the designer\'s own step (sample delete NAME)' : ''}`);
      }
    },
  };
}
