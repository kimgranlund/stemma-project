// Types for the vendored opentype.js build: left open (any), so type checking
// covers our code and never the minified vendor file.
declare const opentype: any;
export default opentype;
export const Font: any;
export const Glyph: any;
export const Path: any;
export function parse(buffer: ArrayBuffer, opt?: any): any;
