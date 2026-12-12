# Shape base + combining marks with HarfBuzz (uharfbuzz) and print where each
# mark lands relative to the base, to check the mark and mkmk features the
# static writer builds from anchors (issue #82) with an independent shaper.
# Needs `pip install uharfbuzz fonttools`.
#   python3 scripts/check-marks.py FONT [TEXT ...]          default text: U+0055 U+0308 U+0301
#   python3 scripts/check-marks.py FONT --no-mkmk           the same with mkmk turned off
#   python3 scripts/check-marks.py FONT --var wght=700      a variable font at a location (user units)
# Prints, per text, the glyph names and each glyph's origin relative to the first.
import sys
import uharfbuzz as hb
from fontTools.ttLib import TTFont

def shape(path, text, features, variations=None):
    blob = hb.Blob.from_file_path(path)
    font = hb.Font(hb.Face(blob))
    if variations:
        font.set_variations(variations)
    buf = hb.Buffer()
    buf.add_str(text)
    buf.guess_segment_properties()
    hb.shape(font, buf, features)
    order = TTFont(path).getGlyphOrder()
    pen, out = 0, []
    for info, pos in zip(buf.glyph_infos, buf.glyph_positions):
        out.append((order[info.codepoint], pen + pos.x_offset, pos.y_offset, pos.x_advance))
        pen += pos.x_advance
    base = out[0]
    return [(n, x - base[1], y - base[2], adv) for n, x, y, adv in out]

def main(args):
    path = args[0]
    variations = {}
    rest = []
    it = iter(args[1:])
    for a in it:
        if a == '--var':
            tag, val = next(it).split('=')
            variations[tag] = float(val)
        elif not a.startswith('--'):
            rest.append(a)
    feats = {'mkmk': False} if '--no-mkmk' in args else {}
    texts = rest or ['Ǘ']
    for t in texts:
        print(' '.join(f'U+{ord(c):04X}' for c in t), '->', shape(path, t, feats, variations))

if __name__ == '__main__':
    main(sys.argv[1:])
