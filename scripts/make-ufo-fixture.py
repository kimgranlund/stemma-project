# Regenerates test/fixtures/external: two UFO 3 masters and a designspace written by
# fontTools, with components, anchors, guidelines, a qcurve, a background layer,
# an axis map, an instance and unknown lib keys. Needs `pip install fonttools`.
# Run from the repository root: python3 scripts/make-ufo-fixture.py
import os, shutil
from fontTools.ufoLib import UFOWriter
from fontTools.designspaceLib import DesignSpaceDocument, AxisDescriptor, SourceDescriptor
from types import SimpleNamespace
from fontTools.pens.pointPen import SegmentToPointPen
def seg(f):
    def g(pp):
        p = SegmentToPointPen(pp); f(p)
    return g
root = 'test/fixtures/external'
shutil.rmtree(root, ignore_errors=True); os.makedirs(root)
def make(name, wght, d):
    path = f'{root}/Ext-{name}.ufo'
    w = UFOWriter(path, formatVersion=3)
    info = SimpleNamespace(familyName='Ext', styleName=name, unitsPerEm=1000, ascender=750, descender=-250, xHeight=500, capHeight=700, openTypeOS2WeightClass=wght, copyright='Test fixture')
    w.writeInfo(info)
    w.writeLib({'public.glyphOrder': ['a', 'A', 'acomb', 'q'], 'org.example.tool': {'keep': True}})
    gs = w.getGlyphSet()
    def draw_a(pen):
        pen.moveTo((100, 0)); pen.lineTo((200 + d, 0)); pen.curveTo((250 + d, 100), (250 + d, 200), (200 + d, 300)); pen.lineTo((100, 300)); pen.closePath()
        pen.moveTo((50, 400)); pen.lineTo((60, 420)); pen.endPath()
    gs.writeGlyph('a', SimpleNamespace(width=500 + d, unicodes=[0x61], anchors=[{'name': 'top', 'x': 250, 'y': 500}], guidelines=[{'x': 10, 'name': 'g'}], lib={'org.example.glyph': 7}), seg(draw_a))
    def draw_A(pen):
        pen.moveTo((0, 0)); pen.lineTo((600, 0)); pen.lineTo((300, 700)); pen.closePath()
    gs.writeGlyph('A', SimpleNamespace(width=600, unicodes=[0x41]), seg(draw_A))
    def draw_comb(pen):
        pen.addComponent('a', (1, 0, 0, 1, 0, 0)); pen.addComponent('A', (1, 0, 0, 1, 500, 0))
    gs.writeGlyph('acomb', SimpleNamespace(width=1100), seg(draw_comb))
    def draw_q(pen):
        pen.moveTo((0, 0)); pen.qCurveTo((100, 100), (200, 100), (300, 0)); pen.closePath()
    gs.writeGlyph('q', SimpleNamespace(width=300, unicodes=[0x71]), seg(draw_q))
    gs.writeContents()
    bg = w.getGlyphSet('public.background', defaultLayer=False)
    bg.writeGlyph('a', SimpleNamespace(width=500), seg(lambda pen: (pen.moveTo((0,0)), pen.lineTo((10,10)), pen.lineTo((0,10)), pen.closePath())))
    bg.writeContents()
    w.writeLayerContents(['public.default', 'public.background'])
    w.close()
make('Regular', 400, 0)
make('Bold', 700, 40)
ds = DesignSpaceDocument()
a = AxisDescriptor(); a.tag='wght'; a.name='Weight'; a.minimum=400; a.maximum=700; a.default=400; a.map=[(400, 80), (700, 150)]; ds.addAxis(a)
for n, v in [('Regular', 80), ('Bold', 150)]:
    s = SourceDescriptor(); s.filename=f'Ext-{n}.ufo'; s.name=f'master.{n}'; s.styleName=n; s.familyName='Ext'; s.location={'Weight': v}; ds.addSource(s)
ds.addInstanceDescriptor(styleName='Medium', familyName='Ext', location={'Weight': 115})
ds.lib['org.example.ds'] = 'x'
ds.write(f'{root}/Ext.designspace')
