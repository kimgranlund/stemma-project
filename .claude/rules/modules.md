---
paths:
  - "src/**"
  - "scripts/build-*.mjs"
---

# Modules, manifests and registries (M, R)

A file does one job, which its name says. Shared code exists once. Every list the code, the agent or the CLI looks up is a registry.

- **M1, major.** A source file does one job and reads in one sitting. No line limit; judged in review. Bad: one file holding every session tool (it is now split into one file per tool family).
- **M2, major.** A function does one thing. A factory that returns many methods builds them from smaller modules.
- **M3, major.** A module's job matches its folder: `store/` reads and writes files, `formats/` parses file syntax, `ui/` and `canvas/` touch the DOM, `ops/` defines ops, `tools/` holds the shared tool and command tables. *Check:* `layers` refuses `document` and `window` outside the UI folders.
- **M4, major.** A helper exists once; a second copy fails even when small. Move it to the lowest folder that uses it. *Check:* `duplicates`.
- **M5, minor.** A folder or file name does not reuse a domain word for something else. Good: `store/glyphsApp/` (the Glyphs app format), `formats/filePaths.js` (file paths, not Bezier paths).
- **R1, major.** Every registry item is declared once, beside its code; no hand-typed second list. Good: `scripts/build-registries.mjs`, which writes the treatments, schemes and commands lists from their files. *Check:* `build-registries.mjs --check`.
- **R2, major.** A generated index is fresh and says it is generated in its first key or line. Good: `src/skills/registry.json` with `build-skills.mjs --check`.
- **R3, major.** Folder rules have one home, the folder's `module.json`: `id`, `layer`, `mayImport`, `runsIn` (page, worker, node), `dom`, `public` (the files other folders may import, `[]` if none) and an optional `note`. A folder a Web Worker loads lists `worker` and has `dom: false`. *Check:* `modules` (shape) and `layers` (imports, public files, DOM, worker reach).
- **R4, major.** Registries agree with each other: ops and concepts (`validate-vocab`), tools and CLI commands, skills and tools.
- **R5, major.** What a surface has and what an op or a model tool needs are written in one vocabulary, `src/surfaces/capabilities.json`. A surface is one manifest in `src/surfaces/manifests/`, named as its file; an op or a tool declares `needs: [...]` beside its effects (most declare none). *Check:* `surface-needs`.
