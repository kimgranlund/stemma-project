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
  const bytes = await craftedFont({ count, contours: 1, segments: 1, wrapNames: true }); // names wrap at this size; the test counts glyphs
  const store = createProjectStore(createMemoryFS(), { locks: null, remember: true });
  const opened = await store.importFont({ bytes });
  const fs = createMemoryFS();
  await saveProject(fs, opened.font);
  const again = await loadProject(fs);
  console.log(JSON.stringify({ ok: true, glyphs: Object.keys(opened.font.glyphs).length, reloaded: Object.keys(again.font.glyphs).length }));
} catch (err) {
  console.log(JSON.stringify({ ok: false, error: String(err?.stack ?? err).split('\n').slice(0, 4).join(' | ') }));
}
