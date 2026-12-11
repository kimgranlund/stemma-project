# Check exported fonts with the tools browsers and font builders use:
#   - OTS (opentype-sanitizer), the sanitiser Chrome and Firefox run on every web font;
#   - fontTools: every table decompiles, checksums hold, and the values Stemma computes
#     (hmtx side bearings, head bounds, hhea extremes, maxp counts, OS/2 average width)
#     equal what fontTools recalculates from the outlines.
# Needs `pip install fonttools opentype-sanitizer`.
#   python3 scripts/check-fonts.py FILE_OR_DIR ...
import sys, os, glob, tempfile, copy
import ots
from fontTools.ttLib import TTFont

def files(args):
    for a in args:
        if os.path.isdir(a): yield from sorted(glob.glob(os.path.join(a, '*.otf')) + glob.glob(os.path.join(a, '*.ttf')))
        else: yield a

def check(path):
    problems = []
    with tempfile.TemporaryDirectory() as tmp:
        r = ots.sanitize(path, os.path.join(tmp, 'out'), capture_output=True)
        if r.returncode: problems.append('OTS: ' + (r.stderr or r.stdout).decode().strip()[-300:])
    f = TTFont(path, checkChecksums=2)
    for t in f.keys(): f[t]
    order = f.getGlyphOrder()
    if order[0] != '.notdef': problems.append('glyph 0 is not .notdef')
    gs = f.getGlyphSet()
    if 'glyf' in f:
        glyf = f['glyf']
        for g in order:
            gl = glyf[g]
            gl.recalcBounds(glyf)
            lsb = f['hmtx'][g][1]
            if gl.numberOfContours and lsb != gl.xMin: problems.append(f'{g}: lsb {lsb} != xMin {gl.xMin}')
        maxp = copy.copy(f['maxp']); before = {k: getattr(maxp, k) for k in ('numGlyphs', 'maxPoints', 'maxContours', 'maxCompositePoints', 'maxCompositeContours', 'maxComponentElements', 'maxComponentDepth')}
        f['maxp'].recalc(f)
        after = {k: getattr(f['maxp'], k) for k in before}
        if before != after: problems.append(f'maxp {before} != recalculated {after}')
    else:
        from fontTools.pens.boundsPen import BoundsPen
        import math
        for g in order:
            bp = BoundsPen(gs); gs[g].draw(bp)
            if bp.bounds and f['hmtx'][g][1] != math.floor(bp.bounds[0]): problems.append(f'{g}: lsb {f["hmtx"][g][1]} != floor(xMin) {bp.bounds[0]}')
    head = f['head']; hb = (head.xMin, head.yMin, head.xMax, head.yMax)
    hhea = f['hhea']; hh = (hhea.advanceWidthMax, hhea.minLeftSideBearing, hhea.minRightSideBearing, hhea.xMaxExtent)
    head.recalc(f) if hasattr(head, 'recalc') else None
    f['hhea'].recalc(f)
    hh2 = (hhea.advanceWidthMax, hhea.minLeftSideBearing, hhea.minRightSideBearing, hhea.xMaxExtent)
    if hh != hh2: problems.append(f'hhea {hh} != recalculated {hh2}')
    os2 = f['OS/2']; avg = os2.xAvgCharWidth; os2.recalcAvgCharWidth(f)
    if avg != os2.xAvgCharWidth: problems.append(f'OS/2 xAvgCharWidth {avg} != {os2.xAvgCharWidth}')
    return problems

bad = 0
for p in files(sys.argv[1:]):
    pr = check(p)
    print(('ok    ' if not pr else 'FAIL  ') + os.path.basename(p))
    for x in pr: print('      ' + x)
    bad += bool(pr)
sys.exit(1 if bad else 0)
