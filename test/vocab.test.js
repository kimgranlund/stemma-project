import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { vocab, buildVocabulary, files, idProblems } from '../src/vocab/index.js';
import { defaultProblem } from '../scripts/vocab-params.mjs';
import { createSession } from '../src/agent/session.js';
import { createSampleFont } from '../src/data/sampleFont.js';

test('the vocabulary validates', () => {
  const out = execFileSync(process.execPath, ['scripts/validate-vocab.mjs'], { encoding: 'utf8' });
  assert.match(out, /Vocabulary OK/);
  assert.equal(vocab.collisions.length, 0);
});

test('a treatment param\'s default fits its unit, and only a length may leave it out (#520)', () => {
  for (const ok of [{ unit: 'fontUnit' }, { unit: 'fontUnit', default: 0 }, { unit: 'fontUnit', default: '0.6stem' }, { unit: 'fontUnit', default: '0.6thinstem' }, { unit: 'fontUnit', default: '2%em' },
    { unit: 'count', default: 8 }, { unit: 'boolean', default: false }, { enum: ['stop', 'through'], default: 'stop' }]) assert.equal(defaultProblem(ok), null, JSON.stringify(ok));
  for (const [bad, why] of /** @type {[any, RegExp][]} */ ([
    [{ unit: 'fontUnit', default: 'wide' }, /neither a number nor a stem- or em-relative length/],
    [{ unit: 'fontUnit', default: '0.6stems' }, /neither a number/],
    [{ unit: 'count' }, /needs a default; only a length/],
    [{ unit: 'degree', default: '0.2stem' }, /not a number/],
    [{ unit: 'boolean', default: 1 }, /neither true nor false/],
    [{ enum: ['stop', 'through'] }, /not one of stop, through/],
  ])) assert.match(String(defaultProblem(bad)), why, JSON.stringify(bad));
});

test('the lexicon resolves alternative labels to one concept', () => {
  for (const w of ['ink-bleed well', 'Ink trap', 'light traps', 'ink-bleed wells']) assert.equal(vocab.resolve(w), 'inkTrap', w);
  assert.equal(vocab.resolve('BCPs'), 'handle');
  assert.equal(vocab.resolve('off-curve'), 'handle');
  assert.equal(vocab.resolve('inside corners'), 'concaveCorner');
  assert.equal(vocab.resolve('G2'), 'superSmoothNode');
  assert.equal(vocab.resolve('source'), 'master');
});

test('unknown words are queued for review instead of guessed', () => {
  assert.equal(vocab.resolve('splorch'), null);
  assert.ok(vocab.unknown.includes('splorch'));
});

test('the taxonomy answers branch questions', () => {
  assert.ok(vocab.isA('inkTrap', 'cornerTreatment'));
  assert.ok(vocab.isA('superSmoothNode', 'smoothNode'));
  assert.ok(vocab.branch('corner').includes('concaveCorner'));
  assert.ok(!vocab.isA('counter', 'counterContour'));
});

test('controlled vocabularies give the enums tool schemas use', () => {
  assert.deepEqual(vocab.enumOf('nodeType'), ['corner', 'smooth', 'tangent', 'g2']);
  assert.deepEqual(vocab.enumOf('segmentType'), ['line', 'cubic', 'quadratic']);
});

test('the corner angle convention is recorded with the turnAngle concept', () => {
  const c = vocab.get('turnAngle');
  assert.equal(c.unit, 'degree');
  assert.match(c.definition, /from 0 to 180/);
  assert.match(vocab.get('signedTurn').definition, /-180 to 180/);
  assert.match(vocab.get('sharp').scopeNote, /parameters from the request/);
  assert.deepEqual(vocab.get('sharp').default, { property: 'turnAngle', op: '>=', value: 85, unit: 'degree', setting: 'sharpCornerTurn' });
});

test('misleading labels are gone: these words no longer resolve to the wrong concept', () => {
  assert.equal(vocab.resolve('export', { log: false }), 'export'); // the operation, not instance
  assert.equal(vocab.resolve('tight', { log: false }), null); // not sharp
  assert.equal(vocab.resolve('angle', { log: false }), null); // not corner
  assert.equal(vocab.resolve('height', { log: false }), null); // not y
  assert.equal(vocab.resolve('notch', { log: false }), null); // a shape of ink trap, not the treatment
  assert.equal(vocab.resolve('curve'), 'cubicSegment'); // not any segment
  assert.equal(vocab.resolve('harmonize handles', { log: false }), null); // not balanceHandles
  assert.equal(vocab.resolve('smooth'), 'smoothNode');
  assert.equal(vocab.resolve('tangent'), 'tangentNode');
});

test('a word has one sense per scheme and context picks it; ids always resolve to themselves', () => {
  assert.equal(vocab.resolve('serif'), 'serif'); // the treatment id wins without context
  assert.equal(vocab.resolve('serif', { expect: 'anatomy' }), 'serifPart');
  assert.equal(vocab.resolve('serif', { expect: 'treatment' }), 'serif');
  assert.deepEqual(vocab.senses('serif').map((x) => x.id), ['serif', 'serifPart']);
  for (const c of vocab.concepts.values()) assert.equal(vocab.resolve(c.id), c.id, c.id);
  // Without a sense in the expected scheme, nothing is guessed.
  assert.equal(vocab.resolve('serif', { expect: 'unit' }), null);
});

test('a detached dot and three stroke endings keep separate identities', () => {
  for (const [term, uid] of Object.entries({
    'detached dot': 'specimen:detached-dot',
    'rounded cap': 'specimen:rounded-cap',
    'ball terminal': 'specimen:ball-terminal',
    'teardrop terminal': 'specimen:teardrop-terminal',
  })) assert.equal(vocab.uid(vocab.resolve(term)), uid, term);
  assert.ok(vocab.isA('detachedDot', 'detachedPart'));
  assert.ok(vocab.isA('iDot', 'detachedPart'));
  assert.ok(!vocab.isA('detachedDot', 'terminalShape'));
  assert.ok(!vocab.isA('detachedDot', 'roundPart'));
  assert.ok(vocab.isA('roundedCap', 'terminalShape'));
});

test('a curl qualifies the same ending independently of its shape', () => {
  const v = buildVocabulary(files);
  assert.deepEqual(v.scan('inward curl on a ball terminal').terms.map((t) => t.id), ['inwardCurl', 'ballTerminal']);
  for (const id of ['inwardCurl', 'outwardCurl']) {
    assert.ok(v.isA(id, 'terminalCurl'));
    assert.ok(!v.isA(id, 'terminalShape'));
  }
  assert.equal(v.resolve('terminal curl'), 'terminalCurl');
  assert.equal(v.resolve('outward curl'), 'outwardCurl');
  for (const term of ['curl', 'splorch curl']) assert.equal(v.resolve(term), null);
  assert.deepEqual(v.unknown, ['curl', 'splorch curl']);
  assert.ok(v.isA('swashTerminal', 'swash'));
  assert.ok(v.isA('swashTerminal', 'terminalShape'));
  assert.ok(!v.isA('swash', 'terminalShape'));
});

test('inline names an appearance in a specimen and keeps its treatment id by default', () => {
  assert.equal(vocab.resolve('inline'), 'inline');
  assert.equal(vocab.resolve('inline stroke'), 'inline');
  assert.equal(vocab.uid(vocab.resolve('inline', { expect: 'treatment' })), 'treatment:inline');
  assert.equal(vocab.uid(vocab.resolve('inline', { expect: 'specimen' })), 'specimen:observed-inline');
  assert.equal(vocab.resolve('observed inline'), 'observedInline');
  assert.equal(vocab.resolve('line-fill', { expect: 'specimen' }), 'lineFill');
  assert.ok(!vocab.isA('observedInline', 'lineFill'));
});

test('two equally good senses are never guessed', () => {
  const v = buildVocabulary([
    { id: 'a', prefLabel: 'a', concepts: [{ id: 'x1', prefLabel: 'thing', definition: 'd' }] },
    { id: 'b', prefLabel: 'b', concepts: [{ id: 'x2', prefLabel: 'thing', definition: 'd' }] },
  ]);
  assert.equal(v.collisions.length, 0); // allowed: different schemes
  assert.equal(v.resolve('thing'), null);
  assert.deepEqual(v.ambiguous[0], { term: 'thing', candidates: ['x1', 'x2'] });
  assert.equal(v.resolve('thing', { expect: 'b' }), 'x2');
  // Within one scheme, the same label on two concepts is a collision.
  const w = buildVocabulary([{ id: 'a', prefLabel: 'a', concepts: [{ id: 'x1', prefLabel: 'thing', definition: 'd' }, { id: 'x2', prefLabel: 'other', altLabel: ['thing'], definition: 'd' }] }]);
  assert.equal(w.collisions.length, 1);
});

test('scan finds the terms in a sentence, longest phrase first', () => {
  const r = vocab.scan('Add ink-bleed wells to all sharp inside corners');
  assert.deepEqual(r.terms.map((t) => t.id), ['inkTrap', 'all', 'sharp', 'concaveCorner']);
  assert.deepEqual(r.leftover, ['add']);
  const t = vocab.scan('tighten the spacing of round lowercase');
  assert.deepEqual(t.terms.map((x) => x.id), ['tighter', 'spacing', 'lowerCase']);
  assert.deepEqual(t.leftover, ['round']);
  assert.equal(vocab.scan('a bit rounder').terms[0].id, 'aBit');
});

test('spacing and metrics terms resolve', () => {
  const want = { LSB: 'leftSideBearing', RSB: 'rightSideBearing', sidebearings: 'sidebearing', 'advance width': 'advanceWidth', width: 'advanceWidth', kern: 'kerning', UPM: 'unitsPerEm', 'x-height': 'xHeight', 'cap height': 'capHeight', 'italic angle': 'italicAngle', 'stem width': 'stemWidth', looser: 'looser' };
  for (const [w, id] of Object.entries(want)) assert.equal(vocab.resolve(w), id, w);
  assert.ok(vocab.isA('leftSideBearing', 'spacing'));
});

test('describe returns the fields an agent plans with', () => {
  const d = vocab.describe('inkTrap');
  assert.deepEqual(d.appliesTo, ['concaveCorner']);
  assert.equal(d.params.depth.default, '0.6thinstem');
  assert.equal(vocab.describe('sharp').test, 'turnAngle>=85');
  assert.ok(vocab.glossary().includes('applies to concaveCorner'));
});

test('the glossary stays short', () => {
  const g = vocab.glossary();
  assert.ok(g.includes('inkTrap: ink trap'));
  assert.ok(g.length < 60000, `glossary is ${g.length} characters`); // 56000 until squarer, 25 December 2026; 54500 until the letter parts and their notes, 25 December 2026; 54000 until setDrawnOutline, 25 December 2026; 53000 until deleteHatchMark, 19 December 2026 (#520); 52000 until the Glyphs parity slices (head components, rounded endings, glyph properties, extrude, kerning tidy), 16 December 2026 (Kim); 40000 until offsetPaths and the design-quality and classification schemes (reference images), 46000 until the specimen scheme (specimen ingestion), 50000 until setLineMetrics and setFeaturesFromNames (chat commands), all 14 December 2026
});

test('a length the treatment derives has no default, and the glossary lists it bare', () => {
  assert.equal('default' in vocab.get('inline').params.endWall, false);
  assert.ok(vocab.glossary().includes('offset=0, endWall]'));
  assert.ok(!vocab.glossary().includes('=undefined'));
});

test('a concept is stored as scheme:kebab-id and named in code by its camelCase code', () => {
  const c = vocab.get('treatment:ink-trap');
  assert.equal(c, vocab.get('inkTrap'));
  assert.equal(c.id, 'inkTrap');
  assert.equal(c.uid, 'treatment:ink-trap');
  assert.equal(vocab.uid('advanceWidth'), 'property:advance-width');
  assert.equal(vocab.code('property:advance-width'), 'advanceWidth');
  assert.equal(vocab.code('nonsense'), null);
  assert.equal(vocab.resolve('geometric-detail:concave-corner'), 'concaveCorner');
  assert.equal(vocab.describe('treatment:ink-trap').uid, 'treatment:ink-trap');
  // Graph links in the files use stored ids; code reads them as code names.
  assert.ok(vocab.get('crotch').broader.every((b) => vocab.get(b)?.id === b));
  assert.ok(vocab.isA('anatomy:crotch', vocab.get('crotch').broader[0]));
  assert.deepEqual(vocab.enumOf('node-type'), vocab.enumOf('nodeType'));
});

test('a stored id that does not match its scheme and code is a problem', () => {
  assert.deepEqual(idProblems(files), []);
  const bad = structuredClone(files);
  const t = bad.find((s) => s.id === 'treatment');
  t.concepts[0].id = 'treatment:wrong';
  t.concepts[1].code = 'Bad-Name';
  const out = idProblems(bad);
  assert.equal(out.length, 2);
  assert.match(out[0], /id treatment:wrong should be treatment:/);
  assert.match(out[1], /code must be a camelCase name/);
});

test('graph links must be stored ids and code-read fields code names', () => {
  const bad = structuredClone(files);
  const t = bad.find((s) => s.id === 'treatment').concepts.find((c) => c.code === 'inkTrap');
  t.broader = ['cornerTreatment'];
  t.appliesTo = ['geometric-detail:concave-corner'];
  const out = idProblems(bad);
  assert.ok(out.some((p) => /link cornerTreatment is a code name; write treatment:corner-treatment/.test(p)), out.join('\n'));
  assert.ok(out.some((p) => /appliesTo geometric-detail:concave-corner is a stored id/.test(p)), out.join('\n'));
  const twin = structuredClone(files);
  twin[0].concepts.push({ ...twin[0].concepts[0] });
  assert.ok(idProblems(twin).some((p) => /is also/.test(p)));
});

test('a scheme may be named in kebab case wherever code names one', () => {
  assert.equal(vocab.resolve('corner node', { expect: 'node-type' }), vocab.resolve('corner node', { expect: 'nodeType' }));
  assert.ok(vocab.resolve('corner node', { expect: 'node-type' }));
});

test('a style asked about by its plain name is found, and a word with several meanings is not guessed', async () => {
  const styles = {
    genreSerif: ['serif font'], genreSansSerif: ['sans font', 'sans serif font', 'Sans-Serif typeface'], genreSlabSerif: ['slab serif font'],
    genreMonospaced: ['monospaced font'], genreScript: ['script', 'script font', 'script fonts', 'script face', 'script typefaces'],
    genreHandwriting: ['handwriting', 'handwriting font'], genreDisplay: ['display font', 'headline fonts', 'display type', 'display', 'headline', 'decorative'], historicalGeometric: ['geometric'], historicalBlackletter: ['blackletter font', 'blackletter typeface'],
  };
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  for (const [id, words] of Object.entries(styles)) for (const word of words) {
    assert.equal(vocab.style(word), id, word);
    assert.equal(/** @type {any} */ (await s.tools.describe(word)).id, vocab.describe(id).id, word);
  }
  assert.deepEqual(s.words.toJSON().words, [], 'none is queued as an unknown word');
  // Only the classification scheme names typefaces.
  const two = buildVocabulary([{ id: 'classification', prefLabel: 'c', definition: 'c', concepts: [{ id: 'a', prefLabel: 'plain typeface', definition: 'a' }] },
    { id: 'classificationTwo', prefLabel: 'd', definition: 'd', concepts: [{ id: 'b', prefLabel: 'plain typeface', definition: 'b' }] }]);
  assert.equal(two.style('plain'), 'a', 'another scheme is no typeface class');
  // Gothic is a sans to some and a blackletter to others; the others name a hand or a tool. The agent asks.
  for (const word of ['gothic', 'cursive', 'brush', 'modern', 'spur', 'font', '']) assert.equal(vocab.style(word), null, word);
  await assert.rejects(async () => s.tools.describe('gothic font'), /Nothing called "gothic font"/);
  // A word with a sense of its own keeps it, and a sentence is read as before.
  assert.notEqual(/** @type {any} */ (await s.tools.describe('slab serif')).id, vocab.describe('genreSlabSerif').id);
  assert.equal(vocab.resolve('display', { log: false }), null);
  assert.deepEqual(vocab.scan('display the script').terms, []);
});

test('oldstyle is a kind of figure and a class of typeface, and the figures have names of their own', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  for (const word of ['oldstyle', 'old-style', 'Old Style']) {
    const page = /** @type {any} */ (await s.tools.describe(word));
    assert.deepEqual(page.senses.map((/** @type {any} */ x) => x.id).sort(), ['historicalHumanist', 'oldstyleFigures'], word);
  }
  for (const word of ['oldstyle figures', 'old-style figures', 'text figure', 'oldstyle numerals', 'old-style numerals', 'oldstyle numbers']) assert.equal(vocab.resolve(word), 'oldstyleFigures', word);
  assert.equal(vocab.resolve('oldstyle', { expect: 'classification' }), 'historicalHumanist', 'judging a typeface reads it as before');
  assert.deepEqual(s.words.toJSON().words, []);
});

test('the parts of g, e and Q have names, and close words say how to tell them apart', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  for (const word of ['tail', 'ear', 'link', 'loop', 'eye', 'finial']) {
    assert.equal(/** @type {any} */ (await s.tools.describe(word)).uid, `anatomy:${word}`);
    assert.equal((await s.tools.find(`n / Light >> ${word}`)).count, 0, 'a part nobody has tagged is found nowhere, and is no unknown word');
  }
  assert.ok(vocab.isA('finial', 'terminal') && vocab.isA('eye', 'counter'));
  for (const [word, says] of Object.entries({ weight: /wght axis/, inline: /twice as wide as the channel/, 'ball terminal': /swells at once/, 'teardrop terminal': /widens slowly/, component: /same everywhere/ })) {
    assert.match(/** @type {any} */ (await s.tools.describe(word)).scopeNote, says, word);
  }
  assert.match(/** @type {any} */ (await s.tools.describe('stem width')).definition, /square to its stroke/);
  assert.deepEqual(s.words.toJSON().words, []);
});

test('style words, italics, small caps and caption sizes say what Kim approved, word for word, and select nothing', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  /** Each concept: its spellings, and the texts approved on 26 December 2026. @type {Record<string, [string[], string[]]>} */
  const approved = {
    warm: [["warm", "warmer"], ["Softer corners and stroke endings, a slight swell towards the ends of stems, and low to medium contrast. Keep the skeleton as it is."]],
    crisp: [["crisp", "crisper"], ["Clear counters and open apertures come first, so that letters separate cleanly; then sharpen the endings."]],
    elegant: [["elegant", "more elegant"], ["Thinner thin strokes against the same stems, longer ascenders and descenders, and a smaller x-height."]],
    friendly: [["friendly", "friendlier"], ["Simple, open forms, such as a single-storey a and g, with even stroke weight and generous spacing."]],
    newspaper: [["newspaper", "newspaper face", "newspapery"], ["Ink traps, lower contrast and wider apertures, plus a larger x-height, sturdy serifs and slightly narrower letters."]],
    italic: [["italic", "italics"], ["Measure strokes square to their direction before and after. Any stroke that differs from the upright by more than a few units is corrected, starting with o, n and v.", "a becomes single-storey, e gets a rounder form, f gains a descender, and v, w, k and z may take cursive forms. Endings turn into entry and exit strokes."]],
    smallCapsCase: [["small caps", "smallcaps"], ["The same height as the x-height, overshoot included, for an even line of text.", "Stems match the lowercase stems, not scaled-down capitals. Letters are proportionally wider than the capitals, with looser spacing."]],
    captionSize: [["caption size", "caption", "small size", "small sizes", "small text"], ["Spacing first, then thin strokes, then x-height and apertures. Stop when the text reads evenly at the real size.", "The skeleton of each letter, the type of ending or serif, and the relation between wide and narrow letters."]],
  };
  for (const [id, [words, texts]] of Object.entries(approved)) {
    for (const word of words) assert.equal(/** @type {any} */ (await s.tools.describe(word)).id, id, word);
    const page = /** @type {any} */ (await s.tools.describe(words[0]));
    const said = [page.definition.replace(' (Kim, 26 December 2026)', ''), page.scopeNote];
    for (const [i, text] of texts.entries()) assert.ok(said[i].includes(text), `${id}: ${text}`);
    if (id === 'italic') assert.match(page.scopeNote, /^Letters that change form in a serif face: .* For a sans none are settled/);
    assert.equal(page.default, undefined, `${id}: a direction, with no amount to apply`);
    if (texts.length === 1) assert.match(page.scopeNote, /propose changes from this list.*the person picks/, id);
  }
  await assert.rejects(async () => s.tools.find('n / all >> warm'), /not something a selector can enumerate/);
  assert.deepEqual(s.words.toJSON().words, []);
});
