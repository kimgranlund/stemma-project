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

and, for the axes and instances only (#187, #188):

    Alternate-g3-axis1.glyphs           Axis Mappings custom parameter
    Glyphs3Instances.glyphs             instances with weight classes
    InstanceFamilyName-G3.glyphs        instance family names, two axes
    MontserratStrippedDown.glyphs       Glyphs 2, eighteen instances, weight classes as names
    UFOInstancePropertiesTest.glyphs    instance properties
    WghtVar_AxisLocationFloat.glyphs    Axis Location with fractions

and writes, for each, <name>.glyphslib.json: what glyphsLib's to_ufos makes of
it (minimal, no anchor propagation, skipped glyphs in public.skipExportGlyphs),
reduced to metrics, kerning, groups, glyph order and each glyph's outline, plus
the designspace's default source, each master's design location and the
rules glyphsLib makes from bracket layers. The
Stemma tests compare their own import against it. axes-instances.glyphslib.json holds,
for every file above, the designspace's axes (user min, default, max, map) and
instances (names, style map names, design location), as glyphsLib's to_designspace gives them.
"""
import json, shutil, sys
from pathlib import Path
import glyphsLib
from glyphsLib import GSFont, to_designspace

FILES = ["GlyphsUnitTestSans3.glyphs", "GlyphsUnitTestSans.glyphs", "GlyphsUnitTestSans3.glyphspackage", "Playfair-dollar.glyphspackage"]
AXES_FILES = ["Alternate-g3-axis1.glyphs", "Glyphs3Instances.glyphs", "InstanceFamilyName-G3.glyphs", "MontserratStrippedDown.glyphs", "UFOInstancePropertiesTest.glyphs", "WghtVar_AxisLocationFloat.glyphs"]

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
        "rules": [{"name": r.name, "conditionSets": [[[c["name"], c.get("minimum"), c.get("maximum")] for c in cs] for cs in r.conditionSets], "subs": [list(x) for x in r.subs]} for r in ds.rules],
        "rulesProcessingLast": ds.rulesProcessingLast,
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
    # Sparse layer sources (brace layers): which master's UFO, the layer, the location, and each glyph there.
    ref["layerSources"] = []
    for s in ds.sources:
        if s.layerName is None:
            continue
        layer = s.font.layers[s.layerName]
        ref["layerSources"].append({
            "master": s.font.info.styleName, "layer": s.layerName, "name": s.name, "location": dict(s.location),
            "glyphs": {g.name: {"width": g.width, "contours": [[[p.x, p.y, p.type if p.type != "offcurve" else None] for p in c] for c in g]} for g in sorted(layer, key=lambda g: g.name)},
        })
    (out / f"{name}.glyphslib.json").write_text(json.dumps(ref, indent=1) + "\n")
    print("wrote", name)

def axes_and_instances(path):
    ds = to_designspace(GSFont(str(path)), minimal=True, propagate_anchors=False)
    return {
        "axes": [{"tag": a.tag, "name": a.name, "min": a.minimum, "default": a.default, "max": a.maximum, "map": [[float(i), float(o)] for i, o in (a.map or [])]} for a in ds.axes if hasattr(a, "minimum")],
        "instances": [{"familyName": i.familyName, "styleName": i.styleName, "postscriptFontName": i.postScriptFontName,
                       "styleMapFamilyName": i.styleMapFamilyName, "styleMapStyleName": i.styleMapStyleName,
                       "location": {k: float(v) for k, v in (i.designLocation or {}).items()}} for i in ds.instances],
    }

for name in AXES_FILES:
    shutil.copy(data / name, out / name)
both = {"glyphsLib": glyphsLib.__version__, "files": {name: axes_and_instances(data / name) for name in FILES + AXES_FILES}}
(out / "axes-instances.glyphslib.json").write_text(json.dumps(both, indent=1) + "\n")
print("wrote axes-instances.glyphslib.json")
