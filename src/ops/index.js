// Registers every L0 operation on a registry. The shared registry, with the
// treatment operations too, is composed in src/kernel/index.js: import it from
// there. This folder imports nothing above L0 (rule A3).

import { register as node } from './node.js';
import { register as handle } from './handle.js';
import { register as segment } from './segment.js';
import { register as path } from './path.js';
import { register as extrude } from './extrude.js';
import { register as glyph } from './glyph.js';
import { register as metrics } from './metrics.js';
import { register as shape } from './shape.js';
import { register as component } from './component.js';
import { register as smart } from './smart.js';
import { register as anatomy } from './anatomy.js';
import { register as anchor } from './anchor.js';
import { register as kerning } from './kerning.js';
import { register as alternates } from './alternates.js';
import { register as image } from './image.js';
import { register as master } from './master.js';
import { register as intermediate } from './intermediate.js';
import { register as designspace } from './designspace.js';
import { register as font } from './font.js';

/**
 * @param {import('../core/registry.js').Registry} reg
 * @param {{ treatment?: (reg: import('../core/registry.js').Registry) => void }} [more] namespaces registered from above L0, called in their place in the order (src/kernel/index.js passes the treatment ops)
 */
export function registerAll(reg, more = {}) {
  node(reg);
  handle(reg);
  segment(reg);
  path(reg);
  extrude(reg);
  more.treatment?.(reg);
  glyph(reg);
  metrics(reg);
  shape(reg);
  component(reg);
  smart(reg);
  anatomy(reg);
  anchor(reg);
  kerning(reg);
  alternates(reg);
  image(reg);
  master(reg);
  intermediate(reg);
  designspace(reg);
  font(reg);
  return reg;
}
