// The operation kernel: the one registry every caller applies edits through, with
// every operation registered. The L0 operations come from src/ops/ (registerAll);
// the treatment operations (attachTreatment, detachTreatment, bakeTreatments,
// removeOverlap) come from src/treatments/ops.js, which needs the treatments'
// plans. Composing both here, at L2, keeps every import pointing down the stack:
// ops/ never imports treatments/ (rule A3, docs/design/code-rubric.md, decision
// of 13 December 2026). There is no other shared registry to import by mistake.
//
// Every op that declares needs is asked about first: the active surface (src/surfaces/) refuses one
// it cannot run before it starts, saying what is missing and where it would run.
//
//   import { registry } from '../kernel/index.js';

import { createRegistry } from '../core/registry.js';
import { registerAll } from '../ops/index.js';
import { register as registerTreatmentOps } from '../treatments/ops.js';
import { refusal } from '../surfaces/index.js';

/** The shared registry, complete: every L0 and treatment operation, each refused up front where the surface lacks its needs. */
export const registry = createRegistry({ gate: (_op, needs) => refusal(needs) });
// The treatment ops go where they always stood, after the path ops, so describe and the tool list keep their order.
registerAll(registry, { treatment: registerTreatmentOps });
