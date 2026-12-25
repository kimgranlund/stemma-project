# Stemma design system

Run `npm start` and open [the guide](http://localhost:5173/design-system/). The local server serves the source links too. The static editor preview copies only the app and its replay, so it omits this guide. The guide is a development reference. Its editorial sizes and page layout apply here only.

See the [design system handoff](HANDOFF.md) for the proposed handle comparison and reproducible measurements.

## Compare the editor prototypes

[Current Stemma, Noise and Stemma refined](editors.html) share an in-memory sample and the editor’s inspector and rendering code. Change a coordinate in any column or switch all details to Chat. The surrounding controls and chat examples are illustrative. These are design studies in dark mode. No project is opened or saved.

## Reopen a checked build

The [review record](index.html#evidence) separates two checked examples from other live samples, gaps and proposals. A development checkout is unverified. To check a named revision, use a clean checkout of that commit with the repo dependencies installed. Run from its root.

```sh
npx playwright install chromium webkit
node design-system/check.mjs
node design-system/verify.mjs
```

The last command prints the commit and a command to serve the result. Run that command and open the printed URL. Add `--port 5280` for a stable local port. The link includes the full SHA. Use Copy link in the moved proposal or Copy control link for the finished reply. Reopening requires the same review server. Rebuild from the same commit to check it again.

- [Build](build.mjs) reads committed HEAD, including the editor and replay data, into a temporary directory. It adds approved guide files and resolves omitted documents and checks against that revision. Source links on GitHub require repository access. The build never publishes a preview.
- [Verification](verify.mjs) runs [two replays](replay-check.mjs) in fresh contexts on Chromium and WebKit at 320 px. It checks acceptance and Undo, the finished mark and emulated media settings. It checks link destinations in the rendered view. Other examples, physical devices, assistive technology and public deployment are outside that result.
- [Serving](serve.mjs) reads the files into memory once. At startup it compares every path and SHA-256 digest, the revision and the build time with the local browser record. A different snapshot shows **Out of date**. A missing record shows **Unverified**. Restart to load any disk changes. Keep the temporary directory together, including the private `checked.json` beside `site/`. Use only your own trusted builds. This local check detects drift and provides no signature or independent attestation.
- To inspect one decision, follow **View evidence** → **Replay checks** → **Move before Apply**. The Light master should show 515, then 575 after Accept and 515 after Undo. The browser reads the status from `design-system/review.json` on the review server. It never needs access to the full digest list.

## Find a decision

| Question | Live guide | Owner | Check |
|---|---|---|---|
| How can I turn the edit into a still? | [Materials](index.html#materials) | [Sample timeline](materials.js), [renderers](plates.js) | Compare Before, Applied and Undo. [Save a mask](materials-check.mjs) |
| What does the same control do in each pane? | [Component library](index.html#kit) | [Host sheets](kit.js), [field](coordinates.js), [actions](specimens.js) | [Replay the host presets and keyboard edits](kit-check.mjs) |
| What changes before I accept? | [Proposal](index.html#proposal) | [Renderer](../src/canvas/render.js), [card](../src/ui/decisionCards.js), [panel](../src/ui/proposalsPanel.js) | Apply and undo, then compare Accept and Reject |
| How do I shape a letter or compare its white space? | [Type tools](index.html#type-tools) and [directory](index.html#tool-index) | [Studies](tool-studies.js), [catalogue](tool-catalog.js) | Drag the handle, switch the Boolean operation and compare counters in o and n |
| What distinguishes my selection? | [Colour](index.html#colour) | [Roles and pairs](../src/ui/uiColors.js), [material](../src/ui/uiMaterial.js) | Filter for `--selection`, compare with `--agent` on the canvas, change theme |
| Who selected this point? | [Ownership](index.html#ownership) | [Renderer](../src/canvas/render.js), [colour roles](../src/ui/uiColors.js) | [Match both sessions to the editor](ownership-check.mjs) |
| How does a floating panel separate from the page? | [Surfaces](index.html#surfaces) | [Material rules](../src/ui/uiMaterial.js) | [Compare live layers](surfaces-check.mjs) |
| Which part of Y takes focus? | [Field geometry](index.html#geometry) | [Coordinate hosts](coordinates.js), [pane fit](../src/ui/layout.js) | [Check measured bounds and transitions](geometry-check.mjs) |
| Why is a button taller than its text? | [Type and space](index.html#type) | [Geometry](../src/ui/uiGeometry.js), [type decision](../docs/design/ui-geometry.md) | Compare the measured lines with the slot and insets |
| What happens after a reply? | [Controls](index.html#controls) | [Presence](../src/ui/presence.js), [cell styles](../src/app.css) | Simulate an edit, end the reply, undo |
| How does Apply change under the pointer? | [Fill comparison](index.html#trace) | [Button styles](../src/app.css), [colour checks](../src/ui/uiColors.js) | Compare Rest, Hover and Held in all four appearances |
| What gets stored after Tab? | [Coordinates](index.html#coordinates) | [Selection](../src/ui/inspector.js), [Info](../src/ui/infoPanel.js) | Compare blank, incomplete and explicit zero edits in independent sessions |
| What happens if I delete a zero pair? | [Kerning](./?kerning=zero#kerning) | [Kerning pane](../src/ui/panels/kerning.js), [Proof](../src/ui/sceneViews.js) | Delete v o, hide kerning and undo the deletion |
| Which o changed the first gap? | [Alternates](./?alternates=class.2#alternates) | [Trace](../src/core/alternates.js), [Proof](../src/ui/sceneViews.js) | Change Applies, set the rule and compare origins with kerning off |
| Does the accent follow its base? | [Accents](./?accents=moved.bold#accents) | [Components pane](../src/ui/panels/components.js), [placement](../src/ops/component.js) | Compare top and _top in both masters and undo one move |
| Which letters still share an accent? | [Shared accents](./?shared=raised.bold#shared) | [Components](../src/ui/panels/components.js), [Info](../src/ui/infoPanel.js) | Turn one accent into outlines, move its source and compare ó with ń. |
| How much ink does a curve carry? | [Tension](./?tension=80.bold#tension) | [Tension slider](../src/canvas/tensionControl.js), [setTension](../src/ops/handle.js), [inkRunsAlong](../src/measure/ink.js) | Compare masters, release or cancel a drag, then reproduce the edit from the CLI. |
| Does a smooth join bend evenly? | [Continuity](./?continuity=80.g2.bold#continuity) | [Selection](../src/ui/inspector.js), [node type](../src/ops/node.js), [continuity](../src/measure/index.js) | Compare the constraint with the measured grade after grid rounding. |
| What moves with a node? | [Node drag](./?drag=80.bold.release.scale#drag) | [Select](../src/canvas/selectTool.js), [moveNodes](../src/ops/node.js), [ink](../src/measure/ink.js) | Compare three handle choices at the same height, including the turns at neighboring nodes. |
| Where is a value used? | [Inventory](index.html#inventory) | [Manifest](../src/ui/uiManifest.js), [reference scan](inventory.js) | Search by token or use and inspect the source |
| How do I use the Stemma mark? | [Logo and wordmark](index.html#identity) | [Two peaks](identity.js), [decision](../docs/design/ui-components.md) | [Rendered sizes and SVG downloads](identity-check.mjs) |
| What can carry into an identity? | [Origins](index.html#origins) | [Layout](../docs/design/screen-layout.md), [colour](../docs/design/ui-colors.md), [Noise study](../docs/design/noise-ui-study.md) | Check original scope before reusing a visual choice |

## Materials and motion

[Sixty units](index.html#materials) is an editorial study. It calls the proposal example’s shoulder edit on a separate Bold n, records the committed points by ID and checks that Undo restores the original. The two on-curve points n16 and n7 go from 515 and 425 to 575 and 485. Their handles move with them. Only the endpoints represent editor history. The intermediate frames, lighting, paper, sampling, repeats and ink are illustrations.

Choose a treatment, set the view and format, then press Play or scrub with the arrow keys. The clock has 144 intervals over six seconds. Frame 144 closes the loop. The static Applied view opens first. Use Copy frame link to return to the same paused frame. Use the same checked revision for consistent geometry. Stock isolates the base, Glyph mask exports black on transparency in Glyph framing and turning off Captions leaves the artwork clean. PNG output is 1920 px on the long edge. Print proof isolates one plate with its settings and notes for desktop review. It has no press profile or bleed.

## Component library

[Compare the two inspectors](./#coordinates) at 160, 240, 280 or 360 px. Both use the editor’s coordinate fields. Enter 525, clear Y and press Tab, then type 0 and undo. Escape cancels a draft.

Choose a family or search for a visible label such as Slider, Handle or Undo. The twelve drawings distinguish the families at a glance. Use the working examples below them to inspect the editor styles. Each link opens a starting state. Local drafts, slider values and command queries stay out of the URL.

| Task | Try in the library | Where to look |
|---|---|---|
| Decide and reverse | [Actions](index.html?kit=buttons.ready#kit) and [Agent decisions](index.html?kit=undo.later#kit) | [Button row](kit-controls.js), [card and toolbar](specimens.js), [checks](kit-check.mjs) |
| Compare edit scope | [Coordinates](index.html?kit=selection.blank#kit), [Segments](index.html?kit=segments.masters#kit), [Choices](index.html?kit=choices.split#kit) | [Host fields](coordinates.js), [keyboard groups](../src/ui/controls.js), [scope simulation](kit-inputs.js) |
| Set and read type | [Text entry](index.html?kit=entry.line#kit) and [Adjustments](index.html?kit=adjust.middle#kit) | [Proofs](kit-inputs.js), [endpoint checks](kit-inputs-check.mjs) |
| Follow a point | [Glyph cells](index.html?kit=glyphs.tiles#kit) and [Drawing marks](index.html?kit=drawing.handle#kit) | [Canvas and grid](kit-drawing.js), [owner and geometry checks](kit-drawing-check.mjs) |
| Navigate and recover | [Commands](index.html?kit=commands.proof#kit), [Navigation](index.html?kit=navigation.floating#kit), [Feedback](index.html?kit=feedback.failed#kit) | [Sample hosts](kit-shell.js), [keyboard checks](kit-shell-check.mjs) |

The palette matches real commands and only previews the choice. Pane placement, a failed preview and a reply are local simulations. Grid opens a width readout here. In the editor it opens the glyph. The drawing example explicitly redraws ownership on every change. See [Ownership](index.html#ownership) for the limitation on same-point changes in the editor.

[Pinned Info after clearing](index.html?kit=info.blank#kit) and [Selection after clearing](index.html?kit=selection.blank#kit) start with the same point and first move. Changing hosts keeps the chosen field preset. Copy preset link records a named starting state. Values typed into the live field stay in the disposable session. A frozen draft illustrates the moment before commit. Try the original preset to enter a different value.

Add a family to the [visual index](kit-index.js) and its examples to [the library](kit.js). Reuse editor controls and geometry. Include new runtime files in [the snapshot list](serve.mjs) and wire the checks into [the browser run](check.mjs).

The [Noise catalogue](https://github.com/kimgranlund/noise/blob/61f75e87f86f69adf4f31bb077a0f5b1b5be02cb/design-system/components.json) informed the arrangement by family, host, state, anatomy and keyboard route. The guide uses Stemma’s control implementations, tokens and specimens. No Noise runtime, font or stylesheet is required. Extend the [sheet](kit.js) from the inspector’s definitions and add a live replay and a failure or reversal to the [checks](kit-check.mjs).

## Interaction states

[Follow the focus](index.html?states=glyphs.3#states) pairs a working specimen with an independent sequence of frozen details. Choose Reset live example, then follow the keys beside the sample. The readout names the actual focus and two persistent states. The numbered strip shows the expected result after each step. Try [a master switch](index.html?states=segments.3#states), [Undo after Apply](index.html?states=buttons.3#states), [Escape from the palette](index.html?states=commands.7#states) and [retrying a failed preview](index.html?states=feedback.7#states). Copy step link opens the named step with a fresh live sample. It omits drafts, previous actions and the answer mask.

The [routes](key-routes.js) mount the same controls as the kit. [Step details](states.js) and [control states](state-matrix.js) illustrate individual parts. [Frozen previews](state-proofs.js) use the editor sheets in isolated roots. Attributes stand in for pointer and focus selectors. The higher contrast comparisons include the line material. The forced colour column previews authored overrides using the current system colours. Actual forced colours take precedence across the page.

[Keyboard checks](key-routes-check.mjs) follow focus after each action. [State checks](states-check.mjs) compare frozen and live faces, edges and geometry. [Editor checks](state-host-check.mjs) match the available grid width and compare the cells with a simulated completed reply, switch masters, dismiss View and the palette and check history. The guide places both command triggers together. The editor has them in separate bars. Button recovery and the problem log are local examples. The packaged review badge still covers only the two published replay scenarios.

## Keys and canvas

[Where does Right go?](index.html?keys=right#keys) compares two fresh copies of Bold n. Tab into Select on one and click Select on the other. Press Right. Compare the last focused control, the active tool, point ID, stored X and undo history. Try [Shift](index.html?keys=shift#keys), [returning from the palette](index.html?keys=palette#keys), [Space and pan](index.html?keys=space#keys), [Tab through points](index.html?keys=tab#keys) and [a number field](index.html?keys=field#keys). Copy exercise link saves the exercise. Reset both replaces both histories.

[The guide](keys.js) gives each [sample](key-sample.js) its own window for the editor’s [Select tool](../src/canvas/selectTool.js), [segmented controls](../src/ui/controls.js), [Info X input](../src/ui/infoPanel.js) and [command palette](../src/ui/cmdk.js). The samples limit canvas interaction to the listed keys and Space-drag. Palette choices only preview commands. Use click path simulates pointer entry for keyboard users. Escape outside the dialog leaves the sample toolbar for the palette button. Switching master selects n16 again.

[Paired checks](keys-host-check.mjs) compare real pointer and keyboard entry with the editor, including the actual curve before and after Undo. [Guide checks](keys-check.mjs) cover isolation, panning, a number edit, leaving the toolbar, theme and URL handling at 320 px.

## Spacing

Open [the two edits](./?spacing=all.light.result#spacing) to compare Bold n after a ten-unit nudge and a typed value of 60. Both Bold left sidebearings read 60. Light starts at 80, so it ends at 90 and 60. The proof shares a scale and origin across the samples. Each table also tracks the X coordinate of point n16.

[Start on the original outlines](./?spacing=all.light.start#spacing) and try the L fields, or [replay with All masters off](./?spacing=single.light.result#spacing). Each sample mounts the editor’s Spacing pane with its own temporary font and Undo history. Changing scope affects future edits. Replay both resets both histories and applies the two edits in that scope. The exercise link records scope, proof master and starting preset. Manual edits stay local.

[Guide checks](spacing-check.mjs) cover layout, links and independent edits. [Editor checks](spacing-host-check.mjs) compare the fields, stored metrics, outlines, repeated advances and Undo with the running editor.

## Kerning

Open [the original pair](./?kerning=start#kerning) and choose either numbered v o gap to inspect the winning row. Choose the same gap again to clear it. Each line targets its own master. The two occurrences share one record. The [sample](kerning.js) creates groups and pairs before opening an independent editor session, so Undo stops at the starting font.

Compare [zero](./?kerning=zero#kerning), [deleted](./?kerning=delete#kerning) and [Proof off](./?kerning=off#kerning). Loading a preset replays the steps up to that point, including the zero before deletion. Reset returns to the original pair. Copy example link shares the preset, without local edits or a project.

[Guide checks](kerning-check.mjs) exercise both masters, presets, selection, focus and reset. [Editor checks](kerning-host-check.mjs) compare the winning records, drawn paths and origins, total advances and edit counts against the real Proof scene.

## Contextual alternates

[After any default](./?alternates=class.2#alternates) replaces the first o and the final v in voov. [After the same one](./?alternates=repeat.3#alternates) replaces only the second o. The two [temporary alternates](alternate-sample.js) share their originals’ widths. Only v o has a kerning pair. Pick any position to compare the trace origin with the origin after kerning in both masters.

[Start without a rule](./?alternates=start.2#alternates) to build the mapping. Enter v o, fill from the .ss01 suffix and set the rule. The Trace text field is local to the pane. Clear it to follow the proof again. Loading an example replaces local edits. Links carry the loaded example and position. Undo in the repeat example restores the first rule and then removes it.

The [guide checks](alternates-check.mjs) exercise selection, drafts, links and focus. The [editor comparison](alternates-host-check.mjs) follows eleven states through the actual Alternates pane and Proof scene. This covers the editor’s simulation. Exported fonts need their own verification.

## Component anchors

[Start with aligned accents](./?accents=start.bold#accents). In both copies of ó, acutecomb starts at the top anchor of o. One binding stays live, the other uses that position once. The [sample](accent-sample.js) creates two temporary fonts before starting their separate histories.

[Move the base in Bold](./?accents=moved.bold#accents) or [move it in both masters and inspect Light](./?accents=both.light#accents). The proof shows the composite even when a pane visits a source. Fields target Bold. All masters extends the next offset edit by the same amount in each master. Decompose converts the selected placement to outlines in every master. Undo can restore its anchor. Links carry the loaded preset and proof master. Reset both clears the samples.

[Guide checks](accents-check.mjs) cover focus, guides, independent edits, decomposition, narrow layouts and links. [Editor checks](accents-host-check.mjs) compare both bindings with the editor, including offset drafts, source visits, placement geometry and the refusal to move a live accent directly.

## Shared components

[Start with both letters linked](./?shared=start.bold#shared). Follow Used in to oacute, decompose acutecomb and go back. Only nacute remains in the list. Both drawings still look the same. Select the source tip, set Y to 300 and press Enter. [Compare the Bold result](./?shared=raised.bold#shared). The source rises 115 units. The peak of ń moves from 735 to 850, while ó stays at 735. The source is enlarged and both letters share one scale.

The sample exposes Decompose on the accents and leaves both bases as components. Decompose always affects both masters. [Repeat with All masters](./?shared=both.light#shared) to see the same delta in Light, or [keep both linked](./?shared=shared.bold#shared). The proof switch leaves editing in Bold. Undo unwinds the point move and decomposition separately. Example links carry the preset and proof master only.

[Guide checks](shared-check.mjs) cover keyboard focus, layout, overlays, examples and links. [Editor checks](shared-host-check.mjs) compare actual paths, peak heights, tip coordinates, Used in, Back and Undo across 13 stages in a disposable session.

## Curve tension

[Begin with the original](./?tension=start.bold#tension), [flatten the curve](./?tension=40.bold#tension) or [compare both masters at 0.80](./?tension=80.both#tension). The live range edits segment s8 of the sample o by selecting its handle h7. The two readings show the fraction of the way each handle reaches toward the intersection of the tangents. The proof reads the upper right ink run at 45° from each center. These are distances along the line. The small proofs always show the three Bold references.

The local session keeps the unrounded preview separate from the committed glyph until release. Escape drops a preview, Undo reverses one edit and Original clears this exercise. Links store the two committed settings and the next edit’s scope. A link reconstructs the drawing in at most two operations. It omits earlier edits and any drag in progress.

### Reproduce the result

The CLI and function examples in the page follow the committed settings. This example creates a temporary copy of the sample, changes Bold in memory and measures both masters. Add `--save` to the last line to persist it. Replace `--master Bold` with `--all-masters` for both.

```sh
sample=$(node design-system/tension-sample.mjs) &&
node bin/stemma.mjs "$sample" -e 'edit setTension segments=s8 tension=0.8 --glyph o --master Bold' -e 'measure tension o/Bold/p1/s8'
```

The target is specific to this font. To inspect another, use `find o / Bold >> segment --as $curves` followed by `measure tension $curves`. The [session tools](../src/tools/modelTools.js) expose the edit and measurement. An MCP edit goes through proposal review. The ink run in the guide comes from the JavaScript function, separate from the CLI tension ratios.

[Guide checks](tension-check.mjs) cover keyboard and pointer input, links, recipes and layout. [Editor comparison](tension-host-check.mjs) reads both masters, the saved Bold path, handles, slider values, 45° ink span and Undo across eleven stages.

## Curve continuity

[Start with the sample o](./?continuity=start.bold#continuity). Setting segment s8 to [0.80 tension](./?continuity=80.bold#continuity) changes the two curvatures at the top node n8 without changing its horizontal tangent. Choose G2 in the actual Selection inspector. [Compare the result](./?continuity=80.g2.bold#continuity) with [0.75 after G2](./?continuity=75.g2.bold#continuity). The constraint applies to both masters. Position and tension edits target Bold. Switching to [Light](./?continuity=80.g2.light#continuity) changes only the proof.

The plots sample the two cubic segments on the same axes. The percentage compares their endpoint curvatures relative to the larger absolute curvature. The editor’s [measurement](../src/measure/index.js) grades a smooth join G2 below 1%. At 0.75 the solver places n8 near X 341.4963. After rounding to 341 the measured mismatch is 1.13%, so a G2 node reads G1. At 0.80 it rounds to 359 and reads G2.

Starting over clears the temporary edit history. Copy proof link replays the preset, up to 64 inspector changes and the displayed master. The CLI and session examples reproduce the steps on the original sample and measure continuity, X and Y. The CLI uses the same [temporary sample helper](tension-sample.mjs) as Tension.

[Guide checks](continuity-check.mjs) cover keyboard, layout, construction guides, proof links and command replay. [Editor checks](continuity-host-check.mjs) compare both drawings and the inspector at ten stages, including Undo and the rounding case.

## Node drag

[Compare three Select gestures](./?drag=80.bold.release.scale#drag). Each trial raises n8 on a fresh copy of Bold o. Drag a top square or enter a whole number from 1 to 120. The three drawings carry the top handles, leave them behind or scale and rotate adjoining handles. The last option is called `preserveCurvature` in the operation. Check the measured grade at the top and the turns at n11 and n5 before assuming that any join stayed smooth.

Switch from [preview](./?drag=80.both.preview.scale#drag) to [release](./?drag=80.both.release.scale#drag) and expand Light. In this sample the side turns match within each weight. The ink widths measure the filled spans on rays at 135° and 45° from the center, from counter to outer contour. The buttons replay a single trial from the original. Undo reverts the release. Escape during a pointer drag restores the previous comparison.

The proof link stores the amount, scope, stage and command choice. The CLI and session recipes reproduce one release on the original sample, even while inspecting a preview. [Guide checks](drag-check.mjs) replay the recipes, drag, cancel and inspect narrow layouts. [Editor checks](drag-host-check.mjs) drive Select with the real modifiers and compare both weights at each stage.

## Type tools

Use the [directory](index.html#tool-index) for an editor gesture, command, limited capability or proposal. Copy an entry link to reopen that entry. A study link opens its starting example. Both use fresh sample data. Shortcuts and example commands refer to Stemma in this revision.

Edit the [outline](outline-entries.js), [measurement](balance-entries.js) or [font](font-entries.js) guides for a new task. Give each a stable ID, a route, an action and an observable result. Confirm the source before promoting a proposal. The reference reads the screen manifest, view parts, operation registry, measures, treatments and export formats directly. Its operation examples describe the data shape and never execute from a URL. The [checks](type-check.mjs) compare the diagrams with the sample and with compiled CFF hints.

## How to extend the record

1. Find a dated decision and its scope. Follow the source to a working example and reproduce the state that matters. Keep the original evidence if a later change supersedes it.
2. Distinguish a recorded choice from an observation, a discrepancy or an open question. An example in the guide grants no approval. The menu label is an observed use of the name. An independent mark needs evidence of its own.
3. Use the editor implementation and read its values. Label simulated input. Keep each sample session disposable. Never open a project or write an editor preference here.
4. Check the corresponding product surface, the narrow page, the keyboard route and a relevant failure or reversal. Add a source link and a repeatable check.

## Replay a review

Copy link records the case, master, theme choice, surface and step. The guide reconstructs the sequence in [review.js](review.js) from a fresh sample. A new case, master or reset opens the pending proposal in Chat. Back and Forward restore the previous examples. An unsupported link explains the fallback. A System theme follows the viewer’s settings.

| Case | What to check in Bold |
|---|---|
| Original proposal | Apply moves the outer point from 515 to 575. Undo restores 515. Reject leaves 515. |
| Move before Apply | The dashes still show 575. The relative move applies from 525 to 585. Card Undo keeps the first move. |
| Move after Apply | Add 10 to reach the same outline. Undo the later move to 575 before card Undo can restore 515. |
| Point deleted | The required inner point is gone. No edit applies and the deletion remains. |
| Two glyphs | Only the advance width of o changes from 600 to 690. Undo restores 600 and keeps the deletion in n. |

The guide hosts the real chat card and Decisions list inline. It returns to Chat after a decision so you can inspect the outcome. The editor stays on the Decisions tab. The case picker, master switch, history strip and buttons to add and undo a later move belong to the guide. The example deliberately asks for review of a small edit, which the agent could normally apply directly. The command is a type sample. The guide makes no claims about compiled fonts, the shell, MCP, or identity assets outside the tracked editor.

## Inspect a control

Open [Controls](index.html#controls) and search for Undo. Chat Undo only acts on the card’s own step. Toolbar Undo takes back the newest edit. Apply and Accept find both decision surfaces. The palette search remains specific to colour roles.

The [inspector](inspect.js) measures the actual part before enlarging an inert copy. Bounds refer to the button, message, outline or cell itself. Focus and presence can extend beyond the box. The inspector uses [local specimens](specimens.js) with their own sample histories. Its toolbar button follows the editor recipe. The master switch is guide navigation. The [two-cell grid](cell.js) uses the editor’s grid and a simulated reply. Press Tab to enter, arrows to move focus and Space to select.

Copy control link records the selected control and state, including a reversed decision or selection of o. Search text, transient focus and pointer state stay out of the link. Wide pane samples scroll within the inspector on narrow screens. To add an entry, supply its search terms, owning source, states, keyboard route and selector, then exercise its real part and link in [the inspector check](inspect-check.mjs).

## Follow a selection

1. Start with [the same point in two sessions](index.html?owner=smooth.dark-contrast.off.0.0#ownership). Switch on monochrome. Show the proposed edit separately. Try [labels and rings on three nearby points](index.html?owner=dense.dark-contrast.ring.1.0#ownership). The guide adds those cues to the editor’s marks as an experiment. Each panel uses a fresh owner. An owner change on an unchanged set of IDs can leave the old colour in the running editor until the next draw.
2. Open [the command palette](index.html?surface=palette#surfaces). Peel back the layers. These frozen examples use the editor’s paint, with a local option for line treatment. The sRGB backdrop sample composites the two flat fills away from the glyph and shadows. Use the theme selector for the underlying page. A copied layer link keeps the layer and treatment, and follows the destination theme.
3. In [the narrow field proof](index.html?geometry=160.975.decimal.0#geometry), inspect the label, input, focus and spare text width. Type specimens never enter an editor field. Check the default panes just above and below each transition. The [browser test](geometry-check.mjs) covers narrow reflow. Native browser zoom, physical P3 hardware and assistive technology need separate testing.

## Trace a value

Open the role beneath a specimen to find its inventory entry. [Compare fills](index.html#trace) keeps transient states visible. Its selector changes only the source samples. The [pointer check](trace-check.mjs) reads the button in the browser and temporarily overrides each colour to distinguish aliases. The colour distances compare the two marks in sRGB and Display P3. Both fall below the project minimum in dark higher contrast.

[Coordinates](coordinates.js) reads the draft, stored values and history after each real edit. Try 525, Enter, clear the field, Tab, then Undo. Check [both hosts](coordinate-check.mjs) against the editor at the same pane width. A 160 px pane reproduces the editor’s tight fit. Use the internal scroller for wider examples on a narrow screen.

The [inventory check](inventory-check.mjs) compares exact foundation IDs and scoped scene and pane IDs with their owners. Expand the reference column to see other direct uses in the scanned stylesheets and material aliases. A reference locates a rule. The browser checks compare the effective styles on the examples. Review gaps include four tokens without a match and one used only by the guide in this scan. Check further before removing anything. A surface link demonstrates just the named detail.

## Checks

Run `node design-system/check.mjs` with the repo's Playwright and Chromium installed. It starts a loopback server on a free port with replay enabled. It exercises the sample, checks [replay and recovery](review-check.mjs), compares [matching controls](host-check.mjs) in 280, 360 and 480 px panes and verifies local links. Run `npm run check` for the repository checks.

## Two peaks handoff

Kim selected **06 A · Two peaks** for Build on 22 December 2026. The reference is the Poster proof at variation 62, revision `dt86tv`. It carries forward Two arcs and Equal bows, the recognisable S from Open turns and the frame from White curve. The eight other round-six drawings were unjudged. The guide uses A alone.

- **Construction.** Rotate one bow 180° about (16, 16) on a 32-unit grid. Keep the two visible points, black terminals and open centre ring in the colour drawing. The capital S in the name is the Inter letterform.
- **Logo.** Kim chose the closer pairing and asked for a heavier name on 22 December 2026. In the 380 × 128 logo, the symbol occupies the first 128 units. Set Stemma in Inter SemiBold 3.12 (600) at 64 units with its origin at (133, 87.2). After kerning, tighten St, te, em, mm and ma by 22, 22, 32, 35 and 25 thousandths of an em respectively. The [outlines](identity.js) serve the full logo and separate wordmark without a font download.
- **Compact logo.** Use the fitted 16 px mark at (0, 2) and the 8.96 px name at (18.25, 13.26) with normal kerning in a 54.25 × 20 box.
- **Starting values.** The poster colours and exponent-four squircle remain starting values. The guide header uses the full logo with theme ink and ground. The tab uses the fitted 16 px icon. The editor, OS icon and interface palette are outside this decision.
- **Proofs.** Use Poster on paper, One ink on white and Reverse on ink. Construction exposes the controls for study. Download buttons save the displayed drawings. The seven actual-size buttons always save the colour artwork. The ring is a painted fill. Check it against its intended ground.
- **Small sizes.** The triangles lose definition first. Use the fitted file at its named size and pair it with the name when recognition matters. No minimum size below 16 px has been established.
- **Check.** In [the guide](index.html#identity) switch through all four proofs and back. Check the two bows and centre at actual size on both themes. The [browser check](identity-check.mjs) checks the reference artwork, fitted sizes, header, tab and downloads for all four proofs. It does not establish recognition or print performance.
