---
description: Use first for any question or task about this repo's code, features, rules or where something lives, before searching files. It answers in one call (ask) with the owning neuron, the exact code lines and the notes, then names what to open
argument-hint: <the question or task>
---
Question or task: "$ARGUMENTS". Answer it from the brain before you search the codebase.

1. `node brain/neurolane.mjs ask "$ARGUMENTS"`. One call gives the code lines (`at file:line`, what they call, their comment), the neuron that owns them, the sentences of its notes that answer, rules and links. Open the `open` range first. If the answer isn't there, pick from the `link` and `more` lines before you grep. Where it says the code changed after the note was written, trust the code. Where it says low confidence, check before relying on it.
2. For a task rather than a question, also read the fired lines from `ignite --text "$ARGUMENTS"`: `now:` (what exists today), `code:` and `at:` (where it lives). Rules (concept neurons) apply to any change you make.
3. Still missing something: `search <key words>`, then `expand <id>` on the best match, or `pack <id> --budget 4000` for depth. Only search the code inside or next to the files these name. Don't sweep whole directories.
4. If you had to find something the brain did not know, add it once you're done (`update <id> ...` when a neuron is incomplete, `fact <id> "... @symbol"` for how a specific function behaves, `add` for a new capability), so the next session finds it without searching.
5. If the task changes code, continue with the change-lane protocol (the brain-change skill, or section 2 of the protocol in CLAUDE.md, AGENTS.md or GEMINI.md).
