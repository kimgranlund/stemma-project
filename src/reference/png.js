// PNG read and write in plain JS, for reference images (docs/design/reference-images.md).
// Read: 8-bit and lower bit depths, every colour type, no interlace; write: a small palette
// image, which is what a diff image needs. The zlib stream goes through the platform's own
// DecompressionStream and CompressionStream ("deflate" is the zlib format PNG uses), which
// browsers, workers and Node 22 all have, so there is no dependency.
// Format: PNG, Third Edition, W3C Recommendation (www.w3.org/TR/png-3/, checked 14 December 2026).

/** A decoded image: RGBA bytes, row by row from the top. @typedef {{ width: number, height: number, rgba: Uint8ClampedArray }} RGBAImage */

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** The largest image read, in pixels: the chat shrinks images to 1,568 px on the long edge. */
const MAX_PIXELS = 4096 * 4096;

/** Whether the bytes start with the PNG signature. @param {Uint8Array} b */
export const isPNG = (b) => b.length >= 8 && SIGNATURE.every((v, i) => b[i] === v);

/** @param {Uint8Array} bytes */
async function deflate(bytes) {
  const stream = new Blob([/** @type {BlobPart} */ (bytes)]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Inflate a zlib stream, reading no more than limit bytes: a file that says it is small but
 * inflates to more (a deflate bomb) stops there instead of filling memory.
 * @param {Uint8Array} bytes @param {number} limit
 */
async function inflate(bytes, limit) {
  const reader = new Blob([/** @type {BlobPart} */ (bytes)]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  const out = new Uint8Array(limit);
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const take = Math.min(value.length, limit - n);
    out.set(value.subarray(0, take), n);
    n += take;
    if (n >= limit) { await reader.cancel(); break; }
  }
  return out.subarray(0, n);
}

const u32 = (/** @type {Uint8Array} */ b, /** @type {number} */ i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;

/**
 * A PNG's header and its compressed image data, checked.
 * @param {Uint8Array} bytes
 */
function readChunks(bytes) {
  if (!isPNG(bytes)) throw new Error('not a PNG file');
  let i = 8;
  let width = 0, height = 0, depth = 0, colour = 0, interlace = 0;
  /** @type {Uint8Array | null} */ let palette = null;
  /** @type {Uint8Array | null} */ let trns = null;
  /** @type {Uint8Array[]} */ const idat = [];
  while (i + 8 <= bytes.length) {
    const n = u32(bytes, i);
    const type = String.fromCharCode(bytes[i + 4], bytes[i + 5], bytes[i + 6], bytes[i + 7]);
    const data = bytes.subarray(i + 8, i + 8 + n);
    if (type === 'IHDR') {
      width = u32(data, 0); height = u32(data, 4); depth = data[8]; colour = data[9]; interlace = data[12];
    } else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    i += 12 + n;
  }
  if (!(width > 0 && height > 0)) throw new Error('PNG has no image header');
  if (width * height > MAX_PIXELS) throw new Error(`PNG is ${width}×${height} px; the most read is ${MAX_PIXELS} pixels`);
  if (interlace) throw new Error('interlaced PNG is not read; save it without interlacing');
  if (depth === 16) throw new Error('16-bit PNG is not read; save it as 8-bit');
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colour];
  if (!channels) throw new Error(`PNG colour type ${colour} is not valid`);
  const joined = new Uint8Array(idat.reduce((s, d) => s + d.length, 0));
  let o = 0;
  for (const d of idat) { joined.set(d, o); o += d.length; }
  const bpp = Math.max(1, (channels * depth) >> 3); // bytes per pixel for the filters
  const stride = Math.ceil((width * channels * depth) / 8);
  return { width, height, depth, colour, channels, palette, trns, joined, bpp, stride, size: height * (stride + 1) };
}

/**
 * The image from inflated data: undo the filters and expand to RGBA.
 * @param {ReturnType<typeof readChunks>} h @param {Uint8Array} raw
 * @returns {RGBAImage}
 */
function unfilter({ width, height, depth, colour, palette, trns, bpp, stride }, raw) {
  if (raw.length < height * (stride + 1)) throw new Error('PNG image data is cut short');
  const rows = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = rows.subarray(y * stride, (y + 1) * stride);
    const prev = y ? rows.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0;
      const b = prev ? prev[x] : 0;
      const c = prev && x >= bpp ? prev[x - bpp] : 0;
      let v = src[x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      cur[x] = v & 255;
    }
  }
  const rgba = new Uint8ClampedArray(width * height * 4);
  const maxV = (1 << depth) - 1;
  /** sample k of row y, scaled to 0..255 */
  const sample = (/** @type {number} */ y, /** @type {number} */ k, /** @type {boolean} */ rawIndex) => {
    if (depth === 8) return rows[y * stride + k];
    const bit = k * depth;
    const v = (rows[y * stride + (bit >> 3)] >> (8 - depth - (bit & 7))) & maxV;
    return rawIndex ? v : Math.round((v * 255) / maxV);
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const q = (y * width + x) * 4;
      let r, g, b, al = 255;
      if (colour === 0) { r = g = b = sample(y, x, false); if (trns && trns.length >= 2 && sample(y, x, true) === ((trns[0] << 8) | trns[1])) al = 0; }
      else if (colour === 4) { r = g = b = sample(y, x * 2, false); al = sample(y, x * 2 + 1, false); }
      else if (colour === 2) {
        r = sample(y, x * 3, false); g = sample(y, x * 3 + 1, false); b = sample(y, x * 3 + 2, false);
        // tRNS names one colour as transparent, each sample in two bytes.
        if (trns && trns.length >= 6 && sample(y, x * 3, true) === ((trns[0] << 8) | trns[1]) && sample(y, x * 3 + 1, true) === ((trns[2] << 8) | trns[3]) && sample(y, x * 3 + 2, true) === ((trns[4] << 8) | trns[5])) al = 0;
      }
      else if (colour === 6) { r = sample(y, x * 4, false); g = sample(y, x * 4 + 1, false); b = sample(y, x * 4 + 2, false); al = sample(y, x * 4 + 3, false); }
      else {
        const k = sample(y, x, true);
        if (!palette || k * 3 + 2 >= palette.length) throw new Error('PNG palette index out of range');
        r = palette[k * 3]; g = palette[k * 3 + 1]; b = palette[k * 3 + 2];
        if (trns && k < trns.length) al = trns[k];
      }
      rgba[q] = r; rgba[q + 1] = g; rgba[q + 2] = b; rgba[q + 3] = al;
    }
  }
  return { width, height, rgba };
}

/**
 * Decode a PNG to RGBA.
 * @param {Uint8Array} bytes
 * @returns {Promise<RGBAImage>}
 */
export async function decodePNG(bytes) {
  const h = readChunks(bytes);
  return unfilter(h, await inflate(h.joined, h.size));
}

/**
 * Decode a PNG to RGBA with a synchronous inflate (Node's zlib.inflateSync in the evals), which
 * must return at most limit bytes.
 * @param {Uint8Array} bytes @param {(data: Uint8Array, limit: number) => Uint8Array} inflateSync
 * @returns {RGBAImage}
 */
export function decodePNGSync(bytes, inflateSync) {
  const h = readChunks(bytes);
  return unfilter(h, inflateSync(h.joined, h.size));
}

/** CRC-32 of the bytes, as PNG chunks carry it (ISO 3309), bit by bit: a diff image is small. @param {Uint8Array} b */
function crc32(b) {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) {
    c ^= b[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** @param {string} type @param {Uint8Array} data */
function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, data.length);
  for (let k = 0; k < 4; k++) out[4 + k] = type.charCodeAt(k);
  out.set(data, 8);
  v.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/**
 * Encode an 8-bit palette PNG.
 * @param {number} width @param {number} height
 * @param {Uint8Array} indices one palette index per pixel, row by row from the top
 * @param {[number, number, number][]} palette at most 256 colours
 * @returns {Promise<Uint8Array>}
 */
export async function encodePalettePNG(width, height, indices, palette) {
  if (indices.length !== width * height) throw new Error('encodePalettePNG: one index per pixel');
  return encode(width, height, 3, indices, 1, [chunk('PLTE', new Uint8Array(palette.flat()))]);
}

/**
 * Encode an 8-bit truecolour PNG, with alpha when given four bytes a pixel.
 * @param {number} width @param {number} height
 * @param {Uint8Array} rgb three bytes a pixel (RGB) or four (RGBA), row by row from the top
 * @returns {Promise<Uint8Array>}
 */
export async function encodeRGBPNG(width, height, rgb) {
  const bpp = rgb.length / (width * height);
  if (bpp !== 3 && bpp !== 4) throw new Error('encodeRGBPNG: three or four bytes per pixel');
  return encode(width, height, bpp === 4 ? 6 : 2, rgb, bpp, []);
}

/** A PNG of one IDAT: colour type and bytes a pixel as given, extra chunks before the data. */
async function encode(/** @type {number} */ width, /** @type {number} */ height, /** @type {number} */ type, /** @type {Uint8Array} */ data, /** @type {number} */ bpp, /** @type {Uint8Array[]} */ extra) {
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, width); v.setUint32(4, height);
  ihdr[8] = 8; ihdr[9] = type;
  const row = width * bpp;
  const raw = new Uint8Array(height * (row + 1));
  // Truecolour rows are written with the Sub filter (each byte less the one a pixel to its left),
  // which turns smooth paper and soft edges into runs of small numbers that deflate well; palette
  // indices are written as they are.
  const sub = bpp > 1;
  for (let y = 0; y < height; y++) {
    const o = y * (row + 1);
    if (!sub) { raw.set(data.subarray(y * row, (y + 1) * row), o + 1); continue; }
    raw[o] = 1;
    for (let i = 0; i < row; i++) raw[o + 1 + i] = (data[y * row + i] - (i >= bpp ? data[y * row + i - bpp] : 0)) & 255;
  }
  const parts = [new Uint8Array(SIGNATURE), chunk('IHDR', ihdr), ...extra, chunk('IDAT', await deflate(raw)), chunk('IEND', new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
