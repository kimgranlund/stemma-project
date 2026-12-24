// #819. Invented source metadata only. Independent of the readings, phrases, splits and answers.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { buildVocabulary } from '../../../src/vocab/index.js';

export const digest = text => 'sha256:' + createHash('sha256').update(text).digest('hex');

// The vocabulary files as edition 1 was sealed, in canonical JSON (#906). Never edit or rebuild
// vocabulary.json: its bytes must hash to the vocabulary digest in pins.json. Today's words are in src/vocab/.
const text = readFileSync(new URL('vocabulary.json', import.meta.url), 'utf8');
export const vocabularyVersion = digest(text);
export const vocab = buildVocabulary(JSON.parse(text));

// The imaginary foundry supplies 64 slots. Only the named families share source bytes.
// D, P, R and T are y-down counterparts of C, O, Q and S. All ids are opaque.
const slots = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ', ...Array.from({ length: 38 }, (_, i) => 'p' + (i + 1).toString().padStart(2, '0'))];
const families = ['EFG', 'CHI', 'p11 p12', 'p26 p27 p28', 'p29 p30 p31', 'p32 p33 p34', 'p35 p36 p37'];
const variants = {
  H: { axes: { wght: 500 } }, I: { features: { ss01: 1 } },
  p31: { spacing: 'proportional' }, p33: { form: 'oldstyle' }, p34: { alternate: 'two' },
  p36: { styleId: 'heavy' }, p37: { features: null },
};

export function fixtureContext() {
  const pins = new Map(), sources = new Map();
  const grants = { store: true, process: true, display: true, redistribute: true };
  for (const [index, id] of slots.entries()) {
    const family = families.map(group => group.includes(' ') ? group.split(' ') : [...group]).find(ids => ids.includes(id));
    const familyId = 'synthetic-' + (family?.[0] ?? id);
    const sourceId = 'source-' + familyId, release = '1';
    const instance = { familyId, styleId: 'regular', script: 'Latn', form: 'lining', spacing: 'tabular',
      alternate: 'default', axes: {}, features: {}, ...variants[id] };
    const asset = digest('synthetic asset ' + sourceId);
    const box = [0, 0, 80, 100];
    const image = ['D', 'P', 'R', 'T'].includes(id);
    const locator = image
      ? { kind: 'image', recordId: 'page-' + id, recordDigest: digest('synthetic record ' + id), imageHash: asset,
        page: 0, panelId: 'panel', glyphId: id, box }
      : { kind: 'font', fileDigest: asset, faceIndex: 0, glyphId: index + 1, box,
        render: { engine: 'synthetic', version: '1', ppem: null, hinting: false } };
    pins.set(id, { sourceId, release, instance, locator, ...(image ? {} : { glyphCount: 65 }) });
    sources.set(sourceId, { release, assets: new Map([[asset, grants]]) });
  }
  return { pins, sources, vocab, vocabularyVersion, methods: new Map([['inspection', new Set(['1'])]]) };
}
