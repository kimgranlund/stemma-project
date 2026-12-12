# .glyphs fixtures

Copied unchanged from glyphsLib 6.17.2, `tests/data/`, in the sdist on PyPI (https://pypi.org/project/glyphsLib/6.17.2/). glyphsLib is distributed under the Apache License 2.0 (its `LICENSE` file and the package metadata), which allows copying and redistributing these files with that notice; a copy of glyphsLib's licence is in `LICENSE-glyphsLib.txt`. Checked on 11 December 2026.

| File | What it is |
|---|---|
| `GlyphsUnitTestSans3.glyphs` | Glyphs 3 file: 3 masters, 11 glyphs, smart components (h, m, n), brace layers, kerning |
| `GlyphsUnitTestSans.glyphs` | Glyphs 2 file of a related test font: 3 masters, 12 glyphs (adds I, with two unicodes), smart components in `userData.PartSelection` |
| `GlyphsUnitTestSans3.glyphspackage/` | the Glyphs 3 font as a package folder |
| `Playfair-dollar.glyphspackage/` | a package with 3 axes and 8 masters, bracket layers, and no `UIState.plist` |
| `Alternate-g3-axis1.glyphs` | the Axis Mappings custom parameter |
| `Glyphs3Instances.glyphs` | instances placed by weight class |
| `InstanceFamilyName-G3.glyphs` | instances with family names of their own, two axes |
| `MontserratStrippedDown.glyphs` | Glyphs 2 file with eighteen instances, weight classes written as names |
| `UFOInstancePropertiesTest.glyphs` | instance properties |
| `WghtVar_AxisLocationFloat.glyphs` | Axis Location with fractional values |

`<file>.glyphslib.json` is what glyphsLib 6.17.2 makes of each file (`to_designspace`, minimal, no anchor propagation), reduced to the default master, master locations and the values the tests compare. `axes-instances.glyphslib.json` holds, for every file, the designspace axes (user minimum, default, maximum and map) and instances glyphsLib gives. All of them are written by `scripts/make-glyphs-fixture.py`.

`Brackets.glyphs` is Stemma's own (written 12 December 2026, not from glyphsLib): two masters on a Weight axis, an ordinary bracket layer pair on A, a reverse bracket on B (the master layer carries the rule, a blank alternate the default drawing), a composite Adieresis that gets A's bracket from glyphsLib's `align_alternate_layers`, class and glyph kerning on A, and `Feature for Feature Variations = rclt`. `test/glyphs-brackets.test.js` holds what glyphsLib 6.17.2's `to_designspace` makes of it.
