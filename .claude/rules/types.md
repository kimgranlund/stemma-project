---
paths:
  - "src/**/*.js"
  - "tsconfig.json"
---

# Types (T)

Plain JavaScript with JSDoc types, checked by TypeScript 7 (`tsc --noEmit`, `checkJs`). TypeScript is a devDependency only; nothing changes at runtime.

- **T1, major.** An exported function has typed parameters and a typed return, or types inferred without `any`. An options parameter with a default (`{ why, propose = false } = {}`) needs a JSDoc `@param` with every field, or TypeScript types it from the default and misses the rest. Good: the `@param` blocks on the session tools in `src/agent/*Tools.js`; `src/core/geometry.js`, clean under strict. *Check:* `types` (the `tsc` lint check), and `types-strict`, which runs `tsconfig.strict.json` (strict mode) over every folder below the session (`core`, `ops`, `measure`, `treatments`, `select`, `workers`, `pathops`, `formats`, `draw`, `vocab`, `skills`, `tools`, `diag`, `data`, `surfaces`; the check reads the list from the config's `include`): a file's count of each error code may only go down, and a new file there starts at zero. An op module names its `register(registry)` parameter as `Registry`, so every `run` is typed, and a guard that must narrow is written `if (!x) return ctx.fail(...)`.
- **T2, major.** Model and step shapes are typed once and imported, never typed again inline. The model's shapes (`Vec`, `Cubic`, `Point`, `Path`, `Layer`, `Glyph`, `Master`, `Font` and more) are in `src/core/types.js`: import them with `/** @import { Layer } from '../core/types.js' */`. Other shapes get a `@typedef` in the module that owns them. *Check:* `model-typedefs` refuses a `@typedef` of a model shape outside `src/core/types.js`.
- **T3, major.** Types a registry can generate (op arguments, vocabulary ids, tool inputs) are generated and freshness-checked, never written by hand. Op arguments and `Step` are generated into `src/kernel/steps.generated.js` (`scripts/build-registries.mjs`); vocabulary ids and tool inputs are not built yet. *Check:* `build-registries.mjs --check`.
- Use `@typedef` and `class`; TypeScript 7 no longer treats `@enum` or `@class` specially.
