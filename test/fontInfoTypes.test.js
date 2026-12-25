// Every key of UFO 3's font info is kept with a value of its type and left out, by name, with one of another (#966).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryFS } from '../src/store/fs.js';
import { loadProject, saveProject } from '../src/store/project.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { INFO_TYPES } from '../src/store/fontInfoTypes.js';
import { toText } from '../src/formats/filePaths.js';

/** From https://unifiedfontobject.org/versions/ufo3/fontinfo.plist/, read 25 December 2026, in its order and without unitsPerEm: written out here, so that a slip in the table shows. */
const SPEC = {
  text: 'familyName styleName styleMapFamilyName styleMapStyleName copyright trademark note openTypeHeadCreated openTypeNameDesigner openTypeNameDesignerURL openTypeNameManufacturer openTypeNameManufacturerURL openTypeNameLicense openTypeNameLicenseURL openTypeNameVersion openTypeNameUniqueID openTypeNameDescription openTypeNamePreferredFamilyName openTypeNamePreferredSubfamilyName openTypeNameCompatibleFullName openTypeNameSampleText openTypeNameWWSFamilyName openTypeNameWWSSubfamilyName openTypeOS2VendorID postscriptFontName postscriptFullName postscriptWeightName postscriptDefaultCharacter macintoshFONDName',
  number: 'versionMajor versionMinor year descender xHeight capHeight ascender italicAngle openTypeHeadLowestRecPPEM openTypeHheaAscender openTypeHheaDescender openTypeHheaLineGap openTypeHheaCaretSlopeRise openTypeHheaCaretSlopeRun openTypeHheaCaretOffset openTypeOS2WidthClass openTypeOS2WeightClass openTypeOS2TypoAscender openTypeOS2TypoDescender openTypeOS2TypoLineGap openTypeOS2WinAscent openTypeOS2WinDescent openTypeOS2SubscriptXSize openTypeOS2SubscriptYSize openTypeOS2SubscriptXOffset openTypeOS2SubscriptYOffset openTypeOS2SuperscriptXSize openTypeOS2SuperscriptYSize openTypeOS2SuperscriptXOffset openTypeOS2SuperscriptYOffset openTypeOS2StrikeoutSize openTypeOS2StrikeoutPosition openTypeVheaVertTypoAscender openTypeVheaVertTypoDescender openTypeVheaVertTypoLineGap openTypeVheaCaretSlopeRise openTypeVheaCaretSlopeRun openTypeVheaCaretOffset postscriptSlantAngle postscriptUniqueID postscriptUnderlineThickness postscriptUnderlinePosition postscriptBlueFuzz postscriptBlueShift postscriptBlueScale postscriptDefaultWidthX postscriptNominalWidthX postscriptWindowsCharacterSet macintoshFONDFamilyID woffMajorVersion woffMinorVersion',
  numbers: 'openTypeHeadFlags openTypeOS2Selection openTypeOS2Panose openTypeOS2FamilyClass openTypeOS2UnicodeRanges openTypeOS2CodePageRanges openTypeOS2Type postscriptBlueValues postscriptOtherBlues postscriptFamilyBlues postscriptFamilyOtherBlues postscriptStemSnapH postscriptStemSnapV',
  yesNo: 'postscriptIsFixedPitch postscriptForceBold',
  records: 'openTypeGaspRangeRecords openTypeNameRecords woffMetadataExtensions guidelines',
  record: 'woffMetadataUniqueID woffMetadataVendor woffMetadataCredits woffMetadataDescription woffMetadataLicense woffMetadataCopyright woffMetadataTrademark woffMetadataLicensee',
};
/** A value of each type as the file has it, and one that is of another. @type {Record<string, [string, string]>} */
const XML = {
  text: ['<string>x</string>', '<integer>3</integer>'], number: ['<integer>3</integer>', '<string>3</string>'], numbers: ['<array><integer>1</integer><real>2.5</real></array>', '<array><string>1</string></array>'],
  yesNo: ['<true/>', '<integer>1</integer>'], records: ['<array><dict><key>name</key><string>x</string></dict></array>', '<dict/>'], record: ['<dict><key>id</key><string>x</string></dict>', '<array/>'],
};
const KEYS = Object.entries(SPEC).flatMap(([type, keys]) => keys.split(' ').map((key) => ({ key, type })));


test('a UFO that holds every key with a value of its type opens without a word, and a save keeps each', async () => {
  const { said, saved } = await opened(0);
  assert.deepEqual(said, []);
  for (const { key } of KEYS) assert.ok(saved.includes(`<key>${key}</key>`), key);
});

test('with a value of another type each is named and left out', async () => {
  assert.deepEqual((await opened(1)).said, KEYS.map(({ key }) => key));
  assert.equal(INFO_TYPES.size, KEYS.length);
});

/** What the open says of Bold's font info with one of the two values for every key, and the file after a save. @param {0 | 1} which */
async function opened(which) {
  const fs = createMemoryFS();
  await saveProject(fs, createSampleFont());
  const path = /** @type {string} */ ([...fs.files.keys()].find((p) => p.endsWith('Bold.ufo/fontinfo.plist')));
  await fs.write(path, `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>unitsPerEm</key><integer>1000</integer>${KEYS.map(({ key, type }) => `<key>${key}</key>${XML[type][which]}`).join('')}</dict></plist>`);
  const { font, report } = await loadProject(fs);
  const said = report.problems.flatMap((/** @type {any} */ p) => p.places ?? []).filter((/** @type {any} */ x) => x.file.endsWith('Bold.ufo/fontinfo.plist')).map((/** @type {any} */ x) => x.at[0]);
  await saveProject(fs, font);
  return { said, saved: toText(await fs.read(path)) };
}
