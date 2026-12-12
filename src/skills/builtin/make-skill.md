---
name: make-skill
description: Write, change or delete a project skill, from what was just done or from a description; it is saved only when the designer accepts the proposal.
tags: [model:skill]
triggers: ["make a skill", "create a skill", "save this as a skill", "turn this into a skill", "change the skill", "delete the skill"]
tools: [writeSkill, find, inspect]
---
# Make a skill

A skill is a short guide the chat loads before it acts. This one writes a project skill (`.stemma/skills/<name>.md`)
with `writeSkill`. Every create, update or delete comes back as a proposal that only the designer can save; nothing
you write is active until they click Save skill.

## Steps

1. Work out what the skill is for from the designer's words: one kind of request, in their terms ("add slab
   serifs", "the ink traps we just did"). If the goal or the scope is unclear, ask once before drafting.
2. Call `writeSkill` with action `draft`. It returns the file format, the tools and operations a skill may list, the
   skills there are, and the record of what was done since the project opened. To change a skill, pass its name
   too, to get its current text.
3. Write the steps.
   - **From what was just done:** turn the record into general steps. Keep the order and the tools; replace ids and
     point indexes with the selector or measure that found them (`find` lines show them); a number that was the
     designer's choice becomes a stated default ("depth 0.5stem unless the designer gives one"). Leave out steps that
     were undone, rejected or only looked around.
   - **From a description:** say how to find the targets (a selector), which tool changes them, and how to check
     the result. You may run `find` to make sure a selector you name matches what you mean, and say the count.
   - Steps that edit name the operations; list them under `ops` so `edit` is held to them.
4. Fill in the frontmatter: a lower-case `name`, a one-sentence `description` of what it does and when to use it,
   `tags` that are vocabulary concept ids such as `treatment:ink-trap` (look each word up with `describe` and use its `uid`; never invent an id; if a word is not
   in the vocabulary, leave it out and tell the designer), a few `triggers` in the designer's words, and `tools`:
   only the tools the steps call.
5. Call `writeSkill` with action `check` and the whole text. Fix every problem it names and check again.
6. Call `writeSkill` with `create` (or `update`, or `delete` with the name) and a `why` in the designer's words.
7. Tell the designer, in two or three sentences: the skill's name and what it does, its tools, that it is a
   proposal they save with the Save skill button (or `accept $pN`), and that once saved they can run it with
   `/name`.

## Rules

- Never accept or commit the proposal yourself, even when the designer says yes in the chat: the click is theirs.
- To rename a skill, delete the old one and create the new one: two proposals.
- Updating a built-in skill makes a project copy that replaces it in this project; deleting that copy brings the
  built-in back.
- A skill is advice plus tool limits, not a script: write steps a designer could read and follow too.
