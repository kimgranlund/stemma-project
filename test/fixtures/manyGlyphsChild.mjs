// Run by test/manyGlyphs.test.js in a child `node --stack-size=...`: imports a font of `count` glyphs,
// saves it to memory and loads it again, then prints one JSON line. A spread of a per-glyph array into a
// call fails here with "Maximum call stack size exceeded", as it does in a Chromium worker (issue #481).
import { craftedFont } from './craftedFont.js';
import { createMemoryFS } from '../../src/store/fs.js';
import { createProjectStore } from '../../src/store/store.js';
import { compileFonts } from '../../src/export/compile.js';
import { saveProject, loadProject } from '../../src/store/project.js';

const count = Number(process.argv[2]);
try {
  const bytes = await craftedFont({ count, contours: 1, segments: 1 });
  const store = createProjectStore(createMemoryFS(), { locks: null, remember: true });
  const opened = await store.importFont({ bytes });
  if (process.argv[3] === 'export') {
    // The export path: a .ttf of the font (post 2.0 names fit up to 65,278, so 65,000 glyphs compile).
    const r = await compileFonts(opened.font, { format: 'ttf' });
    console.log(JSON.stringify({ ok: r.fonts.length > 0, error: r.failed.map((f) => f.reason).join('; '), glyphs: Object.keys(opened.font.glyphs).length }));
    process.exit(0);
  }
  const fs = createMemoryFS();
  await saveProject(fs, opened.font);
  const again = await loadProject(fs);
  console.log(JSON.stringify({ ok: true, glyphs: Object.keys(opened.font.glyphs).length, reloaded: Object.keys(again.font.glyphs).length }));
} catch (err) {
  console.log(JSON.stringify({ ok: false, error: String(err?.stack ?? err).split('\n').slice(0, 4).join(' | ') }));
}
