// Run by test/manyGlyphs.test.js in a child `node --stack-size=...`: imports a font of `count` glyphs,
// saves it to memory and loads it again, then prints one JSON line. A spread of a per-glyph array into a
// call fails here with "Maximum call stack size exceeded", as it does in a Chromium worker (issue #481).
// With `cid`, the font is Stemma's own CID-keyed .otf export of a model font (test/fixtures/modelFont.js; issue
// #495), its last glyph left unencoded, and the line also carries names, outlines and the import's problems.
import { craftedFont } from './craftedFont.js';
import { modelFont } from './modelFont.js';
import { compileFonts } from '../../src/export/compile.js';
import { createMemoryFS } from '../../src/store/fs.js';
import { createProjectStore } from '../../src/store/store.js';
import { saveProject, loadProject } from '../../src/store/project.js';

const count = Number(process.argv[2]);
try {
  let bytes, source = null;
  if (process.argv[3] === 'cid') {
    source = modelFont(count - 1);
    const last = Object.keys(source.glyphs).at(-1);
    source.glyphs[last].unicodes = [];
    const r = await compileFonts(source, { format: 'otf', masters: true });
    if (!r.fonts.length) throw new Error(r.failed.map((f) => f.reason).join('; '));
    bytes = r.fonts[0].bytes;
  } else bytes = await craftedFont({ count, contours: 1, segments: 1, wrapNames: true }); // names wrap at this size; the test counts glyphs
  const store = createProjectStore(createMemoryFS(), { locks: null, remember: true });
  const opened = await store.importFont({ bytes });
  const fs = createMemoryFS();
  await saveProject(fs, opened.font);
  const again = await loadProject(fs);
  const out = { ok: true, glyphs: Object.keys(opened.font.glyphs).length, reloaded: Object.keys(again.font.glyphs).length };
  if (source) {
    const order = opened.font.glyphOrder ?? Object.keys(opened.font.glyphs);
    const g = (name) => opened.font.glyphs[name];
    const pts = (name) => Object.values(g(name).layers)[0].paths.map((p) => p.points.map((q) => [q.x, q.y]));
    Object.assign(out, {
      names: [order[1], order[2], order.at(-2), order.at(-1)],
      unicodes: [g(order[1]).unicodes, g(order.at(-1)).unicodes],
      outlines: [pts(order[1]), pts(order.at(-1))],
      widths: [Object.values(g(order[1]).layers)[0].width, Object.values(g(order.at(-1)).layers)[0].width],
      problems: (opened.report?.problems ?? []).map((p) => p.problem ?? p),
      cid: opened.report?.fontFile?.cid ?? null,
    });
  }
  console.log(JSON.stringify(out));
} catch (err) {
  console.log(JSON.stringify({ ok: false, error: String(err?.stack ?? err).split('\n').slice(0, 4).join(' | ') }));
}
