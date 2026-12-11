# Regenerates test/fixtures/prototype: JSON snapshots of the knowledge in kimgranlund/stemma-prototype
# that this repo tests against. Tests read only the JSON; neither Python nor the prototype is needed to run them.
#
#   python3 scripts/export-prototype-fixtures.py ../stemma-prototype
#
# Writes:
#   operations.json      operation concepts: id, prefLabel, definition, contract
#   kb-ids.json          every concept id in the prototype's ontology schemes (for kb link checks)
#   geom-reference.json  fixed inputs and the outputs of tools/svg/geom.py on them
#   detectors.json       contours and the outputs of geom.counters and geom.stems on them
#
# Every file is stamped with the prototype commit and its commit date, never today's date, so re-running on
# the same commit gives byte-identical files. The script refuses a prototype tree with uncommitted changes.
# Coordinates are font units with y up. The prototype's editor letters run outer contours clockwise; ours run
# them counterclockwise, so tests compare areas by absolute value where the letters are used.
import json, math, os, subprocess, sys

if len(sys.argv) != 2:
    sys.exit('usage: python3 scripts/export-prototype-fixtures.py PATH_TO_STEMMA_PROTOTYPE')
KB = os.path.abspath(sys.argv[1])
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'test', 'fixtures', 'prototype')

def git(*args):
    return subprocess.check_output(['git', '-C', KB, *args], text=True).strip()

if git('status', '--porcelain'):
    sys.exit('the prototype checkout has uncommitted changes; commit or stash them first')
COMMIT, DATE = git('log', '-1', '--format=%H %cI').split()
STAMP = {'repository': 'kimgranlund/stemma-prototype', 'commit': COMMIT, 'commitDate': DATE,
         'generator': 'scripts/export-prototype-fixtures.py'}

sys.path.insert(0, os.path.join(KB, 'tools', 'svg'))
import geom  # noqa: E402

def r(v):
    """Round floats to 12 significant digits so output is stable across platforms."""
    if isinstance(v, float):
        return float('%.12g' % v)
    if isinstance(v, (list, tuple)):
        return [r(x) for x in v]
    if isinstance(v, dict):
        return {k: r(x) for k, x in v.items()}
    return v

def write(name, data):
    os.makedirs(OUT, exist_ok=True)
    with open(os.path.join(OUT, name), 'w', encoding='utf-8') as f:
        json.dump(r({'source': STAMP, **data}), f, indent=1, sort_keys=True, ensure_ascii=False)
        f.write('\n')

def scheme(name):
    with open(os.path.join(KB, 'ontology', 'schemes', name + '.json'), encoding='utf-8') as f:
        return json.load(f)

# ---------------------------------------------------------------- ontology

ops = scheme('operation')
write('operations.json', {'operations': [
    {k: c[k] for k in ('id', 'prefLabel', 'definition', 'contract') if k in c} for c in ops['concepts']]})

ids = {}
for fn in sorted(os.listdir(os.path.join(KB, 'ontology', 'schemes'))):
    if fn.endswith('.json'):
        s = scheme(fn[:-5])
        ids[fn[:-5]] = sorted(c['id'] for c in s['concepts'])
write('kb-ids.json', {'schemes': ids})

# ---------------------------------------------------------------- geometry reference values

CUBICS = {
    'quarter-circle': geom.arc_quarter((0, 0), 100, 0),
    'line': geom.line_cubic((0, 0), (90, 30)),
    'hump': ((0, 0), (100, 0), (100, 100), (0, 100)),
    'double-root': ((0, 0), (10, 1), (20, 0), (30, 1)),
    's-curve': ((0, 0), (60, 120), (140, -20), (200, 100)),
    's-curve-skew': ((0, 0), (80, 120), (120, -40), (200, 100)),
    'asymmetric': ((0, 0), (30, 80), (150, 100), (200, 40)),
    'bowl': ((100, 0), (155, 0), (200, 45), (200, 100)),
}
TS = [0.0, 0.25, 0.5, 0.75, 1.0]

def guard(f, *a):
    try:
        return f(*a)
    except ValueError:
        return None

cubics = []
for name, c in CUBICS.items():
    left, right = geom.split_cubic(c, 0.3)
    cubics.append({
        'name': name, 'points': c,
        'at': [{'t': t, 'point': geom.cubic_point(c, t), 'd1': geom.cubic_d1(c, t), 'd2': geom.cubic_d2(c, t),
                'curvature': guard(geom.curvature, c, t)} for t in TS],
        'endpointCurvature': [guard(geom.endpoint_curvature, c, 0), guard(geom.endpoint_curvature, c, 1)],
        'extrema': geom.cubic_extrema(c),
        'split': {'t': 0.3, 'left': left, 'right': right},
        'arcLength': geom.arc_length(c, 4096),
        'tunniPoint': geom.tunni_point(c),
        'handleTensions': geom.handle_tensions(c),
    })

def poly(pts):
    return [(pts[i], pts[(i + 1) % len(pts)]) for i in range(len(pts))]

def rect(x0, y0, x1, y1, ccw=True):
    pts = [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]
    return poly(pts if ccw else list(reversed(pts)))

def circle(cx, cy, rad, ccw=True):
    c = [geom.arc_quarter((cx, cy), rad, a) for a in (0, 90, 180, 270)]
    return c if ccw else [tuple(reversed(s)) for s in reversed(c)]

CONTOURS = {
    'square-ccw': rect(0, 0, 100, 100),
    'square-cw': rect(0, 0, 100, 100, ccw=False),
    'circle-ccw': circle(0, 0, 100),
    'lens-cw': [((0, 0), (30, 40), (70, 40), (100, 0)), ((100, 0), (70, -40), (30, -40), (0, 0))],
    'bump': [((0, 0), (200, 0)), ((200, 0), (200, 150), (0, 150), (0, 0))],
}
contours = [{'name': n, 'segments': c, 'signedArea': geom.signed_area(c),
             'direction': geom.contour_direction(c, y_up=True), 'bounds': geom.bounds([[geom._as_cubic(s) for s in c]])}
            for n, c in CONTOURS.items()]

def cub(name):
    return CUBICS[name]

joins = []
for a, b in [((cub('line')), geom.line_cubic((90, 30), (180, 60))),
             (geom.arc_quarter((0, 0), 100, 0), geom.arc_quarter((0, 0), 100, 90)),
             (((0, 0), (50, 0), (100, 0), (100, 0.0)), ((100, 0), (150, 0), (200, 50), (200, 100))),
             (geom.line_cubic((0, 0), (100, 0)), ((100, 0), (100, 50), (150, 100), (200, 100)))]:
    joins.append({'a': a, 'b': b, 'continuity': geom.join_continuity(a, b)})

winding = []
for name, c, q in [('square-inside', rect(0, 0, 100, 100), (50, 50)), ('square-outside', rect(0, 0, 100, 100), (150, 50)),
                   ('square-cw-inside', rect(0, 0, 100, 100, ccw=False), (50, 50)),
                   ('circle-inside-curve', circle(0, 0, 100), (70.0, 70.0)), ('circle-outside', circle(0, 0, 100), (72.0, 72.0))]:
    winding.append({'name': name, 'segments': c, 'point': q, 'winding': geom.winding_number(c, q)})

write('geom-reference.json', {
    'note': 'Outputs of geom.py on fixed inputs. Points are [x, y] in font units, y up. A null curvature means geom.py '
            'raises (zero speed); a null tunniPoint means the handle lines are parallel.',
    'cubics': cubics, 'contours': contours, 'joins': joins, 'winding': winding,
})

# ---------------------------------------------------------------- anatomy detectors

def letters():
    with open(os.path.join(KB, 'editor', 'glyphs', 'glyphs.json'), encoding='utf-8') as f:
        g = json.load(f)
    out = {}
    for name, glyph in g['glyphs'].items():
        out['letter-' + name] = [[tuple(map(tuple, s['points'])) for s in c['segments']] for c in glyph['contours']]
    return out

H = [poly([(50, 0), (130, 0), (130, 300), (370, 300), (370, 0), (450, 0), (450, 700), (370, 700),
           (370, 360), (130, 360), (130, 700), (50, 700)])]
t12 = 700 * math.tan(math.radians(12))
SHAPES = {
    'H': H,
    'o': [circle(0, 0, 300), circle(0, 0, 200, ccw=False)],
    'o-with-filled-inside': [circle(0, 0, 300), circle(0, 0, 250, ccw=False), rect(-50, -50, 50, 50)],
    'o-same-direction': [circle(0, 0, 300), circle(0, 0, 200)],
    'open-contour': [circle(0, 0, 300), [((0, 0), (10, 10)), ((10, 10), (20, 0))]],
    'zero-area': [circle(0, 0, 300), [((0, 0), (10, 0)), ((10, 0), (0, 0))]],
    'split-side': [poly([(0, 0), (80, 0), (80, 700), (0, 700), (0, 350)])],
    'italic-12': [poly([(0, 0), (80, 0), (80 + t12, 700), (t12, 700)])],
    'unfilled-gap': [poly([(50, 0), (130, 0), (130, 700), (50, 700)]), rect(200, 0, 280, 700)],
    'L': [poly([(0, 0), (400, 0), (400, 80), (80, 80), (80, 700), (0, 700)])],
    'T': [poly([(210, 0), (290, 0), (290, 620), (500, 620), (500, 700), (0, 700), (0, 620), (210, 620)])],
}
SHAPES.update(letters())

RUNS = [{}, {'horizontal': True}]
cases = []
for name, cs in SHAPES.items():
    found, reports = geom.counters(cs)
    runs = [{'options': o, 'stems': geom.stems(cs, **o)} for o in RUNS]
    if name == 'italic-12':
        runs.append({'options': {'italic_angle': 12}, 'stems': geom.stems(cs, italic_angle=12)})
    cases.append({'name': name, 'contours': cs, 'counters': {'found': found, 'reports': reports}, 'stems': runs})

write('detectors.json', {
    'note': 'geom.counters and geom.stems (prototype docs/guides/anatomy-detectors.md) on fixed shapes. Contour and '
            'side references are indices into contours; italic_angle uses geom.py\'s sign (positive leans right), '
            'the opposite of UFO italicAngle.',
    'cases': cases,
})
print('wrote', OUT, 'from', COMMIT[:7], DATE)
