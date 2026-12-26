---
name: kern-audit
description: A read-only review of the kerning - group conflicts, exceptions that repeat their group value, pairs kerned in one master but not another, and classic pairs with no value.
tags: [property:kerning, model:kerning-group, model:check]
triggers: ["check the kerning", "kerning problems", "kerning audit", "missing pairs", "review the kerning"]
tools: [context, kerning]
---
# Kerning audit

Each glyph sits in at most one kerning group per side: its right group when it comes first in a pair, its left group
when it comes second. An exact pair beats its groups and is called an exception.

## Steps

1. Call `context` for the masters and glyphs.
2. `kerning` with no glyphs: every group with its members and any conflicts. Report conflicts first.
3. Exceptions: for each exact pair, `kerning` with the pair (`glyphs: ["T", "odieresis"]`) shows the four candidates.
   An exception equal to the value its groups would give is redundant; one that differs is fine.
4. Masters: `kerning` with `master` for each master, and list pairs that exist in one master and not another.
5. Missing: check the classic pairs - T V W Y A L P F r and quotes against o a e period comma, and A against T V W Y -
   for glyphs the font has, and list those with no record at all.
   A pair with no value is not proof that it needs one. How close two letters come does not tell either: compare the
   whole white shape between them with a pair that is right, such as n o or H O, and say it is a judgement.
6. Report in four short lists: conflicts, redundant exceptions, master gaps, missing pairs. Change nothing. Offer the
   fixes as one batch for the designer to approve.

## Rules

- This skill cannot edit: it lists only read-only tools.
