// A small two-master test font: n, o and v in Light and Bold. The masters are
// compatible (same paths, point counts and types), so the same local ids
// (n4, h7, s7 ...) name the same point in both.

import { makeLayer } from '../core/model.js';

const MASTERS = [
  { id: 'm-light', name: 'Light', location: { wght: 300 }, metrics: { ascender: 750, capHeight: 700, xHeight: 500, baseline: 0, descender: -250 }, ufo: { sourceName: 'Light' } },
  { id: 'm-bold', name: 'Bold', location: { wght: 700 }, metrics: { ascender: 750, capHeight: 700, xHeight: 500, baseline: 0, descender: -250 }, ufo: { sourceName: 'Bold' } },
];

// [x, y, type]; type 'o' is a handle. Outer contours counterclockwise, counters clockwise.
const DRAWINGS = {
  n: {
    unicodes: [0x6e], category: 'Letter', case: 'lower',
    'm-light': {
      width: 560,
      paths: [{ closed: true, points: [
        [80, 0], [120, 0], [120, 390], [150, 440, 'o'], [205, 465, 'o'], [280, 465, 'smooth'], [390, 465, 'o'], [440, 430, 'o'], [440, 360, 'tangent'],
        [440, 0], [480, 0], [480, 370, 'tangent'], [480, 460, 'o'], [410, 505, 'o'], [290, 505, 'smooth'], [200, 505, 'o'], [150, 475, 'o'], [120, 440],
        [120, 500], [80, 500],
      ] }],
    },
    'm-bold': {
      width: 600,
      paths: [{ closed: true, points: [
        [50, 0], [160, 0], [160, 360], [180, 405, 'o'], [220, 425, 'o'], [280, 425, 'smooth'], [350, 425, 'o'], [400, 400, 'o'], [400, 340, 'tangent'],
        [400, 0], [510, 0], [510, 370, 'tangent'], [510, 470, 'o'], [440, 515, 'o'], [320, 515, 'smooth'], [240, 515, 'o'], [185, 485, 'o'], [160, 450],
        [160, 500], [50, 500],
      ] }],
    },
  },
  o: {
    unicodes: [0x6f], category: 'Letter', case: 'lower',
    'm-light': {
      width: 560,
      paths: [
        { closed: true, points: [
          [280, -10, 'smooth'], [420, -10, 'o'], [510, 100, 'o'], [510, 250, 'smooth'], [510, 400, 'o'], [420, 510, 'o'], [280, 510, 'smooth'],
          [140, 510, 'o'], [50, 400, 'o'], [50, 250, 'smooth'], [50, 100, 'o'], [140, -10, 'o'],
        ] },
        { closed: true, points: [
          [280, 30, 'smooth'], [160, 30, 'o'], [90, 120, 'o'], [90, 250, 'smooth'], [90, 380, 'o'], [160, 470, 'o'], [280, 470, 'smooth'],
          [400, 470, 'o'], [470, 380, 'o'], [470, 250, 'smooth'], [470, 120, 'o'], [400, 30, 'o'],
        ] },
      ],
    },
    'm-bold': {
      width: 600,
      paths: [
        { closed: true, points: [
          [300, -12, 'smooth'], [460, -12, 'o'], [560, 100, 'o'], [560, 250, 'smooth'], [560, 400, 'o'], [460, 512, 'o'], [300, 512, 'smooth'],
          [140, 512, 'o'], [40, 400, 'o'], [40, 250, 'smooth'], [40, 100, 'o'], [140, -12, 'o'],
        ] },
        { closed: true, points: [
          [300, 95, 'smooth'], [235, 95, 'o'], [160, 150, 'o'], [160, 250, 'smooth'], [160, 350, 'o'], [235, 405, 'o'], [300, 405, 'smooth'],
          [365, 405, 'o'], [440, 350, 'o'], [440, 250, 'smooth'], [440, 150, 'o'], [365, 95, 'o'],
        ] },
      ],
    },
  },
  v: {
    unicodes: [0x76], category: 'Letter', case: 'lower',
    'm-light': {
      width: 500,
      paths: [{ closed: true, points: [[228, 0], [272, 0], [500, 500], [456, 500], [250, 50], [44, 500], [0, 500]] }],
    },
    'm-bold': {
      width: 540,
      paths: [{ closed: true, points: [[205, 0], [335, 0], [540, 500], [420, 500], [270, 160], [120, 500], [0, 500]] }],
    },
  },
};

export function createSampleFont() {
  const font = { familyName: 'Stemma Test', unitsPerEm: 1000, masters: structuredClone(MASTERS), glyphs: {}, settings: { font: { rounding: { enabled: true, grid: 1 }, sharpCornerTurn: 85, moveInAllMasters: false }, agent: { autonomy: 'direct-with-undo', reviewThreshold: { glyphs: 20 }, alwaysPropose: ['removeOverlap', 'export'] } }, rev: 0 };
  for (const [name, d] of Object.entries(DRAWINGS)) {
    const layers = /** @type {Record<string, any>} */ ({});
    for (const m of MASTERS) layers[m.id] = makeLayer(name, m.id, d[m.id].width, d[m.id].paths);
    font.glyphs[name] = { name, unicodes: d.unicodes, category: d.category, case: d.case, layers };
  }
  return font;
}
