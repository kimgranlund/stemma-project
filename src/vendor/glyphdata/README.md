# Glyphs' nonspacing mark names (vendored data)

- What: the names of every glyph that Glyphs' glyph data files as category Mark, subcategory Nonspacing (1,494 names), and their alternative names (442 more, legacy spellings such as `dieresiscmb`). Nothing else from the file is kept.
- From: `glyphsLib/data/GlyphData.xml` in the PyPI package glyphsLib 6.17.2, read 13 December 2026. That file is Glyphs' own GlyphData.xml as glyphsLib ships it. SHA-256 of the source file: `0a966c73af0c104a8f402f80bb72a3f9df7bc1e8be7c031c2a5a692ddd7f6ca7`.
- Licence: MIT, Copyright (c) 2016 Georg Seifert (`LICENSE`, copied from `glyphsLib/data/GlyphData_LICENSE`).
- Used by: `src/store/glyphsApp/readGlyphs.js`, which gives a mark with no code point of its own (Rubik's `dotabove-ar`) zero width on import, as glyphsLib's `to_ufo_glyph` does when its glyph data names the glyph a nonspacing mark.

To update: install the glyphsLib version wanted, then run, from an empty folder,

```sh
python3 -I -c "import xml.etree.ElementTree as E,json,sys; r=E.parse(sys.argv[1]).getroot(); g=[x for x in r if x.get('subCategory')=='Nonspacing' and x.get('category')=='Mark']; n=[x.get('name') for x in g]; a=sorted({s.strip() for x in g for s in (x.get('altNames') or '').split(',') if s.strip()}-set(n)); print(json.dumps({'names':n,'altNames':a},separators=(',',':')))" <site-packages>/glyphsLib/data/GlyphData.xml > nonspacing-marks.json
```

and update the version, date and hash above.
