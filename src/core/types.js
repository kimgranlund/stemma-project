// The model's shapes, typed once (rule T2). Nothing here runs: modules import these with
// /** @import { Layer, Glyph } from '../core/types.js' */. src/types/ from the rubric's design
// is folded into this file until the shapes outgrow it.

/** A position in font units, y up. @typedef {{ x: number, y: number }} Vec */

/**
 * A cubic segment as its four control points: on-curve, off-curve, off-curve, on-curve. An array,
 * not a tuple, so the many callers that build one inline type-check without a cast.
 * @typedef {Vec[]} Cubic
 */

/** An axis-aligned box. @typedef {{ xMin: number, yMin: number, xMax: number, yMax: number }} BBox */

/** @typedef {'corner' | 'smooth' | 'tangent' | 'g2'} NodeType */

/**
 * A spacing link (Glyphs: a metrics key): target = factor * the source glyph's side + offset, or a fixed value.
 * The source glyph is held by its id.
 * @typedef {{ glyph: string, side?: 'left' | 'right', factor?: number, offset?: number } | { value: number }} SpacingRule
 */

/**
 * A point on a path: an on-curve node or an off-curve handle, with a stable id (n7).
 * @typedef {object} Point
 * @property {string} id
 * @property {number} x
 * @property {number} y
 * @property {'node' | 'handle'} kind
 * @property {NodeType} [nodeType] nodes only
 * @property {string} [name]
 * @property {string} [ufoType] the UFO point type when it says more than kind (qcurve, offcurve in a quadratic)
 */

/**
 * A segment, derived from a path's point list and never stored: point indices of its two nodes
 * and its handles. Its id is 's' and the number of the node that ends it.
 * @typedef {{ id: string, type: 'line' | 'cubic' | 'quadratic', start: number, end: number, handles: number[] }} Segment
 */

/** A UFO transform [xx, xy, yx, yy, dx, dy]. @typedef {number[]} Transform */

/**
 * @typedef {object} Path
 * @property {string} id
 * @property {boolean} closed
 * @property {Point[]} points
 * @property {'hatch' | 'bakedHatch'} [perMaster] the path was drawn for its own master, so it does not blend with another's: 'hatch'
 *   on a drawn layer only, by a live treatment, never stored; 'bakedHatch' once baked, stored until deleteHatchMark clears it
 */

/**
 * A placement of another glyph, by name (as UFO and .glyphs store it).
 * @typedef {object} Component
 * @property {string} id
 * @property {string} base
 * @property {number[]} transform [xx, xy, yx, yy, dx, dy]
 * @property {Record<string, number>} [values] smart component axis values
 * @property {{ mode: string, anchor?: string, width?: boolean }} [bind] attached by anchor (mode live or manual), and/or taking the base's width
 */

/**
 * A live treatment on a layer (L2), stored by id and target.
 * @typedef {object} Treatment
 * @property {string} id
 * @property {string} type
 * @property {{ node?: string, junction?: string, ending?: string, shape?: string }} target
 * @property {Record<string, any>} [params]
 */

/**
 * A named attachment point. Ids are stable like points'; attrs keeps what UFO says that Stemma does not read.
 * @typedef {object} Anchor
 * @property {string} [id]
 * @property {string} name
 * @property {number} x
 * @property {number} y
 * @property {Record<string, string>} [attrs]
 */

/**
 * One master's drawing of a glyph.
 * @typedef {object} Layer
 * @property {string} [glyph]
 * @property {string} [masterId]
 * @property {number} width
 * @property {number} [height]
 * @property {Path[]} paths
 * @property {Component[]} [components]
 * @property {Anchor[]} [anchors]
 * @property {Treatment[]} [treatments]
 * @property {number} seq the highest id number used
 * @property {string} [idEpoch] changes when ids come to name other points (renamePoints, setLayerFrom); how it is saved: src/core/idEpoch.js
 * @property {Record<string, number>} [location] a part layer's place on its glyph axes
 * @property {string} [smartId] the id that ties a part layer to its master layer
 * @property {{ left?: SpacingRule, right?: SpacingRule }} [metricsKeys] spacing links (src/core/spacing.js)
 * @property {Record<string, any>} [lib] the glif lib, less the com.stemma.* keys the model reads
 * @property {Record<string, any>} [ufoExtra] glif content kept as read and written back
 * @property {Record<string, any>} [backgroundImage] the image the layer traces over (src/core/backgroundImage.js)
 */

/**
 * @typedef {object} Glyph
 * @property {string} [id] the stable glyph id (a ULID)
 * @property {string} name
 * @property {number[]} [unicodes]
 * @property {Record<string, Layer>} layers by master id
 * @property {{ endings?: { segment: string, nodes?: string[], part?: string }[] }} [anatomy]
 * @property {string} [category]
 * @property {string} [subCategory]
 * @property {'upper' | 'lower' | 'smallCaps' | 'minor' | 'other'} [case]
 * @property {number} [label] one of Glyphs' twelve colour labels, 0-11 (src/core/glyphProperties.js)
 * @property {string[]} [tags] organising tags
 * @property {string} [note] any text
 * @property {{ name: string, min: number, max: number }[]} [axes] glyph axes, for a smart component's base
 * @property {Record<string, Layer[]>} [smartLayers] a part glyph's layers at other places on its axes, by master id
 * @property {Record<string, Layer>} [intermediates] intermediate (Glyphs brace) layers, by intermediate id (font.designspace.intermediates)
 * @property {Record<string, { glyph: string, mode: string }>} [alternates] by feature tag (calt)
 * @property {{ left?: SpacingRule, right?: SpacingRule }} [metricsKeys] spacing links (src/core/spacing.js)
 * @property {{ skeleton: Record<string, any>, values?: Record<string, Record<string, number>>, drawn: Record<string, string> }} [skeleton] the skeleton draw built it from, the values it used and its outline hash, per master id (src/core/skeleton.js)
 */

/**
 * @typedef {object} Master
 * @property {string} id
 * @property {string} name
 * @property {Record<string, number>} [location]
 * @property {Record<string, number>} [metrics] ascender, capHeight, xHeight, baseline, descender
 * @property {Record<string, number>} [zones]
 * @property {Record<string, Record<string, number>>} [kerning] first, then second side, by name or group
 * @property {Record<string, string[]>} [groups]
 * @property {{ dir?: string, [key: string]: any }} [ufo] where the master's UFO sits in the project, and what it kept
 */

/**
 * @typedef {object} Font
 * @property {string} [familyName]
 * @property {number} [unitsPerEm]
 * @property {Master[]} masters
 * @property {Record<string, Glyph>} glyphs by name, in glyph order
 * @property {number} [rev] bumped by every edit
 * @property {string} [defaultMaster] the master id at the default location
 * @property {Record<string, any>} [settings] per-font settings (rounding, treatment defaults)
 * @property {Record<string, any>} [designspace] axes, sources and instances as read
 * @property {Record<string, any>} [project] the .stemma folder's state
 */

/**
 * What an operation's run gets as its third argument: read-only context (the font, for an
 * operation that reads other glyphs), a warning channel, and fail, which throws and never returns.
 * @typedef {object} OpContext
 * @property {Record<string, any>} env
 * @property {(code: string, message: string, ids?: string[]) => void} warn
 * @property {(message: string) => never} fail
 */

export {};
