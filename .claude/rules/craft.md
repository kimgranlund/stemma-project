---
paths:
  - "src/**"
  - "scripts/**"
  - "gateway/**"
---

# Code craft (C)

Code is plain, pure where it can be, and honest about what it does. Errors tell the caller, the agent or a person, what to do next.

- **C1, blocker.** No build step and no runtime dependency unless Kim approved it. Vendored code sits in `src/vendor/` with its licence and pinned version. *Check:* `deps`.
- **C2, major.** An error names the argument or thing, the valid values, and an example or next step. Good: `OperationError` in `src/core/registry.js`.
- **C3, major.** Ops and measures are pure: the registry hands an op a draft, and a measure never writes to its input.
- **C4, major.** A caught error is handled, or a comment says why it is ignored. *Check:* `silent-catch`.
- **C5, minor.** A font constant comes from the font; a fallback (1,000 units per em) is defined once.
- **C6** is X10 in `entry-files.md` (an eval that checks geometry).
- **C7, major.** Code that ports or follows a source (fontTools, the UFO spec, a browser API) cites it with the version and the date checked. *Check:* `citations`: a comment naming a web address has a year in its comment block.
- **C8, minor.** Comments say why, not what. A header says the module's job and its main exports.
