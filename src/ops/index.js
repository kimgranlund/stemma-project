// Registers every L0 operation on the shared registry. Import this module once
// (the app, the agent and the workers all do) and the registry is complete.

import { registry } from '../core/registry.js';
import { register as node } from './node.js';
import { register as handle } from './handle.js';
import { register as segment } from './segment.js';
import { register as path } from './path.js';
import { register as treatment } from '../treatments/ops.js';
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

/** @param {import('../core/registry.js').Registry} reg */
export function registerAll(reg) {
  node(reg);
  handle(reg);
  segment(reg);
  path(reg);
  treatment(reg);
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

if (!registry.has('moveNodes')) registerAll(registry);

export { registry };
