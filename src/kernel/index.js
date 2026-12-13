// The operation kernel: the one registry every caller applies edits through, with
// every operation registered. The L0 operations come from src/ops/ (registerAll);
// the treatment operations (attachTreatment, detachTreatment, bakeTreatments,
// removeOverlap) come from src/treatments/ops.js, which needs the treatments'
// plans. Composing both here, at L2, keeps every import pointing down the stack:
// ops/ never imports treatments/ (rule A3, docs/design/code-rubric.md, decision
// of 13 December 2026). There is no other shared registry to import by mistake.
//
//   import { registry } from '../kernel/index.js';

import { createRegistry } from '../core/registry.js';
import { registerAll } from '../ops/index.js';
import { register as registerTreatmentOps } from '../treatments/ops.js';

/** The shared registry, complete: every L0 and treatment operation. */
export const registry = createRegistry();
// The treatment ops go where they always stood, after the path ops, so describe and the tool list keep their order.
registerAll(registry, { treatment: registerTreatmentOps });
