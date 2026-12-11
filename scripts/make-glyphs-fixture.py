"""Make the .glyphs test fixtures with glyphsLib (not a Stemma dependency; run by hand).

    python3 -m venv /tmp/gl && /tmp/gl/bin/pip install glyphsLib==6.17.2
    pip download --no-deps --no-binary :all: glyphsLib==6.17.2   # for tests/data
    /tmp/gl/bin/python scripts/make-glyphs-fixture.py path/to/glyphslib-6.17.2/tests/data

Copies these files from glyphsLib's tests/data (Apache License 2.0) into
test/fixtures/glyphs/, unchanged:

    GlyphsUnitTestSans3.glyphs          Glyphs 3 file
    GlyphsUnitTestSans.glyphs           Glyphs 2 file (12 glyphs; not the same font as the Glyphs 3 one)
    GlyphsUnitTestSans3.glyphspackage   Glyphs 3 package
    Playfair-dollar.glyphspackage       Glyphs 3 package with no UIState.plist

and writes, for each, <name>.glyphslib.json: what glyphsLib's to_ufos makes of
it (minimal, no anchor propagation, skipped glyphs in public.skipExportGlyphs),
reduced to metrics, kerning, groups, glyph order and each glyph's outline, plus
the designspace's default source and each master's design location. The
Stemma tests compare their own import against it.
"""
import json, shutil, sys
from pathlib import Path
import glyphsLib
from glyphsLib import GSFont, to_designspace

FILES = ["GlyphsUnitTestSans3.glyphs", "GlyphsUnitTestSans.glyphs", "GlyphsUnitTestSans3.glyphspackage", "Playfair-dollar.glyphspackage"]

data = Path(sys.argv[1])
out = Path(__file__).resolve().parent.parent / "test" / "fixtures" / "glyphs"
out.mkdir(parents=True, exist_ok=True)
for old in out.glob("*.glyphslib.json"):
    old.unlink()
for name in FILES:
    src = data / name
    if src.is_dir():
        shutil.rmtree(out / name, ignore_errors=True)
        shutil.copytree(src, out / name)
    else:
        shutil.copy(src, out / name)
    ds = to_designspace(GSFont(str(src)), minimal=True, propagate_anchors=False, write_skipexportglyphs=True)
    sources = [s for s in ds.sources if s.layerName is None]
    ref = {
        "glyphsLib": glyphsLib.__version__,
        "source": name,
        "default": ds.findDefault().styleName,
        "locations": {s.styleName: dict(s.location) for s in sources},
        "masters": {},
    }
    for s in sources:
        u = s.font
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
    (out / f"{name}.glyphslib.json").write_text(json.dumps(ref, indent=1) + "\n")
    print("wrote", name)
