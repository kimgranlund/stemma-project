# Writes test/fixtures/export/autohint-expected.json: what fontTools reads in the hinted OTFs
# Stemma builds of the sample font (overshoot zones of 12 units at each line), so the autohint
# tests compare Stemma's charstrings and Private DICT with a decoder that is not Stemma's own.
# For each master: the Private DICT, and for each glyph the charstring up to its first moveto
# (width, stems, ghosts). The same fonts hinted by afdko's otfautohint are listed beside them
# under "otfautohint", for reference only: it uses hint replacement, which Stemma does not yet.
#
# Needs `pip install fonttools afdko` (fontTools 4.69.1, afdko with otfautohint 3.0.0 when
# written, 15 December 2026) and Node 22. Run from the repository root:
#   python3 scripts/make-autohint-fixture.py
import json, os, subprocess, tempfile, glob, shutil
from fontTools.ttLib import TTFont

BUILD = """
import { createSampleFont } from './src/data/sampleFont.js';
import { compileFonts } from './src/export/compile.js';
import { writeFile } from 'node:fs/promises';
const font = createSampleFont();
for (const m of font.masters) m.zones = { baseline: -12, xHeight: 12, capHeight: 12, ascender: 12, descender: -12 };
for (const autohint of [false, true]) {
  const r = await compileFonts(font, { format: 'otf', masters: true, autohint, now: Date.UTC(2026, 11, 15) });
  for (const f of r.fonts) await writeFile(process.argv[1] + '/' + (autohint ? 'hinted-' : 'plain-') + f.fileName, f.bytes);
}
"""

def prefixes(path):
    td = TTFont(path)['CFF '].cff.topDictIndex[0]
    out = {}
    for name in td.CharStrings.keys():
        cs = td.CharStrings[name]
        cs.decompile()
        prog = cs.program
        end = next((i for i, t in enumerate(prog) if isinstance(t, str) and t.endswith('moveto')), len(prog))
        out[name] = [t if isinstance(t, (int, str)) else t.hex() if isinstance(t, bytes) else t for t in prog[:end + 1]]
    return {'private': {k: v for k, v in td.Private.rawDict.items()}, 'glyphs': out}

tmp = tempfile.mkdtemp()
subprocess.run(['node', '--input-type=module', '-e', BUILD, tmp], check=True)
result = {'note': 'Written by scripts/make-autohint-fixture.py: fontTools reading Stemma\'s hinted sample font; otfautohint for reference only.', 'stemma': {}, 'otfautohint': {}}
for path in sorted(glob.glob(os.path.join(tmp, 'hinted-*.otf'))):
    master = path.rsplit('-', 1)[1][:-4]
    result['stemma'][master] = prefixes(path)
    plain = path.replace('hinted-', 'plain-')
    font = TTFont(plain)
    priv = font['CFF '].cff.topDictIndex[0].Private
    for k, v in result['stemma'][master]['private'].items():
        priv.rawDict[k] = v
        setattr(priv, k, v)
    ref = os.path.join(tmp, 'ref.otf')
    font.save(ref)
    subprocess.run(['otfautohint', ref, '-o', ref], check=True, capture_output=True)
    result['otfautohint'][master] = prefixes(ref)['glyphs']
shutil.rmtree(tmp)
with open('test/fixtures/export/autohint-expected.json', 'w') as f:
    json.dump(result, f, indent=1)
    f.write('\n')
