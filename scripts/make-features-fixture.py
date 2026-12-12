# Regenerates test/fixtures/features/expected.json: the feature-compiler fixture
# (test/support/features.js) built by Stemma and by fontmake from the same UFO sources, shaped by
# HarfBuzz, and the results required to be equal. test/features.test.js checks that the GSUB,
# GPOS and GDEF Stemma builds today are byte for byte the tables shaped here.
#
# For each font (FeaA, FeaB; Stemma's OTF and TTF, fontmake's OTF) and each case (text, features,
# language): the glyph names, clusters, advances and offsets HarfBuzz returns. Beside shaping, the
# GDEF glyph classes, ligature carets and mark filtering sets, the ss01 and cv01 UI names, the size
# parameters, name ID 9 and OS/2 usMaxContext are read with fontTools and compared. fontTools reads each Stemma font with checksum
# checking on. The script stops, listing every difference, when Stemma and fontmake disagree.
#
# Needs `pip install fontmake uharfbuzz` (fontmake 3.12.2, fontTools 4.69.1, ufo2ft 3.11.0,
# uharfbuzz 0.57.0 when written). Run from the repository root: python3 scripts/make-features-fixture.py
import hashlib, json, os, subprocess, sys, tempfile
import uharfbuzz as hb
from fontTools.ttLib import TTFont

def shape(path, order, text, features, lang):
    blob = hb.Blob.from_file_path(path)
    font = hb.Font(hb.Face(blob))
    buf = hb.Buffer()
    buf.add_str(text)
    buf.guess_segment_properties()
    buf.language = lang
    hb.shape(font, buf, features)
    return [[order[i.codepoint], i.cluster, p.x_advance, p.x_offset, p.y_offset]
            for i, p in zip(buf.glyph_infos, buf.glyph_positions)]

def name(tt, nid, plat=3, lang=0x409):
    for r in tt['name'].names:
        if r.nameID == nid and r.platformID == plat and r.langID == lang:
            return r.toUnicode()
    return None

def facts(path):
    tt = TTFont(path)
    out = {}
    if 'GDEF' in tt:
        g = tt['GDEF'].table
        out['glyphClasses'] = dict(sorted(g.GlyphClassDef.classDefs.items())) if g.GlyphClassDef else {}
        if g.LigCaretList:
            out['carets'] = {gl: [c.Coordinate for c in lg.CaretValue] for gl, lg in zip(g.LigCaretList.Coverage.glyphs, g.LigCaretList.LigGlyph)}
        if getattr(g, 'MarkGlyphSetsDef', None):
            out['markSets'] = [sorted(c.glyphs) for c in g.MarkGlyphSetsDef.Coverage]
    out['name9'] = name(tt, 9)
    out['name9mac'] = [r.toUnicode() for r in tt['name'].names if r.nameID == 9 and r.platformID == 1]
    out['maxContext'] = tt['OS/2'].usMaxContext
    for tag in ('GSUB', 'GPOS'):
        if tag not in tt:
            continue
        for fr in tt[tag].table.FeatureList.FeatureRecord:
            p = fr.Feature.FeatureParams
            if p is None:
                continue
            if fr.FeatureTag.startswith('ss'):
                out[fr.FeatureTag] = {'en': name(tt, p.UINameID), 'de': name(tt, p.UINameID, 3, 0x407)}
            elif fr.FeatureTag.startswith('cv'):
                out[fr.FeatureTag] = {'label': name(tt, p.FeatUILabelNameID), 'chars': p.Character}
            elif fr.FeatureTag == 'size':
                out['size'] = [p.DesignSize, p.SubfamilyID, p.SubfamilyNameID, p.RangeStart, p.RangeEnd]
    return out

def main():
    root = os.getcwd()
    out = {'harfbuzz': hb.__version__, 'fonttools': __import__('fontTools').version,
           'fontmake': subprocess.check_output([sys.executable, '-m', 'fontmake', '--version'], text=True).strip(), 'fonts': {}}
    problems = []
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.check_call(['node', 'scripts/build-feature-fonts.mjs', tmp])
        meta = json.load(open(os.path.join(tmp, 'cases.json')))
        for family, ufo in meta['ufos'].items():
            subprocess.check_call([sys.executable, '-m', 'fontmake', '-u', os.path.join(tmp, ufo), '-o', 'otf',
                                   '--output-path', os.path.join(tmp, f'{family}.fontmake.otf')],
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            ref_path = os.path.join(tmp, f'{family}.fontmake.otf')
            ref_order = TTFont(ref_path).getGlyphOrder()
            ref_facts = facts(ref_path)
            for fmt in ('otf', 'ttf'):
                path = os.path.join(tmp, f'{family}.{fmt}')
                tt = TTFont(path, checkChecksums=2)
                order = tt.getGlyphOrder()
                for t in ('GSUB', 'GPOS', 'GDEF'):
                    if t in tt:
                        tt[t].compile(tt)  # decompiles and recompiles: fontTools reads every subtable
                rec = {'tables': {t: hashlib.sha256(tt.reader[t]).hexdigest() for t in ('GSUB', 'GPOS', 'GDEF') if t in tt.reader},
                       'facts': facts(path), 'cases': []}
                if rec['facts'] != ref_facts:
                    problems.append(f'{family}.{fmt} facts: stemma {rec["facts"]} fontmake {ref_facts}')
                for text, features, lang in meta['cases']:
                    ours = shape(path, order, text, features, lang)
                    theirs = shape(ref_path, ref_order, text, features, lang)
                    if ours != theirs:
                        problems.append(f'{family}.{fmt} {text!r} {features} {lang}:\n  stemma   {ours}\n  fontmake {theirs}')
                    rec['cases'].append({'text': text, 'features': features, 'lang': lang, 'glyphs': ours})
                out['fonts'][f'{family}.{fmt}'] = rec
    if problems:
        print(f'{len(problems)} differences between Stemma and fontmake:\n' + '\n'.join(problems))
        sys.exit(1)
    with open(os.path.join(root, 'test/fixtures/features/expected.json'), 'w') as f:
        json.dump(out, f, indent=1)
        f.write('\n')
    print('wrote test/fixtures/features/expected.json:', sum(len(r['cases']) for r in out['fonts'].values()), 'shaped cases, all equal to fontmake')

main()
