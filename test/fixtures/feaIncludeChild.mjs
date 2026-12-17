// Run by test/manyGlyphs.test.js in a child `node --stack-size=...`: parses a feature file that includes
// another with `pairs` kerning pairs, then prints one JSON line. A spread of the included file's tokens
// into a call fails here with "Maximum call stack size exceeded" (issue #481).
import { parseFea } from '../../src/formats/fea.js';

const pairs = Number(process.argv[2]);
try {
  const body = 'feature kern {\n' + Array.from({ length: pairs }, (_, i) => `pos a b ${i % 50 + 1};`).join('\n') + '\n} kern;\n';
  const include = () => ({ text: body, file: 'kern.fea' });
  const r = parseFea('include(kern.fea);', { glyphs: new Set(['a', 'b']), include });
  console.log(JSON.stringify({ ok: true, features: JSON.stringify(r).length > 0 }));
} catch (err) {
  console.log(JSON.stringify({ ok: false, error: String(err?.stack ?? err).split('\n').slice(0, 4).join(' | ') }));
}
