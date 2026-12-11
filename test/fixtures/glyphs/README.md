# .glyphs fixtures

Copied unchanged from glyphsLib 6.17.2, `tests/data/`, in the sdist on PyPI (https://pypi.org/project/glyphsLib/6.17.2/). glyphsLib is distributed under the Apache License 2.0 (its `LICENSE` file and the package metadata), which allows copying and redistributing these files with that notice; a copy of glyphsLib's licence is in `LICENSE-glyphsLib.txt`. Checked on 11 December 2026.

| File | What it is |
|---|---|
| `GlyphsUnitTestSans3.glyphs` | Glyphs 3 file: 3 masters, 11 glyphs, smart components (h, m, n), brace layers, kerning |
| `GlyphsUnitTestSans.glyphs` | Glyphs 2 file of a related test font: 3 masters, 12 glyphs (adds I, with two unicodes), smart components in `userData.PartSelection` |
| `GlyphsUnitTestSans3.glyphspackage/` | the Glyphs 3 font as a package folder |
| `Playfair-dollar.glyphspackage/` | a package with 3 axes and 8 masters, bracket layers, and no `UIState.plist` |

`<file>.glyphslib.json` is what glyphsLib 6.17.2 makes of each file (`to_designspace`, minimal, no anchor propagation), reduced to the default master, master locations and the values the tests compare. All of them are written by `scripts/make-glyphs-fixture.py`.
