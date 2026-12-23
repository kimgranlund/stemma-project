// What a save loses of a file (src/store/lostItems.js, docs/design/originals.md "What counts as content"): each rule for
// what is no loss beside the nearest case that is one, nothing gone in silence, and no false alarm on the fixtures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createSampleFont } from '../src/data/sampleFont.js';
import { jsonElements } from '../src/formats/jsonElements.js';
import { parseXML } from '../src/formats/xml.js';
import { createMemoryFS } from '../src/store/fs.js';
import { itemsNoPlaceExplains, lostItems } from '../src/store/lostItems.js';
import { saveProject } from '../src/store/project.js';
import { createProjectStore } from '../src/store/store.js';
import { firstSave, losses } from './support/firstSave.js';
import { KINDS, MORE, PLIST, openBroken, richFont } from './support/problemKinds.js';

const FIXTURES = new URL('./fixtures/', import.meta.url);
/** The UFOs and designspace of a folder of fixtures: path -> text. @param {string} name @returns {Map<string, string>} */
const sourcesOf = (name) => new Map(readdirSync(new URL(`${name}/`, FIXTURES), { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
  .map((e) => join(e.parentPath, e.name)).filter((p) => /\.ufo\/|\.designspace$/.test(p)).map((p) => [p.slice(p.indexOf(`/${name}/`) + name.length + 2), readFileSync(p, 'utf8')]));
/** Lost items as lines. @param {string} path @param {string | Uint8Array} before @param {string | Uint8Array | null} after */
const lost = (path, before, after) => lostItems(path, before, after).map(({ at, was }) => at.join(' ') + (was === undefined ? '' : `=${was}`));

const GLIF = `<?xml version="1.0" encoding="UTF-8"?>
<glyph name="A" format="2">
  <advance width="600" height="10.5"/>
  <unicode hex="0041"/>
  <unicode hex="0391"/>
  <note>One  two</note>
  <guideline x="10" y="5" angle="90"/>
  <anchor x="300" y="700" name="top"/>
  <anchor x="300" y="0" name="bottom"/>
  <outline>
    <contour identifier="p1">
      <point x="0" y="0" type="line" identifier="n2"/>
      <point x="100" y="0" type="line" smooth="yes" name="k"/>
      <point x="150" y="50"/>
      <point x="150" y="90"/>
      <point x="100" y="100.25" type="curve"/>
    </contour>
    <contour>
      <point x="7" y="8" type="move"/>
      <point x="9" y="9" type="line"/>
    </contour>
    <component base="q" xOffset="20"/>
    <component base="r" xScale="0.5"/>
  </outline>
  <lib>
    <dict>
      <key>com.x.list</key><array><integer>1</integer><string>a</string><real>2.5</real></array>
      <key>com.x.data</key><data>AAEC
      Aw==</data>
      <key>com.x.on</key><true/>
      <key>com.stemma.treatments</key><array><dict><key>id</key><string>t1</string><key>type</key><string>treatment:ink-trap</string></dict><dict><key>type</key><string>treatment:x</string></dict></array>
    </dict>
  </lib>
</glyph>
`;
const DESIGNSPACE = `<?xml version="1.0"?>
<designspace format="5.0">
  <axes><axis tag="wght" name="Weight" minimum="300" default="400" maximum="700"><labelname xml:lang="fa-IR">Wazn</labelname><map input="400" output="80"/></axis></axes>
  <sources>
    <source filename="A.ufo" name="a" stylename="A"><location><dimension name="Weight" xvalue="80"/></location></source>
    <source filename="A.ufo" name="b" layer="{100}"><location><dimension name="Weight" xvalue="100"/></location></source>
    <source filename="C.ufo" name="c" stylename="C"><location><dimension name="Weight" xvalue="120"/></location></source>
  </sources>
  <lib><dict><key>k</key><string>v</string></dict></lib>
</designspace>
`;
const INFO = PLIST('<key>ascender</key><integer>750</integer><key>copyright</key><string> Mine </string><key>openTypeOS2Type</key><array><integer>3</integer></array><key>italicAngle</key><real>-12.5</real>');
const JSONS = '{ "id": "x", "n": 5, "on": true, "none": null, "list": [1, { "a": "b" }, []] }';

/** One change of a text; it must change it. @param {string} text @param {string | RegExp} from @param {string} to */
const swap = (text, from, to) => { const now = text.replace(from, to); assert.notEqual(now, text, String(from)); return now; };

/** A glif of one contour. @param {string} format @param {...string} list its points */
const points = (format, ...list) => `<glyph name="A" format="${format}"><outline><contour>${list.join('')}</contour></outline></glyph>`;
const [LINE, OFF, CURVE, QCURVE, MOVE] = ['line', '', 'curve', 'qcurve', 'move'].map((type) => `<point x="1" y="2"${type && ` type="${type}"`}/>`);

/**
 * Each row of the content table: the file on disk, what Stemma writes in its place, and what is lost. The first of a
 * pair loses nothing, the second is the nearest case that does.
 * @type {[string, string, string, string | Uint8Array, string[]][]}
 */
const RULES = [
  ['space between elements', 'a.glif', GLIF, GLIF.replace(/>\s+</g, '><'), []],
  ['space inside a note', 'a.glif', GLIF, swap(GLIF, 'One  two', 'One two'), ['note=One  two']],
  ['space at the ends of a string', 'fontinfo.plist', INFO, swap(INFO, ' Mine ', 'Mine'), ['copyright= Mine ']],
  ['space at the end of a note', 'a.glif', swap(GLIF, 'One  two', 'One '), swap(GLIF, 'One  two', 'One'), ['note=One ']],
  ['a text of nothing that is now one', 'fontinfo.plist', swap(INFO, ' Mine ', ''), INFO, ['copyright=']],
  ['space inside data', 'a.glif', GLIF, swap(GLIF, /AAEC\s+Aw==/, 'AAECAw=='), []],
  ['other data', 'a.glif', GLIF, swap(GLIF, 'Aw==', 'Bw=='), ['lib com.x.data=AAEC\n      Aw==']],
  ['the order of attributes', 'a.glif', GLIF, swap(GLIF, 'x="0" y="0" type="line"', 'type="line" y="0" x="0"'), []],
  ['the order of a dictionary\'s keys', 'fontinfo.plist', INFO, swap(INFO, /(<key>ascender<\/key><integer>750<\/integer>)(.*)(<\/dict>)/, '$2$1$3'), []],
  ['the order of elements of different kinds', 'a.glif', GLIF, swap(GLIF, /(\s*<note>.*<\/note>)([\s\S]*)(<\/glyph>)/, '$2$1$3'), []],
  ['the order of anchors', 'a.glif', GLIF, swap(GLIF, /(<anchor.*top"\/>)\s*(<anchor.*bottom"\/>)/, '$2$1'), ['anchor place 1 x=300', 'anchor place 1 y=700', 'anchor place 1 name=top']],
  ['the order of code points', 'a.glif', GLIF, swap(GLIF, /(<unicode hex="0041"\/>)\s*(<unicode hex="0391"\/>)/, '$2$1'), ['unicode place 1 hex=0041']],
  ['the order of a list, whose values are of different types', 'a.glif', GLIF, swap(GLIF, '<integer>1</integer><string>a</string>', '<string>a</string><integer>1</integer>'), ['lib com.x.list place 1=1']],
  ['a list with more in it, in the same order', 'a.glif', GLIF, swap(GLIF, '<string>a</string>', '<string>z</string><string>a</string><string>y</string>'), []],
  ['off-curve points at the start of a closed contour, moved to its end', 'a.glif', swap(GLIF, /(<point x="0" y="0"[\s\S]*?)(<point x="150" y="50"\/>\s*<point x="150" y="90"\/>)(\s*<point x="100" y="100.25" type="curve"\/>)/, '$2$3$1'), swap(GLIF, /(<point x="0" y="0"[\s\S]*?)(<point x="150" y="50"\/>\s*<point x="150" y="90"\/>)(\s*<point x="100" y="100.25" type="curve"\/>)/, '$3$1$2'), []],
  ['another on-curve point as the start', 'a.glif', GLIF, swap(GLIF, /(<point x="0" y="0"[^>]*\/>)([\s\S]*?)(<\/contour>)/, '$2$1$3'), ['point id n2 x=0', 'point id n2 y=0', 'point id n2 type=line']],
  ['a number spelled another way', 'a.glif', swap(swap(GLIF, 'width="600"', 'width="6e2"'), 'x="100"', 'x="+100.0"'), GLIF, []],
  ['another number', 'a.glif', swap(GLIF, 'width="600"', 'width="601"'), GLIF, ['advance width=601']],
  ['a whole number written as a real', 'fontinfo.plist', swap(INFO, '<integer>750</integer>', '<real>750.0</real>'), INFO, []],
  ['a number written as a string', 'fontinfo.plist', INFO, swap(INFO, '<integer>750</integer>', '<string>750</string>'), ['ascender=750']],
  ['text that is no number', 'a.glif', swap(GLIF, 'width="600"', 'width="6OO"'), GLIF, ['advance width=6OO']],
  ['a number inside a string', 'fontinfo.plist', swap(INFO, ' Mine ', '600.0'), swap(INFO, ' Mine ', '600'), ['copyright=600.0']],
  ['a difference below the sixth decimal', 'kerning.plist', PLIST('<key>A</key><dict><key>V</key><real>-3.6540725000000016</real></dict>'), PLIST('<key>A</key><dict><key>V</key><real>-3.6540725</real></dict>'), []],
  ['a coordinate rounded to the sixth decimal', 'a.glif', swap(GLIF, '100.25', '100.2500005'), swap(GLIF, '100.25', '100.250001'), []],
  ['a difference in the sixth decimal', 'a.glif', swap(GLIF, '100.25', '100.250001'), GLIF, ['point place 5 y=100.250001']],
  ['a whole number past 2^53, spelled another way', 'lib.plist', PLIST('<key>k</key><integer>+9007199254740993</integer>'), PLIST('<key>k</key><integer>9007199254740993</integer>'), []],
  ['a whole number past 2^53 that reading changed', 'lib.plist', PLIST('<key>k</key><integer>9007199254740993</integer>'), PLIST('<key>k</key><integer>9007199254740992</integer>'), ['k=9007199254740993']],
  ['the zeros and case of a code point', 'a.glif', swap(swap(GLIF, 'hex="0041"', 'hex="41"'), 'hex="0391"', 'hex="1f600"'), swap(GLIF, 'hex="0391"', 'hex="1F600"'), []],
  ['another code point', 'a.glif', swap(GLIF, 'hex="0041"', 'hex="0410"'), GLIF, ['unicode place 1 hex=0410']],
  ['an entity or CDATA for the same characters', 'a.glif', swap(GLIF, 'One  two', '<![CDATA[A&B]]> &#65;'), swap(GLIF, 'One  two', 'A&amp;B A'), []],
  ['a key written twice with one value', 'lib.plist', PLIST('<key>k</key><integer>1</integer><key>k</key><integer>1</integer>'), PLIST('<key>k</key><integer>1</integer>'), []],
  ['a key written twice', 'lib.plist', PLIST('<key>k</key><integer>1</integer><key>k</key><integer>2</integer>'), PLIST('<key>k</key><integer>2</integer>'), ['k=1']],
  ['a key written twice in JSON', 'settings/font.json', '{"k":1,"k":2}', '{"k":2}', ['k=1']],
  ['defaults written out in a glif', 'a.glif', swap(swap(swap(GLIF, 'base="q"', 'base="q" xScale="1.0" yOffset="0"'), 'y="50"', 'y="50" type="offcurve" smooth="no"'), 'format="2"', 'format="2" formatMinor="0"'), GLIF, []],
  ['another value than the default', 'a.glif', swap(GLIF, 'y="50"', 'y="50" smooth="yes"'), GLIF, ['point place 3 smooth=yes']],
  ['an advance of nothing', 'a.glif', '<glyph name="A" format="2"><advance width="0" height="0"/><outline/><lib><dict/></lib></glyph>', '<glyph name="A" format="2"/>', []],
  ['an axis that is not hidden', 'a.designspace', swap(DESIGNSPACE, 'tag="wght"', 'tag="wght" hidden="0"'), DESIGNSPACE, []],
  ['an axis that is hidden', 'a.designspace', swap(DESIGNSPACE, 'tag="wght"', 'tag="wght" hidden="1"'), DESIGNSPACE, ['axes axis hidden=1']],
  ['the creator of a UFO, and a minor format of 0', 'a.ufo/metainfo.plist', PLIST('<key>creator</key><string>x</string><key>formatVersion</key><integer>3</integer><key>formatVersionMinor</key><integer>0</integer>'), PLIST('<key>creator</key><string>y</string><key>formatVersion</key><integer>3</integer>'), []],
  ['the format of a UFO', 'a.ufo/metainfo.plist', PLIST('<key>formatVersion</key><integer>2</integer><key>formatVersionMinor</key><integer>1</integer>'), PLIST('<key>formatVersion</key><integer>3</integer>'), ['formatVersion=2', 'formatVersionMinor=1']],
  ['the format of a designspace', 'a.designspace', swap(DESIGNSPACE, 'format="5.0"', 'format="4.1"'), DESIGNSPACE, []],
  ['the creator of something else', 'lib.plist', PLIST('<key>creator</key><string>x</string>'), PLIST(''), ['creator=x']],
  ['the format of the project', 'stemma.json', '{"formatVersion":"1.0"}', '{"formatVersion":"2.0"}', []],
  ['anything else in the project\'s file', 'stemma.json', '{"formatVersion":"1.0","name":"A"}', '{"formatVersion":"2.0","name":"B"}', ['name=A']],
  ['a glif of format 1', 'a.glif', swap(GLIF, 'format="2"', 'format="1"'), GLIF, []],
  ['a glif of format 1 with an anchor as that format has it', 'a.glif', swap(swap(GLIF, 'format="2"', 'format="1"'), '<outline>', '<outline><contour><point x="1" y="2" type="move" name="top"/></contour>'), swap(GLIF, '<outline>', '<outline><contour><point x="1" y="2" type="move" name="top"/></contour>'), ['format=1']],
  ['Stemma\'s own names before format 2', 'a.glif', swap(GLIF, 'treatment:ink-trap', 'inkTrap'), GLIF, []],
  ['the same name where it is not Stemma\'s', 'lib.plist', PLIST('<key>type</key><string>inkTrap</string>'), PLIST('<key>type</key><string>treatment:ink-trap</string>'), ['type=inkTrap']],
  ['treatment defaults by a name before format 2', 'settings/treatments.json', '{"inkTrap":{"depth":4}}', '{"treatment:ink-trap":{"depth":4}}', []],
  ['treatment defaults by both names', 'settings/treatments.json', '{"inkTrap":{"depth":2},"treatment:ink-trap":{"depth":4}}', '{"treatment:ink-trap":{"depth":4}}', ['inkTrap depth=2']],
  ['another value under a key of Stemma\'s', 'a.glif', GLIF, swap(GLIF, '>t1<', '>t2<'), ['lib com.stemma.treatments id t1 id=t1']],
  ['another tool\'s identifier', 'a.glif', swap(GLIF, 'smooth="yes"', 'smooth="yes" identifier="AbC"'), swap(GLIF, 'smooth="yes"', 'smooth="yes" identifier="n3"'), []],
  ['another tool\'s identifier that the file refers to', 'a.glif', swap(swap(GLIF, 'smooth="yes"', 'smooth="yes" identifier="AbC"'), '<key>com.x.on', '<key>public.objectLibs</key><dict><key>AbC</key><dict><key>q</key><integer>1</integer></dict></dict><key>com.x.on'), swap(swap(GLIF, 'smooth="yes"', 'smooth="yes" identifier="n3"'), '<key>com.x.on', '<key>public.objectLibs</key><dict><key>AbC</key><dict><key>q</key><integer>1</integer></dict></dict><key>com.x.on'), ['point place 2 identifier=AbC']],
  ['the source of a layer, after the masters', 'a.designspace', DESIGNSPACE, swap(DESIGNSPACE, /(<source filename="A.ufo" name="b"[\s\S]*?<\/source>)\s*(<source filename="C[\s\S]*?<\/source>)/, '$2$1'), []],
  ['the order of the masters', 'a.designspace', DESIGNSPACE, swap(DESIGNSPACE, /(<source filename="A.ufo" name="a"[\s\S]*?<\/source>)([\s\S]*)(<source filename="C[\s\S]*?<\/source>)/, '$3$2$1'), ['sources source place 1 filename=A.ufo', 'sources source place 1 name=a', 'sources source place 1 stylename=A', 'sources source place 1 location dimension name=Weight', 'sources source place 1 location dimension xvalue=80']],
  ['a master\'s name, by its place in the file', 'a.designspace', DESIGNSPACE, swap(DESIGNSPACE, 'name="c"', 'name="d"'), ['sources source place 3 name=c']],
  ['the order of the axes in a location', 'a.designspace', swap(DESIGNSPACE, '<dimension name="Weight" xvalue="80"/>', '<dimension name="Weight" xvalue="80"/><dimension name="Slant" xvalue="0"/>'), swap(DESIGNSPACE, '<dimension name="Weight" xvalue="80"/>', '<dimension name="Slant" xvalue="0"/><dimension name="Weight" xvalue="80"/>'), []],
  ['another place on an axis', 'a.designspace', DESIGNSPACE, swap(DESIGNSPACE, 'xvalue="80"', 'xvalue="81"'), ['sources source place 1 location dimension xvalue=80']],
  ['a list of instances with none in it', 'a.designspace', swap(DESIGNSPACE, '</sources>', '</sources><instances></instances>'), DESIGNSPACE, []],
  ['no axes', 'a.designspace', '<designspace><axes/><sources/></designspace>', '<designspace><sources/></designspace>', []],
  ['an instance', 'a.designspace', swap(DESIGNSPACE, '</sources>', '</sources><instances><instance stylename="B"/></instances>'), DESIGNSPACE, ['instances instance stylename=B']],
  ['a comment', 'a.glif', swap(GLIF, '<contour>', '<!-- mine --><contour>'), GLIF, ['comment=<!-- mine -->']],
  ['a comment before the first element, in a dictionary and in a list', 'lib.plist', `<!--a-->${PLIST('<!--b--><key>k</key><array><!--c--><true/></array>')}`, PLIST('<key>k</key><array><true/></array>'), ['comment=<!--a-->', 'k comment=<!--c-->', 'comment place 1=<!--b-->']],
  ['an instruction and a doctype of the file\'s own', 'lib.plist', '<?x y?><!DOCTYPE plist [<!ENTITY a "b">]><plist><dict/></plist>', '<?xml version="1.0"?><!DOCTYPE plist SYSTEM "x"><plist><dict/></plist>', ['instruction=<?x y?>', 'doctype=<!DOCTYPE plist [<!ENTITY a "b">]>']],
  ['a contour with more than two off-curve points before a curve, as format 1 allows', 'a.glif', points('1', LINE, OFF, OFF, OFF, CURVE), points('2', LINE, OFF, OFF, OFF, CURVE), ['format=1']],
  ['the same where the contour starts in the middle of it', 'a.glif', points('1', OFF, CURVE, LINE, OFF, OFF), points('2', OFF, CURVE, LINE, OFF, OFF), ['format=1']],
  ['a glif of format 1 with two of them', 'a.glif', points('1', LINE, OFF, OFF, CURVE, OFF, OFF, CURVE), points('2', LINE, OFF, OFF, CURVE, OFF, OFF, CURVE), []],
  ['a glif of format 1 with three before a qcurve', 'a.glif', points('1', LINE, OFF, OFF, OFF, QCURVE), points('2', LINE, OFF, OFF, OFF, QCURVE), []],
  ['a glif of format 1 with a contour of one point that is no anchor', 'a.glif', points('1', LINE), points('2', LINE), []],
  ['a format 1 spelled 1.0', 'a.glif', points('1.0', MOVE), points('2', MOVE), ['format=1.0']],
  ['a format 1 with a space', 'a.glif', points(' 1', MOVE), points('2', MOVE), ['format= 1']],
  ['a glif of a newer format', 'a.glif', points('3', LINE), points('2', LINE), ['format=3']],
  ['a glif whose format is no number', 'a.glif', points('two', LINE), points('2', LINE), ['format=two']],
  ['a designspace of a newer format', 'a.designspace', swap(DESIGNSPACE, 'format="5.0"', 'format="6.0"'), DESIGNSPACE, ['format=6.0']],
  ['a designspace of a newer minor format', 'a.designspace', swap(DESIGNSPACE, 'format="5.0"', 'format="5.10"'), swap(DESIGNSPACE, 'format="5.0"', 'format="5.9"'), ['format=5.10']],
  ['a comment, an instruction and an attribute inside a key', 'lib.plist', PLIST('<key z="1">a<!--mine--><?p q?></key><array><!--b--></array>'), PLIST('<key>a</key><array/>'), ['a key z=1', 'a key comment=<!--mine-->', 'a key instruction=<?p q?>', 'a comment=<!--b-->']],
  ['a comment inside a key that is still there', 'lib.plist', PLIST('<key>a<!--mine-->b</key><true/>'), PLIST('<key>ab<!--mine--></key><true/>'), []],
  ['a comment inside a key that is gone', 'lib.plist', PLIST('<key>a<!--mine--></key><true/>'), PLIST(''), ['a key comment=<!--mine-->', 'a=true']],
  ['a key with no value', 'lib.plist', PLIST('<key>k</key><true/><key>a</key>'), PLIST('<key>k</key><true/>'), ['key place 1=a']],
  ['a comment inside the creator', 'a.ufo/metainfo.plist', `<!--a-->${PLIST('<key>creator<!--b--></key><string>x</string>')}`, `<!--a-->${PLIST('<key>creator</key><string>y</string>')}`, ['creator key comment=<!--b-->']],
  ...[['creator', 'string', 'x', '<key>creator</key><string>y</string>'], ['formatVersionMinor', 'integer', '0', '']].flatMap(([key, type, value, now]) => /** @type {[string, string, string, string, string[]][]} */ ([
    ['an attribute on the key', ' z="1"', '', '', `${key} key z=1`], ['an attribute on the value', '', ' z="2"', '', `${key} z=2`], ['a comment in the value', '', '', '<!--b-->', `${key} comment=<!--b-->`],
  ].map(([what, onKey, onValue, inside, item]) => [`${what} of ${key}`, 'a.ufo/metainfo.plist', PLIST(`<key${onKey}>${key}</key><${type}${onValue}>${value}${inside}</${type}>`), PLIST(now), [item]]))),
  ['a comment that both creators have', 'a.ufo/metainfo.plist', PLIST('<key>creator</key><string>x<!--b--></string>'), PLIST('<key>creator</key><string>y<!--b--></string>'), []],
  ...['0.0', '00'].map((zero) => /** @type {[string, string, string, string, string[]]} */ ([`a minor format of ${zero}`, 'a.ufo/metainfo.plist', PLIST(`<key>formatVersionMinor</key><integer>${zero}</integer>`), PLIST(''), []])),
  ['the creator in a file that starts with a comment', 'a.ufo/metainfo.plist', `<!--a-->${PLIST('<key>creator</key><string>x</string>')}`, `<!--a-->${PLIST('<key>creator</key><string>y</string>')}`, []],
  ['a coordinate that rounding moves by a hair more than half', 'a.glif', swap(GLIF, '100.25', '9.0000635'), swap(GLIF, '100.25', '9.000064'), []],
  ['a note with nothing in it', 'a.glif', swap(GLIF, '<note>One  two</note>', '<note></note>'), swap(GLIF, '<note>One  two</note>', ''), []],
  ['a note that is one empty element', 'a.glif', swap(GLIF, '<note>One  two</note>', '<note/>'), swap(GLIF, '<note>One  two</note>', ''), []],
  ['a note of one space', 'a.glif', swap(GLIF, '<note>One  two</note>', '<note> </note>'), swap(GLIF, '<note>One  two</note>', ''), ['note= ']],
  ...['input', 'output', 'userminimum', 'usermaximum', 'userdefault', 'linkeduservalue'].flatMap((name) => /** @type {[string, string, string, string, string[]][]} */ ([
    [`another spelling of ${name}`, 'a.designspace', `<designspace><axes><x ${name}="400.0"/></axes></designspace>`, `<designspace><axes><x ${name}="400"/></axes></designspace>`, []],
    [`another ${name}`, 'a.designspace', `<designspace><axes><x ${name}="400.0"/></axes></designspace>`, `<designspace><axes><x ${name}="401"/></axes></designspace>`, [`axes x ${name}=400.0`]]])),
  ['a list in a list that has more in it now, beside one that is gone', 'lib.plist', PLIST('<key>k</key><array><array><string>a</string><string>b</string></array><array><string>c</string></array></array>'), PLIST('<key>k</key><array><array><string>n</string></array><array><string>n</string><string>a</string><string>n</string><string>b</string><string>n</string></array></array>'), ['k place 2 place 1=c']],
  ['a contour with nothing in it', 'a.glif', '<glyph><outline><contour/></outline></glyph>', '<glyph/>', ['contour']],
  ['a designspace with no sources', 'a.designspace', '<designspace><sources/></designspace>', '<designspace/>', ['sources']],
  ['a designspace with an empty list of rules', 'a.designspace', '<designspace><rules/></designspace>', '<designspace/>', ['rules']],
  ['a doctype with no declarations', 'lib.plist', '<!DOCTYPE plist SYSTEM "x"><plist><dict/></plist>', '<plist><dict/></plist>', []],
  ['the version of a plist and the XML declaration', 'lib.plist', '<?xml version="1.0" encoding="utf-8"?><plist version="1.1"><dict/></plist>', '<plist version="1.0"><dict/></plist>', []],
  ['a file of a kind that is not compared inside, for one that is no UTF-8', 'a.ufo/features.fea', 'a', Uint8Array.of(255), ['']],
  ['the history, for one that is no UTF-8', 'history/index.jsonl', '{}\n', Uint8Array.of(255), ['']],
  ['a line added to the history', 'history/index.jsonl', '{"a":1}\n', '{"a":1}\n{"b":2}\n', []],
  ['a line of the history changed', 'history/index.jsonl', '{"a":1}\n', '{"a":2}\n', ['']],
  ['a line added to .gitignore', '.gitignore', 'cache/', 'cache/\nvocab/\n', []],
  ['a file of a kind that is not compared inside', 'a.ufo/features.fea', 'a', 'a ', ['']],
];

for (const [what, path, before, after, expected] of RULES) {
  test(`${expected.length ? 'a loss' : 'no loss'}: ${what}`, () => assert.deepEqual(lost(path, before, after), expected));
}

test('a file that is gone loses all it held', () => {
  assert.deepEqual(lost('contents.plist', PLIST('<key>n</key><string>n.glif</string>'), null), ['n=n.glif']);
  assert.deepEqual(lost('a.ufo/data/x.bin', 'x', null), ['']);
  assert.ok(lost('a.glif', GLIF, null).includes('point id n2 x=0'));
});

test('a file that is unreadable or no UTF-8 is lost whole, and one that is the same or empty is not', () => {
  assert.deepEqual(lostItems('proof/builds.json', '{bad', '[]'), [{ at: [] }]);
  assert.deepEqual(lostItems('a.glif', '<glyph', GLIF), [{ at: [] }]);
  // Both read as U+FFFD, so the two would look the same.
  const latin = (/** @type {string} */ note) => Uint8Array.from(`<glyph name="a"><note>${note}</note></glyph>`, (c) => c.charCodeAt(0));
  assert.deepEqual(lostItems('a.glif', latin('\u00e9'), new TextEncoder().encode('<glyph name="a"><note>\ufffd</note></glyph>')), [{ at: [] }]);
  assert.deepEqual(lostItems('a.glif', latin('\u00e9'), latin('\u00e9')), []);
  assert.deepEqual(lostItems('lib.plist', '', PLIST('')), []);
  assert.deepEqual(lost('lib.plist', `${PLIST('')}\nmine`, PLIST('')), ['text=\nmine'], 'text after the last element');
});

test('when Stemma\'s own file cannot be read nothing is known, and it throws', () => {
  assert.throws(() => lostItems('a.glif', GLIF, '<glyph'), /XML/);
  assert.throws(() => lostItems('a.json', '{}', '{bad'), SyntaxError);
});

test('nothing goes in silence: each attribute, text, key and element taken out of a file is lost', () => {
  const quiet = /^ (identifier="(p1|n2)"|format="(2|5\.0)"|version="1\.0"|encoding="UTF-8"|height="0")$/;
  let tried = 0;
  for (const [path, text] of [['a.glif', GLIF], ['a.designspace', DESIGNSPACE], ['fontinfo.plist', INFO]]) {
    for (const m of text.matchAll(/ [\w:]+="[^"]*"/g)) {
      const without = text.slice(0, m.index) + text.slice(m.index + m[0].length), found = lostItems(path, text, without);
      assert.equal(found.length === 0, quiet.test(m[0]), `${path}: ${m[0]}`);
      tried++;
    }
    // A whole element, with a dictionary's key when it has one.
    for (const m of text.matchAll(/(<key>[^<]*<\/key>)?<(\w+)([^<>]*\/>|[^<>/]*>[^<]*<\/\2>)/g)) {
      if (m[2] === 'key') continue;
      const without = text.slice(0, m.index) + text.slice(m.index + m[0].length);
      assert.notDeepEqual(lostItems(path, text, without), [], `${path}: ${m[0]}`);
      tried++;
    }
  }
  const whole = JSON.parse(JSONS);
  for (const k of Object.keys(whole)) { const { [k]: _, ...rest } = whole; assert.notDeepEqual(lostItems('a.json', JSONS, JSON.stringify(rest)), [], k); tried++; }
  for (const list of [[{ a: 'b' }, []], [1, []], [1, { a: 'b' }], [1, {}, []], [1, { a: 'c' }, []]]) { assert.notDeepEqual(lostItems('a.json', JSONS, JSON.stringify({ ...whole, list })), []); tried++; }
  assert.ok(tried > 100, String(tried));
});

test('of a long list only what is gone is named, and an order that changed is a loss', () => {
  const order = (/** @type {string[]} */ names) => PLIST(`<key>public.glyphOrder</key><array>${names.map((n) => `<string>${n}</string>`).join('')}</array>`);
  const names = Array.from({ length: 300 }, (_, i) => `g${i}`);
  assert.deepEqual(lost('lib.plist', order(names), order(names.filter((_, i) => i % 100 !== 7))), ['public.glyphOrder place 8=g7', 'public.glyphOrder place 108=g107', 'public.glyphOrder place 208=g207']);
  assert.equal(lost('lib.plist', order(names), order([...names.slice(1), names[0]])).length, 1);
  const many = Array.from({ length: 65535 }, (_, i) => `g${i}`);
  const fewer = many.filter((_, i) => i % 1000 !== 7);
  /** Those named, without their place. @param {string[]} a @param {string[]} b */
  const gone = (a, b) => lost('lib.plist', order(a), order(b)).map((line) => line.split('=')[1]);
  assert.deepEqual(gone(many, fewer), many.filter((_, i) => i % 1000 === 7));
  const five = many.slice(0, 5000), some = five.filter((_, i) => i % 50 === 7);
  assert.deepEqual(gone(five, five.filter((_, i) => i % 50 !== 7)), some, '100 of 5,000 gone');
  assert.deepEqual(gone(five, five.map((n, i) => (i % 50 === 7 ? `new${i}` : n))), some, '100 of 5,000 replaced');
  const numbers = (/** @type {string[]} */ values) => PLIST(`<key>k</key><array>${values.join('')}</array>`);
  const written = five.map((_, i) => `<real>${i}.0</real>`), again = five.flatMap((_, i) => (i % 50 === 7 ? [] : i % 50 === 20 ? ['<integer>-1</integer>', `<integer>${i}</integer>`] : [`<integer>${i}</integer>`]));
  assert.deepEqual(lostItems('lib.plist', numbers(written), numbers(again)).map(({ was }) => was), five.flatMap((_, i) => (i % 50 === 7 ? [`${i}.0`] : [])), '100 gone, 100 added and all the others spelled another way');
  assert.deepEqual(gone(five, five.flatMap((n, i) => (i % 50 === 7 ? [] : i % 70 === 3 ? ['new', n] : [n]))), some, '100 gone and others added');
  assert.deepEqual(lost('lib.plist', order(fewer), order(many)), [], 'a list with more in it, however long');
});

test('a list that changed in more than 500 places names what is gone or out of its order, and nothing else', () => {
  const list = (/** @type {string[]} */ values) => PLIST(`<key>k</key><array>${values.join('')}</array>`);
  const text = (/** @type {number} */ i) => `<string>g${i}</string>`, dict = (/** @type {number} */ i, more = '') => `<dict><key>a</key><real>${i}.5</real>${more}</dict>`;
  const all = Array.from({ length: 5000 }, (_, i) => i), odd = all.filter((i) => i % 2);
  for (const [what, make] of /** @type {[string, (i: number) => string][]} */ ([['texts', text], ['dictionaries', dict]])) {
    // Every other one is gone, as many new ones are between the rest, and one more is before them all.
    const now = lostItems('lib.plist', list(all.map((i) => make(i))), list([make(9999), ...all.map((i) => make(i % 2 ? i : 10000 + i))].map((t) => t.replaceAll('><', '>\n<'))));
    assert.equal(now.length, all.length - odd.length, what);
    assert.ok(now.every(({ at }) => (Number(at[2]) - 1) % 2 === 0), what);
  }
  // A name that is there again and again keeps its order: the first is taken for the first.
  const mixed = (/** @type {number} */ from) => list(all.slice(0, 600).flatMap((i) => (i % 30 ? [text(from + i)] : [text(from + i), '<string>r</string>'])));
  assert.deepEqual(new Set(lostItems('lib.plist', mixed(0), mixed(10000)).map(({ was }) => was)), new Set(all.slice(0, 600).map((i) => `g${i}`)));
  // A space that is gone is not taken for layout.
  assert.ok(lostItems('lib.plist', list([...all.map((i) => text(i)), '<string> </string>']), list([...odd.map((i) => text(i)), '<string></string>', text(9999)])).some(({ was }) => was === ' '));
  // The second half before the first: one half or the other is out of its order.
  assert.equal(lostItems('lib.plist', list(all.map((i) => text(i))), list([...all.slice(2500), ...all.slice(0, 2500)].map((i) => text(i)))).length, 2500);
  // Only taken out, by more than that, and each that is left has something new in it.
  assert.equal(lostItems('lib.plist', list(all.map((i) => dict(i))), list(odd.map((i) => dict(i, '<key>b</key><true/>')))).length, 2500);
});

test('a place explains what was at it or inside it, and no other loss', () => {
  const items = [{ at: ['advance', 'width'], was: '1e999' }, { at: ['lib', 'k', 'a'], was: '1' }, { at: ['comment'], was: '<!--x-->' }];
  const file = 'sources/A.ufo/glyphs/n.glif';
  /** @param {Partial<import('../src/core/problemIds.js').ProblemPlace>} over @returns {import('../src/core/problemIds.js').ProblemPlace} */
  const place = (over) => ({ kind: 'unread', file, at: ['advance', 'width'], was: '1e999', ...over });
  const left = (/** @type {import('../src/core/problemIds.js').ProblemPlace[]} */ ...places) => itemsNoPlaceExplains(file, items, places).map((i) => i.at[0]);
  assert.deepEqual(left(), ['advance', 'lib', 'comment']);
  assert.deepEqual(left(place({})), ['lib', 'comment']);
  assert.deepEqual(left(place({ was: '5' })), ['advance', 'lib', 'comment'], 'another text at the same place');
  assert.deepEqual(left(place({ file: 'sources/A.ufo/glyphs/o.glif' })), ['advance', 'lib', 'comment'], 'another file');
  assert.deepEqual(left(place({ at: ['lib', 'k'] })), ['advance', 'comment'], 'the entry it was in');
  assert.deepEqual(left(place({ at: [], was: undefined })), [], 'the whole file');
  const line = [{ at: ['n'], was: 'n.glif' }], missing = place({ kind: 'missing', at: ['n'], was: undefined });
  assert.deepEqual(itemsNoPlaceExplains('sources/A.ufo/glyphs/contents.plist', line, [missing]), []);
  assert.deepEqual(itemsNoPlaceExplains('sources/B.ufo/glyphs/contents.plist', line, [missing]), line);
});

for (const folder of ['external', 'export']) {
  test(`the ${folder} fixtures, which fontTools wrote, lose nothing`, async () => {
    const first = await firstSave(sourcesOf(folder));
    assert.ok(first.replaced > 15, 'the save rewrites them');
    assert.deepEqual(first.lost, {});
    const again = await firstSave(first.files);
    assert.deepEqual([again.replaced, again.lost], [0, {}]);
  });
}

test('a project Stemma wrote loses nothing: the sample font, one of every kind of layer, and each Glyphs fixture', async () => {
  for (const font of [createSampleFont(), richFont()]) {
    const fs = createMemoryFS();
    await saveProject(fs, font);
    const { replaced, lost } = await firstSave(fs.files);
    assert.deepEqual([replaced, lost], [0, {}]);
  }
  for (const name of readdirSync(new URL('glyphs/', FIXTURES)).filter((n) => /\.glyphs(package)?$/.test(n))) {
    const fs = createMemoryFS(), store = createProjectStore(fs), at = new URL(`glyphs/${name}`, FIXTURES);
    const inPackage = () => readdirSync(at, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)).map((p) => /** @type {[string, Uint8Array]} */ ([p.slice(p.indexOf(name)), new Uint8Array(readFileSync(p))]));
    const { projectId } = name.endsWith('package') ? await store.importFiles({ files: inPackage() }) : await store.importGlyphs({ bytes: new Uint8Array(readFileSync(at)), fileName: name });
    const start = `projects/${projectId}/`;
    const { replaced, lost } = await firstSave([...fs.files].map(([p, d]) => [p.slice(start.length), d]));
    assert.deepEqual([replaced, lost], [0, {}], name);
  }
});

// A rule for what is no loss must not hide one: the same spellings in a real UFO give the same font.
test('files spelled another way open as the same font, and a save loses nothing of them', async () => {
  const plain = sourcesOf('external'), a = 'Ext-Regular.ufo/glyphs/a.glif', A = 'Ext-Regular.ufo/glyphs/A_.glif', c = 'Ext-Regular.ufo/glyphs/acomb.glif', info = 'Ext-Regular.ufo/fontinfo.plist';
  const spelled = new Map(plain);
  /** @param {string} path @param {(text: string) => string} change */
  const edit = (path, change) => { const was = /** @type {string} */ (spelled.get(path)), now = change(was); assert.notEqual(now, was, path); spelled.set(path, now); };
  for (const p of plain.keys()) if (p.endsWith('.glif')) edit(p, (t) => t.replace(/>\s+</g, '><'));
  edit(A, (t) => t.replace(/x="(\d+)" y="(\d+)" type="line"/g, 'type="line" y="$2.0" x="+$1"'));
  edit(A, (t) => { let i = 0; return t.replace(/<point /g, () => `<point identifier="Pt${i++}x" `); });
  edit(a, (t) => t.replace(/<contour>([\s\S]*?)<\/contour>/, (m, points) => { const all = points.match(/<point[^>]*\/>/g), k = all.findIndex((/** @type {string} */ p) => !/type=/.test(p)); return m.replace(points, [...all.slice(k), ...all.slice(0, k)].join('')); }));
  edit(a, (t) => t.replace(/type="line"/, 'type="line" smooth="no"').replace(/(<point x="\d+" y="\d+")\/>/, '$1 type="offcurve"/>'));
  edit(c, (t) => t.replace(/<component /g, '<component xScale="1.0" yxScale="0" '));
  edit(info, (t) => t.replace(/(<key>ascender<\/key>\s*<integer>750<\/integer>)([\s\S]*)(<\/dict>)/, '$2$1$3'));
  const [one, other] = [await firstSave(plain), await firstSave(spelled)];
  assert.deepEqual(other.lost, one.lost);
  const drawn = (/** @type {any} */ font) => JSON.parse(JSON.stringify([font.masters, Object.entries(font.glyphs).map(([n, g]) => [n, { ...g, id: '' }])]));
  const start = (/** @type {any} */ glyph) => Object.values(glyph.layers).map((/** @type {any} */ l) => l.paths.map((/** @type {any} */ p) => p.points.map(({ x, y, kind }) => [x, y, kind])));
  const [was, now] = [drawn(one.font), drawn(other.font)];
  // Turning a contour changes which point its ids count from, and where a curve's handles stand, but no point.
  assert.deepEqual(now[1].filter(([n]) => n !== 'a'), was[1].filter(([n]) => n !== 'a'));
  assert.deepEqual(start(other.font.glyphs.a).map((l) => l.map((p) => p.toSorted().join())), start(one.font.glyphs.a).map((l) => l.map((p) => p.toSorted().join())));
});

/** What each project of test/support/problemKinds.js loses on its first save, as `file | the problems that say so: what is lost`; one that is not here loses nothing. @type {Record<string, string[]>} */
const FOUND = {
  'a glyph with no file': ['Light glyphs/contents.plist | missing: lost=lost.glif'],
  'a smart layer\'s glyph with no file': [
    'Light layercontents.plist | dropped: place 2 place 1=com.stemma.smart.1; place 2 place 2=glyphs.com.stemma.smart.1',
    'Light glyphs.com.stemma.smart.1/contents.plist | missing: n=n.glif',
  ],
  'a number in a glyph': ['Light glyphs/n.glif | unread: advance width=1e999'],
  'a number in the kerning': ['Light kerning.plist | unread: n o=1e999'],
  'a number in the lib': ['Light lib.plist | unread: x.y=1e999'],
  'a number in the font info': ['Light fontinfo.plist | unread: italicAngle=1e999'],
  'another units per em in a master': ['Bold fontinfo.plist | units-differ: unitsPerEm=2048'],
  'a UFO of format 2': ['Light metainfo.plist | format: formatVersion=2'],
  'an id two glyphs hold': ['Light glyphs/o.glif | repeated-glyph-id: lib com.stemma.glyphId=ULID'],
  'a treatment listed twice': ['settings/treatments.json | listed-twice: inkTrap depth=2'],
  'proof samples that are not JSON': ['proof/samples.json | not-json:'],
  'masters whose nodes differ': ['Light glyphs/o.glif | dropped: point id n2 type=curve'],
  'a component by its id and one with none, and an anchor': ['Light glyphs/nn.glif | unread: anchor id a3 y=; component id c1 xScale=1OO; component place 2 xScale=1OO'],
  'two components with one id': ['Light glyphs/nn.glif | unread: component id c1 xScale=1OO; component place 2 xScale=1OO'],
  'points, a height and a code point': [
    'Light glyphs.wght500/n.glif | dropped: unicode place 1 hex=006E',
    'Light glyphs.com.stemma.smart.1/n.glif | dropped: unicode place 1 hex=006E',
    'Light glyphs/n.glif | unread: advance height=tall; unicode place 1 hex=00G1; point id n2 x=1e999; point place 2 x=1e999; point id n4 x=1e999; point id h5 x=1e999',
    'Medium glyphs/n.glif | dropped: unicode place 1 hex=006E',
    'Bold glyphs/n.glif | dropped: unicode place 1 hex=006E',
  ],
  'treatments and a lib entry in a glyph': ['Light glyphs/n.glif | unread: lib x.y=1e999; lib com.stemma.treatments id t1 id=t1; lib com.stemma.treatments id t1 params depth=1e999; lib com.stemma.treatments place 2 params depth=1e999'],
  'a group': ['Light groups.plist | unread: public.kern1.x place 1=1OO'],
  'units per em no font can have': ['Light fontinfo.plist | unread: unitsPerEm=0'],
  'two masters of other units per em': [
    'Medium fontinfo.plist | units-differ: unitsPerEm=500',
    'Bold fontinfo.plist | units-differ: unitsPerEm=2048',
  ],
  'one file for two glyphs in two masters': [
    'Light glyphs/contents.plist | shared-file: v=v.glif',
    'Light glyphs/v.glif | dropped: name=v',
    'Medium glyphs/o.glif | dropped: unicode place 1 hex=006F',
    'Bold glyphs/contents.plist | shared-file: v=v.glif',
    'Bold glyphs/v.glif | dropped: name=v',
  ],
  'one file for three glyphs': [
    'Light glyphs/contents.plist | shared-file: nn=nn.glif; v=nn.glif',
    'Light glyphs/nn.glif | dropped: name=nn',
    'Medium glyphs/o.glif | dropped: unicode place 1 hex=006F',
    'Medium glyphs/v.glif | dropped: unicode place 1 hex=0076',
    'Bold glyphs/o.glif | dropped: unicode place 1 hex=006F',
    'Bold glyphs/v.glif | dropped: unicode place 1 hex=0076',
  ],
  'a glyph with no id that shares a file in another master only': ['Bold glyphs/contents.plist | shared-file: o=n.glif'],
  'a glyph with another\'s id in its own file that shares a file in another master only': [
    'Light glyphs/o.glif | repeated-glyph-id: lib com.stemma.glyphId=ULID',
    'Bold glyphs/contents.plist | shared-file: o=n.glif',
  ],
  'a glyph with another\'s id whose file a third glyph shares': [
    'Light glyphs/contents.plist | shared-file: v=o.glif',
    'Light glyphs/o.glif | repeated-glyph-id: lib com.stemma.glyphId=ULID',
    'Medium glyphs/v.glif | dropped: unicode place 1 hex=0076',
    'Bold glyphs/v.glif | dropped: unicode place 1 hex=0076',
  ],
  'two glyphs of one file with no id': [
    'Light glyphs/contents.plist | shared-file: o=n.glif',
    'Medium glyphs/o.glif | dropped: unicode place 1 hex=006F',
    'Bold glyphs/o.glif | dropped: unicode place 1 hex=006F',
  ],
  'a glyph only one master has, listed with another\'s file': ['Bold glyphs/contents.plist | shared-file: o=n.glif'],
  'a list and a dictionary for the units per em': [
    'Light fontinfo.plist | unread: unitsPerEm place 1=1OO',
    'Bold fontinfo.plist | unread: unitsPerEm a=1',
  ],
  'an intermediate layer\'s glyph with no file': ['Light glyphs.wght500/contents.plist | missing: o=gone.glif'],
  'a number in a smart layer and in an intermediate one': [
    'Light glyphs.wght500/n.glif | unread: advance width=1e999',
    'Light glyphs.com.stemma.smart.1/n.glif | unread: advance width=1e999',
  ],
  'smart layers of another shape in two masters': [
    'Light glyphs.com.stemma.smart.1/n.glif | dropped: lib com.stemma.case=lower; lib com.stemma.category=Letter; lib com.stemma.glyphAxes place 1 name=Height; lib com.stemma.glyphAxes place 1 min=0; lib com.stemma.glyphAxes place 1 max=100; lib com.stemma.glyphId=ULID; comment=<!-- 1623 -->',
    'Medium glyphs.com.stemma.smart.1/n.glif | dropped: lib com.stemma.case=lower; lib com.stemma.category=Letter; lib com.stemma.glyphAxes place 1 name=Height; lib com.stemma.glyphAxes place 1 min=0; lib com.stemma.glyphAxes place 1 max=100; lib com.stemma.glyphId=ULID; comment=<!-- 0 -->',
  ],
  'two glyphs that list one missing file': ['Light glyphs/contents.plist | missing: o=gone.glif; v=gone.glif'],
  'numbers with no text, a word or only spaces': [
    'Light fontinfo.plist | unread: unitsPerEm=',
    'Light lib.plist | unread: x.a=; x.b=empty; x.c=',
    'Light glyphs/n.glif | unread: lib x.y=',
    'Light kerning.plist | unread: n o=',
  ],
  'a default another program moved off the master a save named': ['sources/StemmaTest.designspace | unread: axes axis default=700; lib com.stemma.designspace defaultMaster=m-light'],
  'a default master that is not there': ['sources/StemmaTest.designspace | unread: lib com.stemma.designspace defaultMaster=m-gone'],
  'the place of an instance that follows a master': ['sources/StemmaTest.designspace | unread: instances instance location dimension xvalue=wide'],
  'an axis with no number for its maximum': ['sources/StemmaTest.designspace | unread: axes axis maximum=7OO'],
  'a master\'s place that is no number': ['sources/StemmaTest.designspace | unread: sources source place 2 location dimension xvalue=7OO'],
  'a designspace as Stemma wrote one with no place for Bold': ['sources/StemmaTest.designspace | unread: axes axis minimum=NaN; axes axis maximum=Infinity; sources source place 3 location dimension xvalue=NaN'],
  'a layer\'s place, and axis limits that are empty or missing': ['sources/StemmaTest.designspace | unread: axes axis maximum=; sources source place 4 location dimension xvalue=5OO'],
  'a glyph that differs in two masters': [
    'Medium glyphs/o.glif | dropped: point id n2 type=curve',
    'Bold glyphs/o.glif | dropped: point id n2 type=curve',
  ],
};

test('each kind of problem: what the first save loses, and which problem says so', async () => {
  /** @type {Record<string, string[]>} */
  const found = {};
  for (const [what, edits, font] of [...KINDS.map(([w, , e]) => /** @type {const} */ ([w, e, createSampleFont])), ...MORE.map(([w, e]) => /** @type {const} */ ([w, e, richFont]))]) {
    const s = await openBroken(edits, font());
    const before = [...s.rootFS.files].filter(([p]) => p.startsWith(s.base));
    if (what !== 'a newer format') await s.run('save');
    const { lost } = losses(before, (p) => s.rootFS.files.get(p), s.opened.problems, s.base);
    for (const p of s.opened.problems) if (p.altered) assert.ok(Object.values(lost).some((l) => p.places?.some((q) => l.split(':')[0].includes(q.kind))), `${what}: ${p.problem}`);
    if (Object.keys(lost).length) found[what] = Object.entries(lost).map(([f, l]) => `${f.replace(/^sources\/StemmaTest-(\w+)\.ufo\//, '$1 ')} | ${l.replace(/\b[0-9A-Z]{26}\b/g, 'ULID').trimEnd()}`);
  }
  assert.deepEqual(found, FOUND);
});

test('the parser keeps what the readers skip only when it is asked to, and JSON its text', () => {
  const text = '<?xml version="1.0"?><!--a--><x><!--b--><y/></x><?p q?>';
  assert.deepEqual(parseXML(text).children.map((/** @type {any} */ c) => c.name), ['y']);
  assert.deepEqual(parseXML(text, { keepAll: true }).children.map((/** @type {any} */ c) => c.name), ['#comment', 'x', '#instruction']);
  assert.throws(() => jsonElements('[1] x'), SyntaxError);
  assert.deepEqual(jsonElements('{"a\\"]":[1.50,"}",{}],"b":null}').children.map((c) => [c.name, c.children.map((k) => k.name ?? k)]), [['key', ['a"]']], ['array', ['real', 'string', 'dict']], ['key', ['b']], ['null', []]]);
});
