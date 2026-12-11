"""Make the .glyphs test fixtures with glyphsLib (not a Stemma dependency; run by hand).

    python3 -m venv /tmp/gl && /tmp/gl/bin/pip install glyphsLib==6.17.2
    pip download --no-deps --no-binary :all: glyphsLib==6.17.2   # for tests/data
    /tmp/gl/bin/python scripts/make-glyphs-fixture.py path/to/glyphsLib-6.17.2/tests/data/GlyphsUnitTestSans3.glyphs

Writes test/fixtures/glyphs/GlyphsUnitTestSans3.glyphs (a copy of glyphsLib's test
file, Apache License 2.0) and glyphslib-ufos.json: what glyphsLib's to_ufos makes
of it (minimal, no anchor propagation, skipped glyphs in public.skipExportGlyphs),
reduced to metrics, kerning, groups, glyph order and each glyph's outline. The
Stemma tests compare their own import against it.
"""
import json, shutil, sys
from pathlib import Path
import glyphsLib
from glyphsLib import load, to_ufos

src = Path(sys.argv[1])
out = Path(__file__).resolve().parent.parent / "test" / "fixtures" / "glyphs"
out.mkdir(parents=True, exist_ok=True)
shutil.copy(src, out / src.name)
ufos = to_ufos(load(open(src)), minimal=True, propagate_anchors=False, write_skipexportglyphs=True)
ref = {"glyphsLib": glyphsLib.__version__, "source": src.name, "masters": {}}
for u in ufos:
    m = {
        "info": {k: getattr(u.info, k) for k in ["familyName", "styleName", "unitsPerEm", "ascender", "descender", "xHeight", "capHeight"]},
        "order": u.lib.get("public.glyphOrder"),
        "skipExport": u.lib.get("public.skipExportGlyphs"),
        "kerning": {f"{a}|{b}": v for (a, b), v in sorted(u.kerning.items())},
        "groups": {k: list(v) for k, v in sorted(u.groups.items()) if k.startswith("public.kern")},
        "glyphs": {},
    }
    for g in sorted(u, key=lambda g: g.name):
        m["glyphs"][g.name] = {
            "width": g.width,
            "unicodes": list(g.unicodes),
            "contours": [[[p.x, p.y, p.type if p.type != "offcurve" else None, p.smooth] for p in c] for c in g],
            "components": [[c.baseGlyph, list(c.transformation)] for c in g.components],
            "anchors": sorted([a.name, a.x, a.y] for a in g.anchors),
        }
    ref["masters"][u.info.styleName] = m
(out / "glyphslib-ufos.json").write_text(json.dumps(ref, indent=1) + "\n")
print("wrote", out)
