// Offline single-digit capture (#792). A source curator supplies an independently
// checked glyph id for this file, digit and instance. Print metadata only.
//   node scripts/capture-font-digit.mjs request.json source.ttf
// See docs/design/ornamental-numerals.md and test/fontDigit.test.js.
// Shaping and outlines: harfbuzzjs 1.6.4 (HarfBuzz 15.0.0), dist/index.d.mts and
// dist/index.mjs checked 2026-12-22. The development dependency stays out of src/.
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import * as hb from 'harfbuzzjs';
import { digestOf, canonicalJSON } from '../src/core/digest.js';
import { OBSERVATION_SCHEMA, checkObservations } from '../src/reference/index.js';
import { fillPolygons, polygonsOf } from '../src/reference/raster.js';
import { vocab } from '../src/vocab/index.js';

const digestJSON = data => digestOf(new TextEncoder().encode(canonicalJSON(data)));
// At native resolution both edges of a stroke can hit pixel centres (10 pixels
// measured as 11). Sample four times per axis before converting to font units.
const samples = 4;
const version = `${hb.versionString()}+stemma-mask.1-${samples}x`;
const formOf = { onum: 'oldstyle', lnum: 'lining' };
const spacingOf = { pnum: 'proportional', tnum: 'tabular' };

function settings(request, face) {
  const { axes = {}, features = {}, familyId, styleId, form = null, spacing = null } = request;
  for (const map of [axes, features]) {
    if (!map || typeof map !== 'object' || Array.isArray(map)) throw new Error('axes and features must be tag maps such as { "wght": 500 }');
  }
  const infos = face.getAxisInfos();
  for (const [tag, v] of Object.entries(axes)) {
    if (!Object.hasOwn(infos, tag) || !Number.isFinite(v) || v < infos[tag].min || v > infos[tag].max) {
      throw new Error(`axis ${tag}=${v} is outside this face, use an available coordinate`);
    }
  }
  const resolved = Object.fromEntries(Object.entries(infos).map(([tag, a]) => [tag, axes[tag] ?? a.default]));
  const tags = Object.keys(features);
  const tag = tags[0];
  if (tags.length > 1 || (tag !== undefined && (!/^(onum|lnum|tnum|pnum|ss0[1-9]|ss1[0-9]|ss20|salt)$/.test(tag) || features[tag] !== 1))) {
    throw new Error('features must be empty or one figure, salt or ss01–ss20 substitution set to 1');
  }
  if ((form && formOf[tag] && form !== formOf[tag]) || (spacing && spacingOf[tag] && spacing !== spacingOf[tag])) {
    throw new Error(`form or spacing conflicts with ${tag}, check the source mapping`);
  }
  return { familyId, styleId, script: 'Latn', axes: resolved, features,
    form: formOf[tag] ?? form, spacing: spacingOf[tag] ?? spacing, alternate: tag ?? 'default' };
}

function select(font, digit, features, expectedGlyphId) {
  if (!font.nominalGlyph(digit.codePointAt(0))) throw new Error(`digit ${digit} missing in this face, no fallback allowed`);
  function shape(tags) {
    const buffer = new hb.Buffer();
    buffer.addText(digit);
    buffer.setScript('Latn');
    buffer.setDirection(hb.Direction.LTR);
    buffer.setLanguage('en');
    hb.shape(font, buffer, Object.entries(tags).map(([tag, v]) => new hb.Feature(tag, v)));
    const glyphs = buffer.getGlyphInfos();
    if (glyphs.length !== 1 || !glyphs[0].codepoint) throw new Error(`digit ${digit} needs exactly one nonzero glyph`);
    return glyphs[0].codepoint;
  }
  const glyphId = shape(features);
  if (Object.keys(features).length && glyphId === shape({})) throw new Error(`features did not substitute digit ${digit}, check support in this instance`);
  if (glyphId !== expectedGlyphId) throw new Error(`expectedGlyphId ${expectedGlyphId} differs from selected glyph ${glyphId}, check the release and mapping`);
  return glyphId;
}

function pathsOf(commands) {
  const paths = [];
  let points;
  for (const { type, values } of commands) {
    if (type === 'Z') continue;
    if (type === 'M') {
      points = [];
      paths.push({ closed: true, points });
    }
    for (let i = 0; i < values.length; i += 2) {
      points.push({ x: values[i], y: values[i + 1], kind: i + 2 === values.length ? 'node' : 'handle',
        ufoType: type === 'Q' ? 'qcurve' : undefined });
    }
  }
  return paths;
}

// Align the raster to the font origin, with one sample of padding on all sides.
// Keep rows in ascending y so the probe and returned coordinates are both y-up.
export async function renderDigitMask(font, glyphId, ppem, upem) {
  const ext = font.glyphExtents(glyphId);
  if (!ext || ext.width <= 0 || ext.height >= 0) throw new Error(`glyph ${glyphId} needs a visible outline`);
  const { xBearing: left, yBearing: top } = ext;
  const box = [left, top + ext.height, left + ext.width, top];
  const scale = ppem * samples / upem;
  const x0 = Math.floor(left * scale) - 1, y0 = Math.floor(box[1] * scale) - 1;
  const width = Math.ceil(box[2] * scale) - x0 + 1, height = Math.ceil(top * scale) - y0 + 1;
  if (width > 4096 || height > 4096) throw new Error('raster exceeds 4096 samples on one side, reduce ppem');
  const polys = polygonsOf(pathsOf(font.glyphToJson(glyphId)));
  const mask = fillPolygons(polys.map(poly => poly.map(p => ({ x: p.x * scale - x0, y: p.y * scale - y0 }))), width, height);
  if (!mask.includes(1)) throw new Error(`glyph ${glyphId} has no ink at ${ppem} ppem, check the outline`);
  const rasterDigest = await digestJSON({ x0, y0, width, height, pixels: await digestOf(mask) });
  return { box, scale, x0, y0, width, height, mask, rasterDigest };
}

// The curator marks a vertical join, its centre line and a pre-flare sample.
// Require continuous ink through the samples, an isolated section, enough pixels
// and the widest section at the marked bulb. No estimate for other directions.
function measureBall({ mask, width, height, x0, y0, scale }, { box, x, bulbY, stemY }) {
  if (![x, bulbY, stemY].every(Number.isFinite) || !Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite)) return null;
  const col = Math.floor(x * scale) - x0;
  const bulb = Math.floor(bulbY * scale) - y0, stem = Math.floor(stemY * scale) - y0;
  const start = Math.ceil(box[1] * scale - 0.5) - y0, end = Math.ceil(box[3] * scale - 0.5) - y0;
  if (start < 0 || end > height || Math.min(bulb, stem) < start || Math.max(bulb, stem) >= end
      || col < 1 || col >= width - 1 || x < box[0] || x >= box[2] || Math.abs(stem - bulb) < 4 * samples) return null;
  const spans = [], centres = [];
  for (let row = start; row < end; row++) {
    const ink = i => mask[row * width + i];
    if (!ink(col)) {
      if (row >= Math.min(bulb, stem) && row <= Math.max(bulb, stem)) return null;
      continue;
    }
    let a = col, b = col + 1;
    while (a && ink(a - 1)) a--;
    while (b < width && ink(b)) b++;
    if (!a || b === width || a + x0 + 0.5 < box[0] * scale || b + x0 - 0.5 >= box[2] * scale) return null;
    spans[row] = b - a;
    centres[row] = (a + b) / 2;
  }
  const d = spans[bulb], s = spans[stem];
  if (s < 4 * samples || d <= s || spans.some(w => w > d)) return null;
  const step = Math.sign(bulb - stem);
  // Three adjacent raster rows can be identical even on a flare. Check a
  // half-stroke length outside the bulb radius, with one sample of rounding.
  const radius = Math.ceil(s / 4);
  const centred = row => Math.abs(centres[row] - (col + 0.5)) <= 1;
  if (Math.abs(stem - bulb) < d / 2 + radius || !centred(bulb)) return null;
  for (let row = stem - radius; row <= stem + radius; row++) {
    if (!centred(row) || Math.abs(spans[row] - s) > 1) return null;
  }
  // The bulb must end inside the annotation, without a cut through ink on its far side.
  let tip = bulb;
  while (spans[tip + step]) tip += step;
  if (Math.abs(tip - bulb) < d / 4 || mask[(tip + step) * width + col]) return null;
  const at = row => [(col + x0 + 0.5) / scale, (row + y0 + 0.5) / scale];
  return { diameter: d / scale, stroke: s / scale, diameterAt: at(bulb), strokeAt: at(stem), unit: 'fontUnit', axis: 'y-up' };
}

/** Capture from a trusted mapping and lazy loader. The result contains no font bytes or preview. */
export async function captureFontDigit(request, readBytes) {
  if (request?.permissions?.process !== true) throw new Error('permissions.process must be explicitly true before reading the font');
  const config = structuredClone(request);
  const allowed = ['permissions', 'sourceId', 'release', 'fileDigest', 'faceIndex', 'digit', 'expectedGlyphId',
    'familyId', 'styleId', 'form', 'spacing', 'features', 'axes', 'ppem', 'at', 'ball'];
  for (const key of Object.keys(config)) if (!allowed.includes(key)) throw new Error(`unknown setting ${key}, choose from ${allowed.join(', ')}`);
  const { sourceId, release, fileDigest, faceIndex = 0, digit, expectedGlyphId, ppem, at, ball } = config;
  if (faceIndex !== 0) throw new Error('faceIndex must be 0, supply a single font');
  if (typeof digit !== 'string' || !/^[0-9]$/.test(digit)) throw new Error('digit must be one Latin digit like "2"');
  if (!Number.isInteger(ppem) || ppem < 1 || ppem > 1024) throw new Error('ppem must be an integer from 1 to 1024');
  if (typeof release !== 'string' || !release.trim()) throw new Error('release needs a known version');
  const bytes = new Uint8Array(await readBytes());
  if (await digestOf(bytes) !== fileDigest) throw new Error('fileDigest differs from the supplied bytes, check the release');
  const face = new hb.Face(new hb.Blob(bytes), faceIndex);
  const maxp = face.referenceTable('maxp');
  if (!maxp || maxp.length < 6) throw new Error('missing maxp, supply a valid font face');
  const glyphCount = (maxp[4] << 8) | maxp[5];
  const instance = settings(config, face);
  const font = new hb.Font(face);
  font.setVariations(Object.entries(instance.axes).map(([tag, value]) => new hb.Variation(tag, value)));
  const glyphId = select(font, digit, instance.features, expectedGlyphId);
  const raster = await renderDigitMask(font, glyphId, ppem, face.upem);
  const locator = { kind: 'font', fileDigest, faceIndex, glyphId, box: raster.box,
    render: { engine: 'HarfBuzz + Stemma', version, ppem, hinting: false } };
  const pin = { sourceId, release, instance, locator, glyphCount };
  const id = await digestJSON({ ...pin, digit });
  const reading = (method, partId) => ({
    revision: 1, producer: 'capture-font-digit', basis: 'measured', method, methodVersion: version,
    evidence: { occurrenceId: id, partId, digest: fileDigest },
    review: { status: 'pending', disputed: false, by: 'capture-font-digit', at, reason: 'Awaiting inspection of the selected numeral' },
  });
  const observation = { schema: OBSERVATION_SCHEMA, id, sourceId, release, instance, locator,
    identity: [{ ...reading('shape Latn en LTR', null), character: digit }], parts: [], claims: [] };
  const measurement = ball && measureBall(raster, ball);
  if (measurement) {
    observation.parts.push({ id: ball.id, box: ball.box });
    observation.claims.push({ concept: 'specimen:ball-terminal', partId: ball.id,
      history: [{ ...reading('horizontal ink widths on a marked vertical terminal', ball.id), state: 'present', measurement }] });
  }
  const errors = checkObservations([observation], { pins: new Map([[id, pin]]), vocab });
  if (errors.length) throw new Error(errors.join('\n'));
  return { observation, pin: structuredClone(pin), rasterDigest: raster.rasterDigest,
    withheld: ball && !measurement ? 'Check the bulb, adjoining stem and sample resolution' : null };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , requestFile, fontFile] = process.argv;
  if (!requestFile || !fontFile) throw new Error('usage: node scripts/capture-font-digit.mjs request.json source.ttf');
  const config = JSON.parse(await readFile(requestFile, 'utf8'));
  console.log(JSON.stringify(await captureFontDigit(config, () => readFile(fontFile)), null, 2));
}
