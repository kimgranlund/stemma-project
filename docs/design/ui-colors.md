# UI colours: one generated system for the chrome and the canvas

Status: spec.
Purpose: The chrome's colours: one generated colour system of roles, its modes and the contrast floors it is held to.

Every colour outside a built font's own pixels is a token, and every token is a role of one colour system. The system is generated, not picked: `src/colors.css` comes out of the ui-colors design skill (Claude design plugin, `scripts/system.mjs`, read 15 December 2026) from the request in `src/ui/colors.request.json`. The app names its colours as roles of that system in `src/ui/uiColors.js`, and `scripts/build-tokens.mjs` writes them into `src/tokens.css` beside the lengths. `src/app.css` reads only the tokens; the lint check `raw-color` (rule U4) fails a literal colour anywhere else. Issue #378.

## The system

- **Modes.** Light and dark, each generated for its own scheme (never inverted), and a higher-contrast twin of each that the page takes on its own under `prefers-contrast: more` (Media Queries Level 5, https://www.w3.org/TR/mediaqueries-5/#prefers-contrast, checked 15 December 2026). The OS preference picks the mode; the classes `.light`, `.dark` and `.contrast-more` on the root force one.
- **Neutrals.** Three neutral families, generated separately: the ground (the page and the canvas), the surface (panes, bars, fields, menus) and the ink (text). All three are generated with no tint, as Figma's own interface is (the middle steps keep at most 0.005 OKLCH chroma, under half a just-noticeable difference), and their ends are pinned to Figma's: in dark the canvas #1e1e1e, the panel #2c2c2c and the ink #ececec (sampled from Kim's screenshot of Figma, 18 December 2026); in light the canvas #f5f5f5, the panel white and the ink #1e1e1e (assumed: the light theme was not sampled). The contrast modes pin the ink to black in light and white in dark.
- **Accents.** Twelve hue families of twelve steps each, every step placed at an APCA contrast against its mode's page. The primary is Figma's blue (#3f8ae2, sampled from the same screenshot) deepened at its own hue to #206ec4, where the page-coloured label holds 4.71:1 (a margin over 4.5:1; #2471c7 would hold 4.52:1), and pinned in both schemes; the secondary (the agent) is pinned to the app's purple #b04ad8 in light, and dark generates its own. Warning is orange, critical red, success green, info cyan.
- **Modes follow the OS.** `src/colors.css` also declares forcing classes (`.dark`, `.light.contrast-more`), but nothing in the app sets them, the elevation shadows follow the media query alone, and the app's tokens resolve on the root, so a forced class on the root or a subtree is not supported; `src/tokens.css` re-points its tokens under the media queries only.
- **Gamut.** sRGB values first, with a Display P3 upgrade under `@media (color-gamut: p3)` (Media Queries Level 4, https://www.w3.org/TR/mediaqueries-4/#color-gamut, checked 15 December 2026). Every value is an `oklch()` colour or an alias: nothing is mixed in the browser. The generator's P3 rules hold only the values that differ from sRGB in their mode, and its P3 rule for dark comes after its sRGB rule for dark with more contrast at the same specificity, so on its own the file shows 86 variables of that mode in plain dark on a P3 screen (issue #395, where it was 87; today the held primary label falls to Lc 12.8 there). `build-colors.mjs` appends a patch after the generated body that redeclares, for each contrast mode's P3 rule, what its scheme's P3 rule has and it lacks, at the contrast mode's sRGB value (`p3Patch` in `src/ui/uiColors.js`). Light needs none: its P3 scheme rule is `:where(:root)`, specificity 0. Once the generator redeclares those values itself, the patch comes out empty.
- **Size.** About 200 KB raw and 19 KB gzipped, one stylesheet with no build step. The request turns off what the app does not read (alpha steps, the tonal scale, the data series), which halves it. The app reads about 60 of its roughly 375 variables per mode; `build-colors.mjs` could emit only their alias closure, keeping the full file as the checked source. Left for its own change.

## How the app reads it

`COLORS` in `src/ui/uiColors.js` is the one home of the app's colour names: `--bg`, `--panel`, `--ink`, `--muted`, `--line`, `--accent` and its states, `--focus`, `--agent`, `--warn`, `--alert`, and the canvas's own: `--outline-stroke`, `--node`, `--node-stroke`, `--handle`, `--metric`, `--selection`, `--highlight`, `--anchor` and the path inspector's three segment kinds. Each is a role (`--panel` is the surface, `--muted` is `fg-muted`), so a regenerated system moves every rule at once.

A role can differ per mode where a mark needs another step of its ramp there. The selection is primary step 10 in light, 11 in dark (step 10 is too dark on the dark canvas) and 9 in dark with more contrast (11 would be nearly the ink); the agent, the handles, the inspector's segments, the dark primary hover and the hover row move the same way. Each such token is in a pair that checks it in every mode. A contrast mode falls back to its scheme, a scheme to light, and `src/tokens.css` re-points only the tokens that move, on the same media queries and classes as the system.

## The canvas, tuned for visibility

`PAIRS` is the contract the canvas and the chrome are tuned against: each foreground on its background, with a floor in APCA Lc (APCA-W3 0.0.98G-4g, https://github.com/Myndex/apca-w3, checked 15 December 2026), held in all four modes. The floors are Stemma's own, set by what each mark does, not read from APCA's font-size table: 90 for the outline (the thing being drawn), 75 for body text, 60 for labels, links, warnings and anchor names, 45 for placeholders and fine marks (a 1 px handle line, the 1.5 px ghost), 30 for spot marks (zones, cuts, inspector segments) and 15 for metric lines, which must be there but never louder than the drawing. APCA's own table asks more of text this small; Stemma's 11 to 13 px labels sit at 60 or above in light and dark, and the table below says where each pair actually lands. The contrast modes raise every floor by 15, to at most 90.

Three more tables hold what PAIRS cannot:

- A pair whose background is translucent, such as a selected row's tint, names `on`, the token under it; the pair is measured on the tint composited over it.
- `DISTINCT`: marks that must differ from each other, at least OKLab ΔE × 100 10 apart (five just-noticeable differences, one floor for every pair): the selection from the outline and from the agent, the handles from the outline, the inspector's three kinds from one another and from the agent.
- `STATES`: a control's rest, hover and pressed faces, at least ΔE 4 apart (two JNDs, the colour system's own hover threshold), so a press always shows.
- `DIMMED`: every mark `app.css` draws at an opacity, measured as painted (the token composited at that alpha over the page): context glyphs, faint handles, inspector segments, zone bands, placed cuts, the pen's and the probe's lines. A line mark has an Lc floor; a faint tint has a ΔE floor against the page instead, because APCA clips a faint mark to 0 on a dark page though it is plainly there. A mark that would fall under its raised floor in a contrast mode takes its full colour under `prefers-contrast: more`. `test/uiColors.test.js` fails a rule that dims a colour and is not listed.

Measured from `src/colors.css` (`node scripts/build-colors.mjs --report`), APCA |Lc| per mode:

| Pair | Floor | Light | Dark | Light, more contrast | Dark, more contrast |
|---|---|---|---|---|---|
| `--ink` on `--bg` | 75 (90) | 97.7 | 93.6 | 100.1 | 106 |
| `--ink` on `--panel` | 75 (90) | 103.6 | 91.2 | 106 | 103.6 |
| `--muted` on `--panel` | 60 (75) | 92.8 | 71.2 | 99.8 | 93.9 |
| `--muted` on `--bg` | 60 (75) | 86.8 | 73.6 | 93.8 | 96.3 |
| `--subtle` on `--panel` | 45 (60) | 80.7 | 61.3 | 91.9 | 69.8 |
| `--accent-ink` on `--accent` | 60 (75) | 73.7 | 73.7 | 78.3 | 77.2 |
| `--accent-ink` on `--accent-hover` | 60 (75) | 81.9 | 86.5 | 87.5 | 84.9 |
| `--accent-ink` on `--accent-active` | 60 (75) | 89.9 | 76.7 | 96.1 | 92.6 |
| `--agent-ink` on `--agent-solid` | 60 (75) | 78.4 | 80.4 | 77.8 | 77.4 |
| `--ink` on `--accent-subtle` | 75 (90) | 86 | 89 | 93.6 | 100.6 |
| `--ink` on `--panel-hover` | 75 (90) | 90.7 | 86.6 | 98.9 | 102.1 |
| `--ink` on `--panel-active` | 75 (90) | 75.2 | 76.7 | 91 | 98.2 |
| `--muted` on `--panel-hover` | 60 (75) | 79.8 | 66.6 | 92.6 | 92.4 |
| `--accent-text` on `--panel` | 60 (75) | 92.3 | 66.5 | 99.4 | 91.5 |
| `--alert-ink` on `--alert` | 60 (75) | 76.4 | 85.8 | 77.5 | 79 |
| `--alert-text` on `--panel` | 60 (75) | 89.2 | 70.2 | 98.9 | 92.1 |
| `--warn` on `--panel` | 60 (75) | 90 | 70.8 | 99.4 | 92 |
| `--warn` on `--bg` | 60 (75) | 84 | 73.2 | 93.5 | 94.4 |
| `--focus` on `--panel` | 45 (60) | 92.3 | 66.5 | 99.4 | 91.5 |
| `--focus` on `--bg` | 45 (60) | 86.3 | 68.9 | 93.5 | 93.9 |
| `--inverse-ink` on `--inverse` | 75 (90) | 99.5 | 92.4 | 101.3 | 103.6 |
| `--line-strong` on `--panel` | 15 (30) | 53.3 | 39.2 | 63 | 44.7 |
| `--ink` on `--row-selected` over `--panel` | 75 (90) | 94.4 | 88.9 | 93.6 | 104.3 |
| `--selection` on `--row-selected` over `--panel` | 30 (45) | 74.3 | 64.2 | 77.1 | 75.3 |
| `--ink` on `--row-selected` over `--bg` | 75 (90) | 89.2 | 91.7 | 93.6 | 104.3 |
| `--selection` on `--row-selected` over `--bg` | 30 (45) | 69 | 66.9 | 77.1 | 75.3 |
| `--outline-stroke` on `--bg` | 90 (90) | 97.7 | 93.6 | 100.1 | 106 |
| `--node-stroke` on `--node` | 90 (90) | 103.6 | 91.2 | 106 | 103.6 |
| `--handle` on `--bg` | 45 (60) | 74.4 | 53.6 | 84.3 | 76.8 |
| `--metric` on `--bg` | 15 (30) | 41.9 | 30.2 | 49.8 | 34.4 |
| `--metric-strong` on `--bg` | 45 (60) | 86.8 | 73.6 | 93.8 | 96.3 |
| `--selection` on `--bg` | 45 (60) | 77.5 | 68.9 | 83.6 | 77.1 |
| `--selection` on `--node` | 45 (60) | 83.5 | 66.5 | 89.5 | 74.7 |
| `--agent` on `--bg` | 45 (60) | 73.9 | 54.3 | 82.9 | 77.4 |
| `--highlight` on `--bg` | 30 (45) | 61 | 36.4 | 73.7 | 79 |
| `--anchor` on `--bg` | 60 (75) | 83.2 | 72.6 | 93 | 94.5 |
| `--segment-line` on `--bg` | 30 (45) | 72.9 | 54.3 | 84.7 | 77.1 |
| `--segment-cubic` on `--bg` | 30 (45) | 73.4 | 54 | 84.3 | 80.7 |
| `--segment-quadratic` on `--bg` | 30 (45) | 50.7 | 77.9 | 54.3 | 78.9 |

What moved on 15 December 2026, against the old hand-picked values (measured the same way; the table above is current): the handle colour was one grey (#8a8a93) in both schemes, Lc 55.8 on the light canvas and 38.9 on the dark one, under the 45 a 1 px line needs; it is now neutral step 10, Lc 73.5 and 54.4. Metric lines were Lc 24.6 on light and 9.4 on dark, under the 15 floor; they are 40.2 and 28.8. The dark selection (#6b9bff) was Lc 48.6; primary step 11 is 71.9 and still blue enough not to read as the outline. The inspector's segment colours, the saved dot, the anchors and the dialog backdrops were literals that no dark mode touched; they are roles now (the quadratic segment is amber, so the inspector never paints in the agent's purple). The pen's marks and the ink bounds drew in the accent, Lc 36.8 on the dark canvas for a 1.5 px line; they take the selection. The person's chat lines were body text on the solid accent, Lc 62.8 in dark against a body-text floor of 75; they are a tint of the accent under the ink.

## Misses, reported as found

`KNOWN` lists the misses measured and accepted, each with the value it had; `build-colors.mjs --check` fails on any other miss, on a listed one that worsens by more than 0.5, and on one that no longer happens. One is left, in the dark mode with more contrast, where every accent step that clears the raised floor sits close to the ink:

- The selection and the agent's marks are ΔE 8.4 apart against 10. Blue and purple converge near the ink; the agent's ghost outline is also dashed, so the two are told apart by shape as well.

The same miss holds on a Display P3 screen and is listed again under the P3 environment's name (`dark-contrast p3 …`) at ΔE 9.3. The Figma greys of 18 December 2026 cleared the other two (the handles against the outline, and the held ink), since the contrast modes now pin the ink to black and white. The P3 upgrade widens chroma and leaves lightness alone, so it neither causes nor cures them.

The generator's own report for the request (18 December 2026): no contrast pair under its threshold in light, dark or light with more contrast, one in dark with more contrast (`fg` on `bg-selected-multiple`, which the app does not read); surface against page ΔE 2.98 in light and 5.81 in dark; seven hover pairs under ΔE 4 in light (`bg-muted` and six `*-subtle` hovers, none of which the app reads; its own states are held by `STATES`); the dark primary pin is out of the contrast order (Lc 28.5 against step 9's target of 54), kept so that its label holds 4.5:1. The page tones are set to the pins (`toneMax` 96.5, `darkTone` 11.5), so the accents are placed against the page they sit on. The generator solves labels with its own APCA, which works on tones and reads more lenient than APCA-W3 for light labels; the request asks it for 78 on solids in the contrast modes so that the labels clear 75 by APCA-W3 too.

## Regenerating

```sh
node <ui-colors>/scripts/system.mjs --request src/ui/colors.request.json --out /tmp/colors
node scripts/build-colors.mjs --from /tmp/colors
node scripts/build-colors.mjs --check
```

The generator is not in this repo, so CI never runs it. `--from` refuses an output made from another request, stamps `src/colors.css` with the sha256 of its request and of its body, and appends the P3 patch derived from that body; `--check` then proves, with no generator at hand, that the body is unedited, made from the request as it is now, that the patch is the one the body gives, that no variable shows another mode's colour on a P3 screen, and that every pair holds.

## Checks

- `npm run validate` runs `build-colors.mjs --check` and the lint check `raw-color` (U4). Its negative control flags a hex, an `rgba()` split across lines, `color-mix()`, an inline `oklch()`, a named colour in any case (`Tomato`), a canvas `fillStyle`, `setAttribute('fill', …)`, an SVG `stroke="#…"` and an `element.style` colour, and leaves alone comments, `white-space`, an animation named `red`, a font called Black, `url(#id)`, `currentColor`, the forced-colours system colours and a `raw colour:` line. Two literals stay, each marked: the white a sketch is flattened onto and the red ring in a picture for the model, which are pictures, not chrome.
- Every pair is measured in eight environments, the four modes on an sRGB and on a Display P3 screen, each resolved as the page resolves it: the file's media rules, by specificity then order, on a root with no class (`environmentsOf`). A P3 screen is measured on what it shows: each colour converted to linear Display P3 through XYZ and clipped to P3, APCA's luminance with the P3 coefficients of apca-w3's `displayP3toY`, compositing in P3's encoded channels (an unverified assumption about how a browser composites a P3 page, carried over from the sRGB check), and ΔE through XYZ back to OKLab. The generator weighs P3 by WCAG's luminance instead (`system.mjs`, `toneP3`), which differs in the fourth decimal. `p3Leaks` fails any variable a P3 screen shows in another mode's colour; the intended value comes from the generated rules alone, so it checks the patch rather than repeating it.
- `test/uiColors.test.js`: APCA against the published APCA-W3 values, the cascade on a hand-written fixture, the generated body alone failing with 86 leaks and the held primary label at Lc 12.8 (the negative control for #395), the patch as derived and a dropped line of it leaking again, every token resolving in every mode, every pair at its floor with a broken system as the negative control, a known miss that worsens failing, every dimmed rule in `app.css` listed in `DIMMED` and its more-contrast alpha in the stylesheet, the per-mode fallback, and every `var(--…)` in `app.css` declared.

## Decisions

- **2026-12-15. One generated colour system, light and dark, with a higher-contrast twin of each.** Kim asked for the colour pass of the UI overhaul (issue #378) with the ui-colors skill. The skill's default dim mode is left out: the app has no use for a third dark. The contrast twins follow the OS setting with no control in the app.
- **2026-12-15. The app's colours pinned, not redesigned.** The page, panel and ink of both schemes and the light primary and agent colours are anchors, so the app reads as it did; the system fills in every step between, and dark generates its own accents. A brand-exact dark accent was not asked for.
- **2026-12-15. APCA is the contract, held in code.** The generator reports contrast and never fixes it, so the app holds its own pairs: `PAIRS` and `DISTINCT` in `src/ui/uiColors.js`, checked in every mode by `npm run validate`. A miss is fixed by another role or a regenerated system, or accepted in `KNOWN` with its reason; a hex never patches it. WCAG 2 ratios are no longer quoted in comments.
- **2026-12-15. Text floors raised to 60.** The request sets the generator's text threshold to 60 (75 in the contrast modes) instead of its default 45, since Stemma's text is 11 to 13 px; the contrast modes' labels on solids were solved for 75 (raised to 78 below). Raising the light and dark solid floor to 60 too was tried and dropped: it pushed every dark step 9 below step 8 (Lc 15 on the page), so dark solids vanished.
- **2026-12-15. The generated file is committed with a stamp, not regenerated in CI.** The generator lives in the design plugin, outside this repo and its no-dependency rule, so `build-colors.mjs` never runs it; the header's two hashes make a hand edit or a stale request fail instead.
- **2026-12-15. A role can differ per mode.** Where one step cannot serve a mark in every mode (the selection, the agent, the handles, the dark primary hover), `COLORS` names a step per mode and `src/tokens.css` re-points only those tokens. The dark hover of a primary button deepens instead of lightening, since lightening took its white label to Lc 45.
- **2026-12-15. The independent review's findings, fixed in the same PR.** A Fable review found no blockers and seven things to fix: `raw-color` missed named colours, `color-mix()`, multi-line values and script-drawn colours (rewritten, with a ten-file negative control); opacity was an unchecked channel (`DIMMED`); painted pairs were missing (the chat lines, labels on the pressed and agent fills, text on a hover row); the dark hover equalled pressed (`STATES`, dark hover is step 8); `KNOWN` was keyed by name only (it now holds the measured value); the floors were described as APCA's own (they are Stemma's, said so); and the forcing classes were half-wired (dropped from the tokens; the app follows the OS).
- **2026-12-15. One ΔE floor for every distinct pair.** The first floors (12, 15, 20) were fitted to what the first system measured; every pair now holds ten, five JNDs, and the two that miss in dark with more contrast are listed with their values.
- **2026-12-15. Labels on solids solved for 78 in the contrast modes.** The generator's tone-based APCA read 75 where APCA-W3 read 73.9 and 74.8; asking it for 78 clears 75 by both, and both entries left `KNOWN`.
- **2026-12-15. The dark accent pinned darker, and the browser smokes read any colour.** The browser smokes (`scripts/layout-smoke.cjs` and the others that share `scripts/smoke-contrast.cjs`) parsed only `rgb()`, and the computed colours of this system are `oklch()`, so every smoke stopped at its first contrast report. The helper now draws each colour on a 1 × 1 canvas and reads back sRGB bytes. Running them again showed the dark accent's white label at 3.35:1 by WCAG 2, under the 4.5:1 those smokes hold text to (APCA Lc 62.8, over Stemma's floor of 60): the generated dark solid sat lighter than the light one. The primary anchor now pins dark to #3460d8, so the dark solid's label reads 5.05:1 and the smokes pass in both schemes.
- **2026-12-15. A held neutral face, and states per delineation.** The components pass (issue #380) adds `--panel-active` (`bg-muted-active`; surface step 3 in the contrast modes) for a neutral button or row held down, with its ink as a text pair. `STATES` now says under which delineation its faces are painted: the neutral button's three faces under fill, and under line (the contrast modes) the page against the held fill, since hover there is a ring. The held ink reaches Lc 89.9 and 87.7 in the contrast modes against 90; both are in `KNOWN`, because the next surface step that clears 90 sits within ΔE 4 of the page and a held face lasts only while the pointer is down.
- **2026-12-15. Dark hover goes deeper.** A pressed segment now shows its hover (the components pass), and dark's hover was step 8, which puts the white label at 3.16:1 by WCAG 2, under the browser smokes' 4.5:1. Dark's hover is now the darkest solid (8.48:1) and its press step 6 (5.59:1), told apart by chroma; light and the contrast modes are unchanged.
- **2026-12-15. Small solids take the deeper step.** The repaired browser smokes found the problem count's white on the critical solid at 3.53:1 in light and 3.80:1 in dark, and the agent's note numbers at 4.0 and 3.33:1, under their 4.5:1 (APCA passed at 60). `--alert` and `--agent-solid` now take the family's hover step in light and its active step in dark (5.02 and 7.19:1; 5.56 and 5.72:1); the contrast modes keep step 9, which already passes.
- **2026-12-15. The P3 gap closed in the repo, and the check reads the page's cascade.** Issue #395: on a P3 screen in dark with more contrast, 87 variables fell back to plain dark. The generator is in the design plugin, outside this repo, so its body stays as it came out (byte-identical when regenerated from the request today) and `build-colors.mjs` appends a derived patch after it; regenerating with an sRGB target only was rejected, since it drops the P3 upgrade in every mode to fix one. The check used to read the forcing-class blocks, which the app never sets, and never the P3 section; it now resolves the media cascade in all eight environments, so a gap like this one fails `npm run validate`. The generator should still redeclare those values itself; then the patch is empty. A Fable review of the plan moved the patch to a set difference on the generated rules, independent of the cascade the check uses, and the leak test onto the whole cascade; its review of the work asked for the patch to start from the sRGB contrast rules, so a P3 contrast rule the generator leaves out entirely is covered too.
- **2026-12-16. A selected row is a pair, measured as painted.** Fable's review of PR #457 found the Layers pane's selected shape painted in `--selection` as text, close to invisible in dark and in no pair. A selected row (the Layers pane's shapes, the Table scene, ⌘K) now takes `--row-selected`, the selection's tint (opaque `primary-2` in both contrast modes), with a 2 px edge in `--selection`, since `--accent` on the tint was Lc 20.5 in dark. A pair whose background is translucent names `on`, the token it is painted over, and is measured on the two composited. Under `prefers-contrast: more` the panes, cards and overlays take the page's face (`src/tokens.css`), so each row pair is held over `--bg` as well as over `--panel`. Fable's second review found the ink on the tint over `--bg` at Lc 88.9 in light with more contrast, under 90, and the tint in dark with more contrast at 86.7; there the row takes the opaque `primary-2` instead, which holds the ink at 93.2 and 93.4 over either face, rather than a miss in `KNOWN`.
- **2026-12-18. Figma's greys and blue as the baseline.** Kim asked for the app shell to take Figma's interface as its baseline (colours, borders, button colours) on the explore page of 18 December. The three neutral families are untinted, pinned to Figma's canvas, panel and ink sampled from Kim's screenshot (light assumed, not sampled); the primary is Figma's blue at its own hue, deepened to #206ec4 so the label on a primary button holds 4.5:1, which Figma's own #3f8ae2 does not (3.24:1 with the page-coloured label #f5f5f5, 3.53:1 with white). The contrast modes pin the ink to black and white, which cleared three accepted misses. Supersedes the 15 December decision to pin the app's old colours.
