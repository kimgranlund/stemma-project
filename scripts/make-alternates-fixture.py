# Regenerates test/fixtures/alternates/expected.json: what HarfBuzz makes of the
# contextual-alternates fixture fonts (test/support/alternates.js), as Stemma
# exports them. test/alternates.test.js checks the editor's own evaluator
# (src/core/alternates.js) against these results, and checks that the GSUB table
# it builds today is byte for byte the one shaped here.
#
# For each font (class and repeat mode, OTF and TTF) and each text, with calt and
# kern turned on and off independently: the glyph names, clusters and x advances
# HarfBuzz returns. fontTools reads each font first with checksum checking on.
#
# Needs `pip install fonttools uharfbuzz` (fontTools 4.69.1, uharfbuzz 0.57.0 when written).
# Run from the repository root: python3 scripts/make-alternates-fixture.py
import hashlib, json, os, subprocess, tempfile
import uharfbuzz as hb
from fontTools.ttLib import TTFont

TEXTS = json.loads(subprocess.check_output(['node', '-e',
    "import('./test/support/alternates.js').then(m => console.log(JSON.stringify(m.TEXTS)))"]))

def shape(blob, order, text, calt, kern):
    font = hb.Font(hb.Face(blob))
    buf = hb.Buffer()
    buf.add_str(text)
    buf.guess_segment_properties()
    hb.shape(font, buf, {'calt': calt, 'kern': kern})
    return [{'glyph': order[i.codepoint], 'cluster': i.cluster, 'xAdvance': p.x_advance}
            for i, p in zip(buf.glyph_infos, buf.glyph_positions)]

out = {'harfbuzz': hb.__version__, 'fonttools': __import__('fontTools').version, 'fonts': {}}
with tempfile.TemporaryDirectory() as tmp:
    subprocess.check_call(['node', 'scripts/build-alternates-fonts.mjs', tmp])
    for name in sorted(os.listdir(tmp)):
        path = os.path.join(tmp, name)
        tt = TTFont(path, checkChecksums=2)  # raises on a wrong table checksum
        order = tt.getGlyphOrder()
        gsub = tt.reader['GSUB']
        blob = open(path, 'rb').read()
        cases = {}
        for text in TEXTS:
            cases[text] = {f'calt={int(c)} kern={int(k)}': shape(blob, order, text, c, k) for c in (True, False) for k in (True, False)}
        out['fonts'][name] = {'gsubSha256': hashlib.sha256(gsub).hexdigest(), 'glyphOrder': order, 'cases': cases}

os.makedirs('test/fixtures/alternates', exist_ok=True)
with open('test/fixtures/alternates/expected.json', 'w') as f:
    json.dump(out, f, indent=1, ensure_ascii=False)
    f.write('\n')
print('wrote test/fixtures/alternates/expected.json')
