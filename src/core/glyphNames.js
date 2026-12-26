// The code points that glyph names outside ASCII and Latin-1 say, for a glyph made by name ("quoteright", "idotless").
//
// From two lists, which agree on every name kept here that both have: the Adobe Glyph List for New Fonts 1.7
// (https://github.com/adobe-type-tools/agl-aglfn/blob/master/aglfn.txt) and Glyphs' glyph data
// (https://github.com/schriftgestalt/GlyphsInfo/blob/master/GlyphData.xml), both read 25 December 2026. Names with
// commaaccent and some others are in Glyphs' alone. Kept here: Latin Extended-A, the Welsh letters, combining and spacing
// accents, punctuation and common symbols. Left out, because fonts use them for two characters each: Delta, Omega,
// Tcommaaccent and tcommaaccent.
// scripts/glyph-names-check.mjs reads both lists again and compares.
//
// The names from Glyphs' data are under the MIT licence, Copyright (c) 2016 Georg Seifert: src/vendor/glyphdata/LICENSE.
//
// The names from Adobe's list are under Adobe's:
//
// Copyright 2002-2019 Adobe (http://www.adobe.com/).
//
// Redistribution and use in source and binary forms, with or
// without modification, are permitted provided that the
// following conditions are met:
//
// Redistributions of source code must retain the above
// copyright notice, this list of conditions and the following
// disclaimer.
//
// Redistributions in binary form must reproduce the above
// copyright notice, this list of conditions and the following
// disclaimer in the documentation and/or other materials
// provided with the distribution.
//
// Neither the name of Adobe nor the names of its contributors
// may be used to endorse or promote products derived from this
// software without specific prior written permission.
//
// THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND
// CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES,
// INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF
// MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
// DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR
// CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
// SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT
// NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
// LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION)
// HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
// CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR
// OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
// SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

const NAMES = `
100 Amacron, 101 amacron, 102 Abreve, 103 abreve, 104 Aogonek, 105 aogonek, 106 Cacute, 107 cacute, 108 Ccircumflex, 109 ccircumflex, 10a Cdotaccent,
10b cdotaccent, 10c Ccaron, 10d ccaron, 10e Dcaron, 10f dcaron, 110 Dcroat, 111 dcroat, 112 Emacron, 113 emacron, 114 Ebreve, 115 ebreve,
116 Edotaccent, 117 edotaccent, 118 Eogonek, 119 eogonek, 11a Ecaron, 11b ecaron, 11c Gcircumflex, 11d gcircumflex, 11e Gbreve, 11f gbreve,
120 Gdotaccent, 121 gdotaccent, 122 Gcommaaccent, 123 gcommaaccent, 124 Hcircumflex, 125 hcircumflex, 126 Hbar, 127 hbar, 128 Itilde, 129 itilde,
12a Imacron, 12b imacron, 12c Ibreve, 12d ibreve, 12e Iogonek, 12f iogonek, 130 Idotaccent, 131 dotlessi, 131 idotless, 132 IJ, 133 ij,
134 Jcircumflex, 135 jcircumflex, 136 Kcommaaccent, 137 kcommaaccent, 138 kgreenlandic, 139 Lacute, 13a lacute, 13b Lcommaaccent, 13c lcommaaccent,
13d Lcaron, 13e lcaron, 13f Ldot, 140 ldot, 141 Lslash, 142 lslash, 143 Nacute, 144 nacute, 145 Ncommaaccent, 146 ncommaaccent, 147 Ncaron, 148 ncaron,
149 napostrophe, 14a Eng, 14b eng, 14c Omacron, 14d omacron, 14e Obreve, 14f obreve, 150 Ohungarumlaut, 151 ohungarumlaut, 152 OE, 153 oe, 154 Racute,
155 racute, 156 Rcommaaccent, 157 rcommaaccent, 158 Rcaron, 159 rcaron, 15a Sacute, 15b sacute, 15c Scircumflex, 15d scircumflex, 15e Scedilla,
15f scedilla, 160 Scaron, 161 scaron, 162 Tcedilla, 163 tcedilla, 164 Tcaron, 165 tcaron, 166 Tbar, 167 tbar, 168 Utilde, 169 utilde, 16a Umacron,
16b umacron, 16c Ubreve, 16d ubreve, 16e Uring, 16f uring, 170 Uhungarumlaut, 171 uhungarumlaut, 172 Uogonek, 173 uogonek, 174 Wcircumflex,
175 wcircumflex, 176 Ycircumflex, 177 ycircumflex, 178 Ydieresis, 179 Zacute, 17a zacute, 17b Zdotaccent, 17c zdotaccent, 17d Zcaron, 17e zcaron,
17f longs, 192 florin, 218 Scommaaccent, 219 scommaaccent, 237 jdotless, 2c6 circumflex, 2c7 caron, 2d8 breve, 2d9 dotaccent, 2da ring, 2db ogonek,
2dc tilde, 2dd hungarumlaut, 300 gravecomb, 301 acutecomb, 302 circumflexcomb, 303 tildecomb, 304 macroncomb, 305 overlinecomb, 306 brevecomb,
307 dotaccentcomb, 308 dieresiscomb, 309 hookabovecomb, 30a ringcomb, 30b hungarumlautcomb, 30c caroncomb, 30d verticallineabovecomb,
30e dblverticallineabovecomb, 30f dblgravecomb, 310 candraBinducomb, 311 breveinvertedcomb, 312 commaturnedabovecomb, 313 commaabovecomb,
314 commareversedabovecomb, 315 commaaboverightcomb, 316 gravebelowcomb, 317 acutebelowcomb, 318 lefttackbelowcomb, 319 righttackbelowcomb,
31a leftangleabovecomb, 31b horncomb, 31c ringhalfleftbelowcomb, 31d uptackbelowcomb, 31e downtackbelowcomb, 31f plusbelowcomb, 320 minusbelowcomb,
321 palatalhookcomb, 322 retroflexhookcomb, 323 dotbelowcomb, 324 dieresisbelowcomb, 325 ringbelowcomb, 326 commaaccentcomb, 327 cedillacomb,
328 ogonekcomb, 1e80 Wgrave, 1e81 wgrave, 1e82 Wacute, 1e83 wacute, 1e84 Wdieresis, 1e85 wdieresis, 1e9e Germandbls, 1ef2 Ygrave, 1ef3 ygrave,
2013 endash, 2014 emdash, 2015 horizontalbar, 2016 dblverticalbar, 2017 underscoredbl, 2018 quoteleft, 2019 quoteright, 201a quotesinglbase,
201b quotereversed, 201c quotedblleft, 201d quotedblright, 201e quotedblbase, 201f quotedblrightreversed, 2020 dagger, 2021 daggerdbl, 2022 bullet,
2023 triangularbullet, 2024 onedotenleader, 2025 twodotenleader, 2026 ellipsis, 2027 hyphenationpoint, 2030 perthousand, 2031 pertenthousand,
2032 minute, 2033 second, 2034 tripleprime, 2035 primeReversed, 2036 doubleprimeReversed, 2037 tripleprimeReversed, 2038 caretSign, 2039 guilsinglleft,
203a guilsinglright, 2044 fraction, 20ac Euro, 20ac euro, 2122 trademark, 2202 partialdiff, 2206 increment, 220f product, 2211 summation, 2212 minus,
221a radical, 221e infinity, 222b integral, 2248 approxequal, 2260 notequal, 2264 lessequal, 2265 greaterequal, 25ca lozenge, fb01 fi, fb02 fl`;

/** Name to code point. @type {ReadonlyMap<string, number>} */
export const CODE_POINTS = new Map(NAMES.trim().split(/,\s*/).map((entry) => {
  const [hex, name] = entry.split(' ');
  return [name, parseInt(hex, 16)];
}));
