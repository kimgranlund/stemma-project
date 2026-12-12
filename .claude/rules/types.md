---
paths:
  - "src/**/*.js"
  - "tsconfig.json"
---

# Types (T)

Plain JavaScript with JSDoc types, checked by TypeScript 7 (`tsc --noEmit`, `checkJs`). TypeScript is a devDependency only; nothing changes at runtime.

- **T1, major.** An exported function has typed parameters and a typed return, or types inferred without `any`. An options parameter with a default (`{ why, propose = false } = {}`) needs a JSDoc `@param` with every field, or TypeScript types it from the default and misses the rest. Good: the `@param` blocks on the session tools in `src/agent/*Tools.js`. *Check:* `types` (the `tsc` lint check).
- **T2, major.** Model and step shapes are typed once and imported, never typed again inline. `src/types/` is not built yet; until it is, use a `@typedef` in the module that owns the shape and import it with `/** @import { Name } from '...' */`.
- **T3, major.** Types a registry can generate (op arguments, vocabulary ids, tool inputs) are generated and freshness-checked, never written by hand. (Not built yet; no check.)
- Use `@typedef` and `class`; TypeScript 7 no longer treats `@enum` or `@class` specially.
