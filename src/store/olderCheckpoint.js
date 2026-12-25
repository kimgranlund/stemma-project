// What a restore does with intermediate and smart layers when the checkpoint was made before they were kept (version 3, #1032).
// The checkpoint cannot say what they were, so the ones of now stay where they still fit, and every one that stays, is left out
// or may be missing is said (docs/design/stemma-project-folder.md, 24 December 2026).

import { checkCompatibility } from '../core/checks.js';
import { designAxesOf } from '../core/designspace.js';
import { firstNames, sameLoc } from '../core/intermediateList.js';
import { layerLocation, smartBase } from '../core/smart.js';

/**
 * @param {any} font the font now @param {any[]} masters the masters after the restore
 * @param {any[]} list the intermediate layers after the restore @param {string} name the checkpoint's @param {string} safety the name of the checkpoint made first
 */
export function olderLayers(font, masters, list, name, safety) {
  const axes = designAxesOf(font), was = new Map((font.designspace?.intermediates ?? []).map((/** @type {any} */ im) => [im.id, im])), then = new Map(list.map((im) => [im.id, im]));
  const masterName = (/** @type {string} */ mid) => (masters.find((m) => m.id === mid) ?? font.masters.find((/** @type {any} */ m) => m.id === mid))?.name ?? mid;
  /** @type {{ kept: string[], left: string[], bare: string[], bareSmart: string[], unfit: string[] }} */
  const said = { kept: [], left: [], bare: [], bareSmart: [], unfit: [] };

  /** The layers of a glyph now that go with its restored drawing, and those that do not. @param {any} now @param {any} restored */
  function fitting(now, restored) {
    /** @type {string[]} */
    const left = [];
    const intermediates = Object.fromEntries(Object.entries(now.intermediates ?? {}).filter(([iid, l]) => {
      const from = was.get(iid), to = then.get(iid), ok = to && to.master === (l.masterId ?? from?.master) && sameLoc(axes, from?.location, to.location);
      if (!ok) left.push(`${restored.name}'s ${masterName(l.masterId ?? from?.master)} ${from?.name ?? iid}`);
      return ok;
    }));
    const inside = new Map((restored.axes ?? []).map((/** @type {any} */ a) => [a.name, a]));
    const smartLayers = Object.fromEntries(Object.entries(now.smartLayers ?? {}).flatMap(([mid, ls]) => {
      const master = restored.layers[mid], own = master && layerLocation(restored, master);
      const ok = ls.filter((/** @type {any} */ l) => {
        const place = Object.entries(l.location ?? {});
        const fits = master && place.every(([k, v]) => inside.has(k) && v >= inside.get(k).min && v <= inside.get(k).max) && place.some(([k, v]) => v !== own[k]);
        if (!fits) left.push(`${restored.name}'s ${masterName(mid)} ${l.smartId}`);
        return fits;
      });
      return ok.length ? [[mid, ok]] : [];
    }));
    return { intermediates, smartLayers, left };
  }

  const blends = (/** @type {any} */ g) => !checkCompatibility({ ...g.layers, ...Object.fromEntries(Object.entries(g.intermediates ?? {}).map(([iid, l]) => [`${l.masterId}~${iid}`, l])) }).some((w) => w.code === 'incompatible')
    && Object.keys(g.smartLayers ?? {}).every((mid) => !smartBase({ ...font, glyphs: { ...font.glyphs, [g.name]: g } }, g.name, mid)?.smartProblem);
  const any = (/** @type {any} */ g) => Object.keys(g.intermediates ?? {}).length > 0 || Object.keys(g.smartLayers ?? {}).length > 0;

  /** A glyph with axes and no smart layer: it can have had some then. @param {any} g */
  const smartless = (g) => { if (g.axes?.length && !Object.keys(g.smartLayers ?? {}).length) said.bareSmart.push(g.name); };

  return {
    /** Whether a glyph the checkpoint has as it is now keeps all its layers. @param {any} now */
    keepsAll(now) {
      const ok = !fitting(now, now).left.length;
      if (ok && any(now)) said.kept.push(now.name);
      if (ok) smartless(now);
      return ok;
    },
    /** A glyph the checkpoint puts back, with the layers of now that fit it. @param {any} restored @param {any} now undefined for a glyph deleted since @returns {any} */
    dress(restored, now) {
      const { intermediates, smartLayers, left } = fitting(now ?? {}, restored);
      said.left.push(...left);
      const g = { ...restored, ...(Object.keys(intermediates).length ? { intermediates } : {}), ...(Object.keys(smartLayers).length ? { smartLayers } : {}) };
      if (any(g)) said.kept.push(g.name);
      if (list.length && !now) said.bare.push(g.name);
      smartless(g);
      if (any(g) && blends(now) && !blends(g)) said.unfit.push(g.name);
      return g;
    },
    /** What to say, one sentence each; none for a font and a checkpoint without such layers. */
    sentences() {
      const back = masters.filter((m) => !font.masters.some((/** @type {any} */ x) => x.id === m.id)).map((m) => m.name);
      const parts = Object.values(font.glyphs).some((/** @type {any} */ g) => g.smartLayers && Object.keys(g.smartLayers).length);
      const out = [
        ...(said.kept.length ? [`the intermediate and smart layers of ${firstNames(said.kept)} stay as they are now${said.left.length ? ', but for any left out' : ''}`] : []),
        ...(said.left.length ? [`${firstNames(said.left)} ${said.left.length > 1 ? 'have' : 'has'} no place in what is restored and ${said.left.length > 1 ? 'are' : 'is'} left out; "${safety}" holds ${said.left.length > 1 ? 'them' : 'it'}`] : []),
        ...(said.bare.length ? [`${firstNames(said.bare)} came back without any intermediate layer they may have had`] : []),
        ...(list.length ? [`it can not tell which glyphs drew at ${firstNames(list.map((im) => `${masterName(im.master)} ${im.name ?? im.id}`))}, so a drawing deleted there since does not come back`] : []),
        ...(said.bareSmart.length ? [`${firstNames(said.bareSmart)} ${said.bareSmart.length > 1 ? 'have axes and no smart layers' : 'has axes and no smart layer'}, and any deleted since does not come back`] : []),
        ...(back.length && parts ? [`${firstNames(back)} came back without smart layers`] : []),
        ...(said.unfit.length ? [`${firstNames(said.unfit)} no longer blend${said.unfit.length > 1 ? '' : 's'}: redraw or delete the layers that do not match their masters`] : []),
      ];
      return out.map((x) => `${name} was made before checkpoints held intermediate and smart layers: ${x}.`);
    },
  };
}
