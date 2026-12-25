// The type of each key of a UFO's fontinfo.plist, from the UFO 3 specification
// (https://unifiedfontobject.org/versions/ufo3/fontinfo.plist/, read 25 December 2026). A value of another type is left
// out by the open, which says so (#966, #1006): kept, it stopped an export or went into it as NaN. Lists of records and
// dictionaries are held to being that. What records hold is not checked, and lengths and
// ranges are by the export (src/export/infoLimits.js).
//
// Exports: INFO_TYPES, and the types TEXT, NUMBER, LIST and DICT.

import { isDict, isList, isNumber, isText } from './plistTypes.js';

/** @typedef {{ is: (v: any) => boolean, wanted: string }} PlistType */

export const TEXT = { is: isText, wanted: 'a text' }, NUMBER = { is: isNumber, wanted: 'a number' }, LIST = { is: isList, wanted: 'a list' }, DICT = { is: isDict, wanted: 'a dictionary' };
const NUMBERS = { is: (/** @type {any} */ v) => isList(v) && v.every(isNumber), wanted: 'a list of numbers' };
const YES_NO = { is: (/** @type {any} */ v) => typeof v === 'boolean', wanted: 'true or false' };

/** Keys with one start and one type. @param {PlistType} type @param {string} start @param {string} ends @returns {[string, PlistType][]} */
const keys = (type, start, ends) => ends.split(' ').map((end) => [start + end, type]);

/** Without unitsPerEm, which is the font's and settled on its own (settleUnits in ufo.js). @type {Map<string, PlistType>} */
export const INFO_TYPES = new Map([
  ...keys(TEXT, '', 'familyName styleName styleMapFamilyName styleMapStyleName copyright trademark note macintoshFONDName'),
  ...keys(NUMBER, '', 'versionMajor versionMinor year ascender descender xHeight capHeight italicAngle macintoshFONDFamilyID woffMajorVersion woffMinorVersion'),
  ...keys(LIST, '', 'guidelines openTypeGaspRangeRecords openTypeNameRecords woffMetadataExtensions'),
  ...keys(DICT, 'woffMetadata', 'UniqueID Vendor Credits Description License Copyright Trademark Licensee'),
  ...keys(TEXT, 'openTypeName', 'Designer DesignerURL Manufacturer ManufacturerURL License LicenseURL Version UniqueID Description PreferredFamilyName PreferredSubfamilyName CompatibleFullName SampleText WWSFamilyName WWSSubfamilyName'),
  ...keys(TEXT, 'openType', 'HeadCreated OS2VendorID'),
  ...keys(NUMBERS, 'openType', 'HeadFlags OS2Selection OS2Panose OS2FamilyClass OS2UnicodeRanges OS2CodePageRanges OS2Type'),
  ...keys(NUMBER, 'openTypeH', 'eadLowestRecPPEM heaAscender heaDescender heaLineGap heaCaretSlopeRise heaCaretSlopeRun heaCaretOffset'),
  ...keys(NUMBER, 'openTypeOS2', 'WidthClass WeightClass TypoAscender TypoDescender TypoLineGap WinAscent WinDescent SubscriptXSize SubscriptYSize SubscriptXOffset SubscriptYOffset SuperscriptXSize SuperscriptYSize SuperscriptXOffset SuperscriptYOffset StrikeoutSize StrikeoutPosition'),
  ...keys(NUMBER, 'openTypeVhea', 'VertTypoAscender VertTypoDescender VertTypoLineGap CaretSlopeRise CaretSlopeRun CaretOffset'),
  ...keys(TEXT, 'postscript', 'FontName FullName WeightName DefaultCharacter'),
  ...keys(NUMBER, 'postscript', 'SlantAngle UniqueID UnderlineThickness UnderlinePosition BlueFuzz BlueShift BlueScale DefaultWidthX NominalWidthX WindowsCharacterSet'),
  ...keys(NUMBERS, 'postscript', 'BlueValues OtherBlues FamilyBlues FamilyOtherBlues StemSnapH StemSnapV'),
  ...keys(YES_NO, 'postscript', 'IsFixedPitch ForceBold'),
]);
