# Regenerates test/fixtures/export: a five-master, two-axis designspace written by
# fontTools for the OTF and TTF export tests, then builds it with fontmake and
# writes what fontmake made of it to test/fixtures/export/expected.json.
#
# The font covers what export has to get right: overlapping contours, a ring
# (outer and counter), a TrueType spline with several off-curve points, pure,
# scaled, mirrored and mixed components, a component of a glyph left out by
# public.skipExportGlyphs, an empty glyph, a .notdef that is not first, a code
# point beyond the BMP, kerning with groups and exceptions that
# change per master, an axis map, an intermediate master, and instances given in
# user and in design coordinates, off the masters.
#
# Needs `pip install fontmake skia-pathops` (fontmake 3.12.2 / fontTools 4.69.1 when written).
# Run from the repository root: python3 scripts/make-export-fixture.py
import os, shutil, json, subprocess, tempfile, glob
from types import SimpleNamespace
from fontTools.ufoLib import UFOWriter
from fontTools.designspaceLib import DesignSpaceDocument, AxisDescriptor, SourceDescriptor, InstanceDescriptor
from fontTools.pens.pointPen import SegmentToPointPen
from fontTools.ttLib import TTFont
from fontTools.pens.areaPen import AreaPen
from fontTools.pens.boundsPen import BoundsPen

root = 'test/fixtures/export'
shutil.rmtree(root, ignore_errors=True); os.makedirs(root)

ORDER = ['H', 'O', 'q', '.notdef', 'Hdup', 'Hflip', 'Hmix', 'Hsmall', 'skipme', 'Hskip', 'space', 'smile']

def seg(f):
    def g(pp):
        f(SegmentToPointPen(pp))
    return g

def rect(pen, x0, y0, x1, y1):
    pen.moveTo((x0, y0)); pen.lineTo((x1, y0)); pen.lineTo((x1, y1)); pen.lineTo((x0, y1)); pen.closePath()

def make(name, wt, wd, k):
    """wt: stem weight, wd: width factor, k: kerning scale."""
    path = f'{root}/Exp-{name}.ufo'
    w = UFOWriter(path, formatVersion=3)
    info = SimpleNamespace(familyName='Exp', styleName=name, unitsPerEm=1000, ascender=760, descender=-240, xHeight=500, capHeight=700,
        versionMajor=2, versionMinor=5, openTypeOS2VendorID='STMA', copyright='Test fixture', openTypeNameDesigner='Stemma tests',
        postscriptUnderlinePosition=-100, postscriptUnderlineThickness=40 + wt // 10)
    w.writeInfo(info)
    w.writeLib({'public.glyphOrder': ORDER, 'public.skipExportGlyphs': ['skipme']})
    gs = w.getGlyphSet()
    W = round(600 * wd)
    def H(pen):
        rect(pen, 50, 0, 50 + wt, 700)                 # left stem
        rect(pen, W - 50 - wt, 0, W - 50, 700)         # right stem
        rect(pen, 30, 330, W - 30, 330 + wt // 2)      # bar, overlapping both stems
    gs.writeGlyph('H', SimpleNamespace(width=W, unicodes=[0x48]), seg(H))
    def O(pen):
        cx, r, t = W / 2, W / 2 - 40, wt
        pen.moveTo((cx, -10)); pen.curveTo((cx + r * 0.55, -10), (cx + r, 120), (cx + r, 350)); pen.curveTo((cx + r, 580), (cx + r * 0.55, 710), (cx, 710))
        pen.curveTo((cx - r * 0.55, 710), (cx - r, 580), (cx - r, 350)); pen.curveTo((cx - r, 120), (cx - r * 0.55, -10), (cx, -10)); pen.closePath()
        ri = r - t
        pen.moveTo((cx, -10 + t)); pen.curveTo((cx - ri * 0.55, -10 + t), (cx - ri, 120), (cx - ri, 350)); pen.curveTo((cx - ri, 580), (cx - ri * 0.55, 710 - t), (cx, 710 - t))
        pen.curveTo((cx + ri * 0.55, 710 - t), (cx + ri, 580), (cx + ri, 350)); pen.curveTo((cx + ri, 120), (cx + ri * 0.55, -10 + t), (cx, -10 + t)); pen.closePath()
    gs.writeGlyph('O', SimpleNamespace(width=W, unicodes=[0x4F]), seg(O))
    def q(pen):
        pen.moveTo((40, 0)); pen.lineTo((40 + wt, 0)); pen.qCurveTo((300, 120), (420, 300 + wt), (300, 480), (40 + wt, 520)); pen.lineTo((40, 520)); pen.closePath()
    gs.writeGlyph('q', SimpleNamespace(width=500, unicodes=[0x71]), seg(q))
    gs.writeGlyph('.notdef', SimpleNamespace(width=500), seg(lambda pen: rect(pen, 40, 0, 460, 700)))
    gs.writeGlyph('Hdup', SimpleNamespace(width=W + 100), seg(lambda pen: pen.addComponent('H', (1, 0, 0, 1, 50, 0))))
    gs.writeGlyph('Hflip', SimpleNamespace(width=W), seg(lambda pen: pen.addComponent('H', (-1, 0, 0, 1, W, 0))))
    def Hmix(pen):
        rect(pen, 0, -200, W, -150)
        pen.addComponent('H', (1, 0, 0, 1, 0, 0))
    gs.writeGlyph('Hmix', SimpleNamespace(width=W), seg(Hmix))
    gs.writeGlyph('Hsmall', SimpleNamespace(width=W // 2), seg(lambda pen: pen.addComponent('H', (0.5, 0, 0, 0.5, 0, 0))))
    gs.writeGlyph('skipme', SimpleNamespace(width=300), seg(lambda pen: rect(pen, 50, 600, 250, 700)))
    def Hskip(pen):
        pen.addComponent('H', (1, 0, 0, 1, 0, 0)); pen.addComponent('skipme', (1, 0, 0, 1, 100, 100))
    gs.writeGlyph('Hskip', SimpleNamespace(width=W), seg(Hskip))
    gs.writeGlyph('space', SimpleNamespace(width=250 + wt // 4, unicodes=[0x20]), seg(lambda pen: None))
    gs.writeGlyph('smile', SimpleNamespace(width=W, unicodes=[0x1F600]), seg(lambda pen: rect(pen, 100, 100, W - 100, 100 + wt)))
    gs.writeContents()
    w.writeLayerContents(['public.default'])
    w.writeGroups({'public.kern1.H': ['H', 'Hdup'], 'public.kern2.O': ['O', 'q']})
    w.writeKerning({
        ('public.kern1.H', 'public.kern2.O'): -50 * k, ('public.kern1.H', 'space'): 10 * k,  # group-group, group-glyph
        ('H', 'public.kern2.O'): -20 * k, ('H', 'O'): 0,                                     # glyph-group exception, glyph-glyph zero
        ('O', 'H'): -15 * k, ('O', 'q'): 5,                                                   # glyph-glyph
    })
    w.close()

# name, (wght design, wdth design), stem, width factor, kerning scale
MASTERS = [('Regular', 80, 100, 80, 1.0, 1), ('SemiBold', 140, 100, 130, 1.03, 2), ('Black', 200, 100, 200, 1.08, 3),
           ('Condensed', 80, 75, 70, 0.8, 1), ('BlackCondensed', 200, 75, 170, 0.86, 2)]
for name, _, _, wt, wd, k in MASTERS:
    make(name, wt, wd, k)

ds = DesignSpaceDocument()
a = AxisDescriptor(); a.tag = 'wght'; a.name = 'Weight'; a.minimum = 100; a.maximum = 900; a.default = 400
a.map = [(100, 40), (400, 80), (600, 140), (900, 200)]; ds.addAxis(a)
b = AxisDescriptor(); b.tag = 'wdth'; b.name = 'Width'; b.minimum = 75; b.maximum = 100; b.default = 100; ds.addAxis(b)
for name, wg, wdv, *_ in MASTERS:
    s = SourceDescriptor(); s.filename = f'Exp-{name}.ufo'; s.name = f'master.{name}'; s.styleName = name; s.familyName = 'Exp'
    s.location = {'Weight': wg, 'Width': wdv}; ds.addSource(s)
# Medium: user coordinates (wght 500 -> design 110). Bold SemiCondensed: design coordinates. Heavy: user, mixed.
ds.addInstanceDescriptor(styleName='Medium', familyName='Exp', userLocation={'Weight': 500, 'Width': 100})
ds.addInstanceDescriptor(styleName='Bold SemiCondensed', familyName='Exp', designLocation={'Weight': 160, 'Width': 85})
ds.addInstanceDescriptor(styleName='Heavy Condensed', familyName='Exp', userLocation={'Weight': 800, 'Width': 75})
# fontmake reads public.skipExportGlyphs from the designspace lib when it builds from a designspace.
ds.lib['public.skipExportGlyphs'] = ['skipme']
ds.write(f'{root}/Exp.designspace')

# ---- what fontmake makes of it ----
def pair_value(font, left, right):
    """The x advance the font's kern feature gives a pair: the sum over its lookups of the first
    PairPos subtable that applies (format 1: the pair is listed; format 2: the first glyph is covered)."""
    gpos = font.get('GPOS')
    if not gpos: return 0
    t = gpos.table
    idx = sorted({i for fr in t.FeatureList.FeatureRecord if fr.FeatureTag == 'kern' for i in fr.Feature.LookupListIndex})
    total = 0
    for li in idx:
        for st in t.LookupList.Lookup[li].SubTable:
            if getattr(st, 'ExtSubTable', None) is not None: st = st.ExtSubTable
            cov = st.Coverage.glyphs
            if left not in cov: continue
            if st.Format == 1:
                rec = next((r for r in st.PairSet[cov.index(left)].PairValueRecord if r.SecondGlyph == right), None)
                if rec is None: continue
                total += getattr(rec.Value1, 'XAdvance', 0) or 0
                break
            c1 = st.ClassDef1.classDefs.get(left, 0) if st.ClassDef1 else 0
            c2 = st.ClassDef2.classDefs.get(right, 0) if st.ClassDef2 else 0
            total += getattr(st.Class1Record[c1].Class2Record[c2].Value1, 'XAdvance', 0) or 0
            break
    return total

def describe(path):
    f = TTFont(path)
    gs = f.getGlyphSet()
    glyphs = {}
    for g in f.getGlyphOrder():
        ap = AreaPen(gs); gs[g].draw(ap)
        bp = BoundsPen(gs); gs[g].draw(bp)
        adv, lsb = f['hmtx'][g]
        glyphs[g] = {'advance': adv, 'lsb': lsb, 'area': round(ap.value, 1), 'bounds': [round(v, 2) for v in bp.bounds] if bp.bounds else None}
    names = {str(i): f['name'].getDebugName(i) for i in (1, 2, 4, 6, 16, 17) if f['name'].getDebugName(i)}
    os2, hhea, head, post = f['OS/2'], f['hhea'], f['head'], f['post']
    order = f.getGlyphOrder()
    kern = {}
    for l in order:
        for r in order:
            v = pair_value(f, l, r)
            if v: kern[f'{l} {r}'] = v
    return {
        'glyphOrder': order, 'glyphs': glyphs, 'cmap': {str(k): v for k, v in sorted(f.getBestCmap().items())}, 'names': names, 'kerning': kern,
        'os2': {k: getattr(os2, k) for k in ('usWeightClass', 'usWidthClass', 'fsSelection', 'sTypoAscender', 'sTypoDescender', 'sTypoLineGap', 'usWinAscent', 'usWinDescent', 'sxHeight', 'sCapHeight', 'achVendID', 'fsType', 'ulUnicodeRange1', 'ulUnicodeRange2', 'ulCodePageRange1', 'xAvgCharWidth', 'yStrikeoutSize', 'yStrikeoutPosition')},
        'hhea': {k: getattr(hhea, k) for k in ('ascent', 'descent', 'lineGap', 'advanceWidthMax', 'minLeftSideBearing', 'minRightSideBearing', 'xMaxExtent')},
        'head': {k: getattr(head, k) for k in ('unitsPerEm', 'macStyle', 'flags', 'fontRevision', 'xMin', 'yMin', 'xMax', 'yMax')},
        'post': {k: getattr(post, k) for k in ('italicAngle', 'underlinePosition', 'underlineThickness')},
    }

out = {}
with tempfile.TemporaryDirectory() as tmp:
    for fmt in ('otf', 'ttf'):
        subprocess.run(['fontmake', '-m', f'{root}/Exp.designspace', '-o', fmt, '-i', '--overlaps-backend', 'pathops', '--output-dir', f'{tmp}/i-{fmt}'], check=True, capture_output=True)
        subprocess.run(['fontmake', '-m', f'{root}/Exp.designspace', '-o', fmt, '--overlaps-backend', 'pathops', '--output-dir', f'{tmp}/m-{fmt}'], check=True, capture_output=True)
        for p in sorted(glob.glob(f'{tmp}/?-{fmt}/*.{fmt}')):
            out[os.path.basename(p)] = describe(p)
out = {'_': 'Generated by scripts/make-export-fixture.py from fontmake %s; do not edit.' % subprocess.run(['fontmake', '--version'], capture_output=True, text=True).stdout.strip(), **out}
with open(f'{root}/expected.json', 'w') as fh:
    json.dump(out, fh, indent=1, sort_keys=True)
print('wrote', len(out) - 1, 'fonts')
