# Writing rules a neuron can be checked by

A rule says what the product promises, in words its owner would agree with, not how one function works today.
Take it from intent: docs, changelogs, docstrings, setting names, messages shown to people, field names, and what
most places do. If one place does otherwise, write the rule the others follow and don't mention the odd one:
the check will find it.

Look for these, area by area:
1. A choice a person or a setting makes (opted out, disabled, limited, private): what must honour it, everywhere?
2. A stored value worked out from others (count, path, total, cached copy, "last used", search entry): what changes must refresh it?
3. States something passes through: what may happen in each state, and which states count as "still open"?
4. Two doors to the same act (web, API, bulk, command, background job): what must hold through all of them?
5. The same act for lookalike things (pages and snippets, images and documents, users and teams): what must hold for each?
6. Acting on many or on nested things: does each one get its own settings, or its parent's?
7. Who may see or do it, judged on which object, for lists, exports, previews and e-mails too?
8. Things usable once or until a time: when do they stop working, and in whose timezone and unit?
9. What a preview, count or warning promises: does the real action do the same?
10. When something is removed or changed: what depends on it and must be cleaned up or told?

Form: one sentence, one promise, with the code it lives in: names in `backticks` that are specific to it (a field, a
setting, a state, a rare helper) and @anchors (@Class.method, @function, @path/file.ext:name) for places that must
keep it. Name the places you know, and always the odd door out. Skip what any reader sees anyway (missing login
check, SQL injection) and anything true of all software.

Then fill the gaps: `rules --gaps` prints the functions that have something to get wrong and that no rule is about,
with what they say they are for ("" lines). Rules missed in training were mostly of these kinds:
- Every side view of a thing (its history, preview, usage, report, dashboard panel, export): same permission, same object, same states as the main one.
- A helper whose own description promises something exact ("the base model", "all active ones", "newest first"): that promise is the rule.
- The nested or second case of a rule already written for the first (children, drafts, other sites).
- A calculation with paired terms (left/right, width/height, start/end, in/out): which input belongs to which output.
