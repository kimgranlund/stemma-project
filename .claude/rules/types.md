---
paths:
  - "src/**/*.js"
  - "tsconfig.json"
---

# Types (T)

Plain JavaScript with JSDoc types, checked by TypeScript 7 (`tsc --noEmit`, `checkJs`). TypeScript is a devDependency only; nothing changes at runtime.

- **T1, major.** An exported function has typed parameters and a typed return, or types inferred without `any`. An options parameter with a default (`{ why, propose = false } = {}`) needs a JSDoc `@param` with every field, or TypeScript types it from the default and misses the rest. Good: the `@param` blocks on the session tools in `src/agent/*Tools.js`; `src/core/geometry.js`, clean under strict. *Check:* `types` (the `tsc` lint check), and `types-strict`, which runs `tsconfig.strict.json` (strict mode) over `src/core/` and `src/ops/`: a file's count of each error code may only go down, and a new file there starts at zero.
- **T2, major.** Model and step shapes are typed once and imported, never typed again inline. The model's shapes (`Vec`, `Cubic`, `Point`, `Path`, `Layer`, `Glyph`, `Master`, `Font` and more) are in `src/core/types.js`: import them with `/** @import { Layer } from '../core/types.js' */`. Other shapes get a `@typedef` in the module that owns them.
- **T3, major.** Types a registry can generate (op arguments, vocabulary ids, tool inputs) are generated and freshness-checked, never written by hand. (Not built yet; no check.)
- Use `@typedef` and `class`; TypeScript 7 no longer treats `@enum` or `@class` specially.
