# Releases

What each version of Stemma brought, in a designer's words, the newest first. When a release is made and what its notes hold is in [delivery.md](design/delivery.md); the version itself is in `src/core/version.js` and `package.json`.

## 0.2.0, 24 December 2026

The first release. It holds everything built since 11 December; what follows is mostly the work of the last week. The [README](../README.md) describes the whole editor.

### New

- **The chat can run almost every Stemma command.** A few steps stay yours: deleting a project or a saved sample, emptying the trash, dropping unsaved changes, writing an export, saving a skill, confirming tags and answering a question. The chat is told what you changed since it last looked, and stops once before it writes over a change it has not been told of. When a request is vague, such as "improve the v", it proposes and does not apply. It uses Claude Opus 5.6 unless you choose another model.
- **You can see and undo what the chat did.** Glyph cells are ringed where its last answer changed a glyph, each undo step says who made it, and one answer's edits can be undone together.
- **Inlines, hatching and flow lines are live.** An inline is a channel down each stroke, through its joins and, if you like, its ends. Hatching and flow lines fill a letter with lines. All three follow the outline as you edit, and Stemma can read an inline or hatching from an image.
- **The panes are redesigned.** The rail has seven panes in three groups. Selection shows the position of the selected node, handle or component in fields you can type in. The Glyphs pane has a filter, categories, colour labels and a list view, and Find lists its matches. The File menu has a light, a dark and a system theme.
- **`stemma triage` names every file that keeps a font from opening,** in one run and without changing anything.
- **Originals are kept.** When a save would lose part of a file that another program made, Stemma first puts the file in the project's `originals/` folder and says so. A zip of the project holds them too.
- **Select all, Copy and Paste work on outlines** with any tool in hand.

### Mended

- **Accepting a proposal no longer undoes your later work** on a glyph it shows, nor your later kerning. Stemma says what changed, and the proposal stays open.
- **In the browser, a save that is cut short is finished or undone by the next one.** The command line still has a fault here (below). A save also no longer writes one drawing over another's, and the browser asks before you leave a page with unsaved changes.
- **UFOs from other programs open as they are.** The drawing is found whatever its layer is called, and an open says which numbers it could not read.
- **A font saved with an empty name for an intermediate layer,** or with one that Stemma uses for smart layers, keeps that layer's drawing. The open gives the layer a new name and says so.
- **A drag edits only the glyph and master it started in,** also when the view or the scene changes on the way.
- **A number you type goes to the point you typed it for,** and an empty field changes nothing.
- **Accents move with their anchor** while you drag it, not only after an edit.

### Known to be wrong

- An accept can still replace what you did since to a glyph that the proposal does not show (#1014). A proposal that was saved and opened again does not count what you changed before that save (#975).
- When a save from the command line is stopped part way, because a file changed under it, the next save is refused and that session's edits are dropped. A rename can be left half done (#994).
- In a few cases an accept under a waiting sidebearing is refused though nothing would be lost (#1017).
- Copy leaves out a selected anchor without saying so, and copies the master's outline when an intermediate layer is in view (#992).
- Two copies of one project folder share their originals without saying so (#993).
- A designspace source whose layer is missing from its UFO is left out without a word (#989).
- A smart layer that you add can write over another program's layer, if that layer's folder has the name Stemma gives a smart layer's (#1013).
- Two kinds of damaged designspace open with a new id for every glyph and without the glyphs' own axes. The open says that the ids are new (#946).
- A value of the wrong type in a UFO can stop an export with a message that names neither the file nor the setting (#966).
- `export --ci` still passes some damaged files (#1006).
- An inline can miss an arm that is shorter than its stem is wide, as in Impact's 4 (#683).
- In a font of thousands of glyphs, an edit gets slower the more glyphs use the one in view (#991).

### Not tried

VoiceOver, Voice Control, a real pen, Windows, and Firefox and Safari themselves. The browser checks run in Chromium; a few things were also tried in WebKit, the engine Safari uses.
