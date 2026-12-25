// Where an edit belongs: a glyph and a master, and the font they are of. A drag or a typed value keeps it from when it
// began, and is written there once something else is in view (#963, #969).

import { glyphIdOf, glyphNameOf } from './ids.js';

/** @typedef {{ history: any[], glyphId: string | null, master: string }} EditPlace  history: the undo list of the open font, which only an open replaces; the glyph by id, so a rename is no other glyph */

/** What is open and in view now. @param {{ state: any, font: any }} session @returns {EditPlace} */
export const editPlace = ({ state, font }) => ({ history: state.undoStack, glyphId: glyphIdOf(font, state.glyph), master: state.master });

/** @param {EditPlace} a @param {EditPlace} b */
export const samePlace = (a, b) => a.history === b.history && a.glyphId === b.glyphId && a.master === b.master;

/** The name the place's glyph has now; null once it is gone or another font is open. @param {{ state: any, font: any }} session @param {EditPlace} at @returns {string | null} */
export const nameAt = ({ state, font }, at) => (at.history === state.undoStack ? glyphNameOf(font, at.glyphId) : null);
