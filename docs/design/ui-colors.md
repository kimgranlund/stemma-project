# UI colours: one generated system for the chrome and the canvas

Every colour outside a built font's own pixels is a token, and every token is a role of one colour system. The system is generated, not picked: `src/colors.css` comes out of the ui-colors design skill (Claude design plugin, `scripts/system.mjs`, read 15 December 2026) from the request in `src/ui/colors.request.json`. The app names its colours as roles of that system in `src/ui/uiColors.js`, and `scripts/build-tokens.mjs` writes them into `src/tokens.css` beside the lengths. `src/app.css` reads only the tokens; the lint check `raw-color` (rule U4) fails a literal colour anywhere else. Issue #378.

## The system

- **Modes.** Light and dark, each generated for its own scheme (never inverted), and a higher-contrast twin of each that the page takes on its own under `prefers-contrast: more` (Media Queries Level 5, https://www.w3.org/TR/mediaqueries-5/#prefers-contrast, checked 15 December 2026). The OS preference picks the mode; the classes `.light`, `.dark` and `.contrast-more` on the root force one.
- **Neutrals.** Three neutral families, generated separately: the ground (the page and the canvas), the surface (panes, bars, fields, menus) and the ink (text). Their ends are pinned to the colours the app already had: page #f6f5f2, panel white and ink #1b1b1f in light; page #17171a, panel #212126 and ink #ececef in dark.
- **Accents.** Twelve hue families of twelve steps each, every step placed at an APCA contrast against its mode's page. The primary is pinned to the app's blue #2f5bd3 and the secondary (the agent) to its purple #b04ad8, in light; dark generates its own. Warning is orange, critical red, success green, info cyan.
- **Gamut.** sRGB values first, with a Display P3 upgrade under `@media (color-gamut: p3)` (Media Queries Level 4, https://www.w3.org/TR/mediaqueries-4/#color-gamut, checked 15 December 2026). Every value is an `oklch()` colour or an alias: nothing is mixed in the browser.
- **Size.** About 200 KB, one stylesheet with no build step. The request turns off what the app does not read (alpha steps, the tonal scale, the data series), which halves it.

## How the app reads it

`COLORS` in `src/ui/uiColors.js` is the one home of the app's colour names: `--bg`, `--panel`, `--ink`, `--muted`, `--line`, `--accent` and its states, `--focus`, `--agent`, `--warn`, `--alert`, and the canvas's own: `--outline-stroke`, `--node`, `--node-stroke`, `--handle`, `--metric`, `--selection`, `--highlight`, `--anchor` and the path inspector's three segment kinds. Each is a role (`--panel` is the surface, `--muted` is `fg-muted`), so a regenerated system moves every rule at once.

A role can differ per mode where a mark needs another step of its ramp there. The selection is primary step 10 in light, 11 in dark (step 10 is too dark on the dark canvas) and 9 in dark with more contrast (11 would be nearly the ink); the agent and the handles move the same way. A contrast mode falls back to its scheme, a scheme to light, and `src/tokens.css` re-points only the tokens that move, on the same media queries and classes as the system.

## The canvas, tuned for visibility

`PAIRS` is the contract the canvas and the chrome are tuned against: each foreground on its background, with an APCA floor (APCA-W3 0.0.98G-4g, https://github.com/Myndex/apca-w3, checked 15 December 2026), held in all four modes. The floors follow APCA's levels of use: 90 for the outline (the thing being drawn), 75 for body text, 60 for labels, links, warnings and anchor names, 45 for fine marks (a 1 px handle line, the 1.5 px ghost), 30 for spot marks (zones, cuts, inspector segments) and 15 for metric lines, which must be there but never louder than the drawing. The contrast modes raise every floor by 15, to at most 90. `DISTINCT` adds pairs that must differ from each other, in OKLab ΔE × 100: the selection from the outline and from the agent, the handles from the outline, the inspector's three kinds from one another.

Measured from `src/colors.css` (`node scripts/build-colors.mjs --report`), APCA |Lc| per mode:

| Pair | Floor | Light | Dark | Light, more contrast | Dark, more contrast |
|---|---|---|---|---|---|
| `--ink` on `--bg` | 75 | 98.1 | 94.6 | 98.1 | 94.6 |
| `--ink` on `--panel` | 75 | 104.1 | 93.3 | 104.1 | 93.3 |
| `--muted` on `--panel` | 60 | 92.6 | 73.2 | 96.3 | 86.3 |
| `--muted` on `--bg` | 60 | 86.6 | 74.4 | 90.3 | 87.6 |
| `--subtle` on `--panel` | 30 | 80.3 | 61.7 | 90.2 | 70.4 |
| `--accent-ink` on `--accent` | 60 | 77.6 | 62.8 | 77.6 | 73.9 |
| `--accent-ink` on `--accent-hover` | 60 | 84 | 79.7 | 87 | 83.1 |
| `--accent-text` on `--panel` | 60 | 92.5 | 70.6 | 99.2 | 92.5 |
| `--alert-ink` on `--alert` | 60 | 63.4 | 66.1 | 74.8 | 76 |
| `--alert-text` on `--panel` | 60 | 87.5 | 70.9 | 98.1 | 93.1 |
| `--warn` on `--panel` | 60 | 88.3 | 71.7 | 98.6 | 93.1 |
| `--warn` on `--bg` | 60 | 82.4 | 73 | 92.6 | 94.4 |
| `--focus` on `--panel` | 45 | 92.5 | 70.6 | 99.2 | 92.5 |
| `--focus` on `--bg` | 45 | 86.5 | 71.9 | 93.3 | 93.8 |
| `--inverse-ink` on `--inverse` | 75 | 99.8 | 93.5 | 99.8 | 93.5 |
| `--line-strong` on `--panel` | 15 | 51.6 | 38.5 | 61.2 | 45.2 |
| `--outline-stroke` on `--bg` | 90 | 98.1 | 94.6 | 98.1 | 94.6 |
| `--node-stroke` on `--node` | 90 | 104.1 | 93.3 | 104.1 | 93.3 |
| `--handle` on `--bg` | 45 | 73.5 | 54.4 | 81 | 73.6 |
| `--metric` on `--bg` | 15 | 40.2 | 28.8 | 48.1 | 34.1 |
| `--metric-strong` on `--bg` | 45 | 86.6 | 74.4 | 90.3 | 87.6 |
| `--selection` on `--bg` | 45 | 79.8 | 71.9 | 83.1 | 73.9 |
| `--selection` on `--node` | 45 | 85.8 | 70.6 | 89.1 | 72.7 |
| `--agent` on `--bg` | 45 | 73.3 | 55.1 | 81 | 74.2 |
| `--highlight` on `--bg` | 30 | 59.3 | 38.4 | 70.9 | 76.1 |
| `--anchor` on `--bg` | 60 | 81.6 | 72.2 | 92.1 | 94.4 |
| `--segment-line` on `--bg` | 30 | 71.3 | 54.9 | 82.6 | 83.8 |
| `--segment-cubic` on `--bg` | 30 | 71.8 | 54.9 | 82.3 | 92.1 |
| `--segment-quadratic` on `--bg` | 30 | 73.3 | 55.1 | 81 | 84 |

What moved, against the old hand-picked values (measured the same way): the handle colour was one grey (#8a8a93) in both schemes, Lc 55.8 on the light canvas and 38.9 on the dark one, under the 45 a 1 px line needs; it is now neutral step 10, Lc 73.5 and 54.4. Metric lines were Lc 24.6 on light and 9.4 on dark, under the 15 floor; they are 40.2 and 28.8. The dark selection (#6b9bff) was Lc 48.6; primary step 11 is 71.9 and still blue enough not to read as the outline. The inspector's segment colours, the saved dot, the anchors and the dialog backdrops were literals that no dark mode touched; they are roles now.

## Misses, reported as found

`KNOWN` lists the misses measured and accepted, with why; `build-colors.mjs --check` fails on any other miss, and on a listed one that no longer happens:

- Light with more contrast: the problem count's label on its red is Lc 74.8 against 75.
- Dark with more contrast: a primary button's label is Lc 73.9 against 75. The system solves its labels with its own APCA, which works on tones and reads about 1 to 5 Lc more lenient than APCA-W3 for these pairs, so it believes both pass.
- Dark with more contrast: the selection and the agent's marks are ΔE 8.2 apart against 12. Near the ink every blue and purple step converges; the agent's ghost outline is also dashed.

The generator's own report for the request (15 December 2026): no contrast pair under its threshold in light or dark, one in each contrast mode (the neutral solid's muted label); surface against page ΔE 3.0 in light and 4.4 in dark; the primary anchor sits darker than step 9's target in light (it is kept exact), and the ground and ink pins sit a tone off the generator's default page, which only shifts the accents' first steps.

## Regenerating

```sh
node <ui-colors>/scripts/system.mjs --request src/ui/colors.request.json --out /tmp/colors
node scripts/build-colors.mjs --from /tmp/colors
node scripts/build-colors.mjs --check
```

The generator is not in this repo, so CI never runs it. `--from` refuses an output made from another request, and stamps `src/colors.css` with the sha256 of its request and of its body; `--check` then proves, with no generator at hand, that the file is unedited, made from the request as it is now, and that every pair holds.

## Checks

- `npm run validate` runs `build-colors.mjs --check` and the lint check `raw-color` (U4), whose negative control flags a hex, an `rgba()` and an inline `oklch()` and leaves comments, `white-space`, `currentColor`, the forced-colours system colours and a `raw colour:` line alone.
- `test/uiColors.test.js`: APCA against the published APCA-W3 values, every token resolving in every mode, every pair at its floor with a broken system as the negative control, the per-mode fallback, and every `var(--…)` in `app.css` declared.

## Decisions

- **2026-12-15. One generated colour system, light and dark, with a higher-contrast twin of each.** Kim asked for the colour pass of the UI overhaul (issue #378) with the ui-colors skill. The skill's default dim mode is left out: the app has no use for a third dark. The contrast twins follow the OS setting with no control in the app.
- **2026-12-15. The app's colours pinned, not redesigned.** The page, panel and ink of both schemes and the light primary and agent colours are anchors, so the app reads as it did; the system fills in every step between, and dark generates its own accents. A brand-exact dark accent was not asked for.
- **2026-12-15. APCA is the contract, held in code.** The generator reports contrast and never fixes it, so the app holds its own pairs: `PAIRS` and `DISTINCT` in `src/ui/uiColors.js`, checked in every mode by `npm run validate`. A miss is fixed by another role or a regenerated system, or accepted in `KNOWN` with its reason; a hex never patches it. WCAG 2 ratios are no longer quoted in comments.
- **2026-12-15. Text floors raised to 60.** The request sets the generator's text threshold to 60 (75 in the contrast modes) instead of its default 45, since Stemma's text is 11 to 13 px; the contrast modes' labels on solids are solved for 75. Raising the light and dark solid floor to 60 too was tried and dropped: it pushed every dark step 9 below step 8 (Lc 15 on the page), so dark solids vanished.
- **2026-12-15. The generated file is committed with a stamp, not regenerated in CI.** The generator lives in the design plugin, outside this repo and its no-dependency rule, so `build-colors.mjs` never runs it; the header's two hashes make a hand edit or a stale request fail instead.
- **2026-12-15. A role can differ per mode.** Where one step cannot serve a mark in every mode (the selection, the agent, the handles, the dark primary hover), `COLORS` names a step per mode and `src/tokens.css` re-points only those tokens. The dark hover of a primary button deepens instead of lightening, since lightening took its white label to Lc 45.
