---
description: Use first for any question or task about this repo's code, features, rules or where something lives, before searching files. It answers from the brain (ignite, search, pack) and names the code files to open
argument-hint: <the question or task>
---
Question or task: "$ARGUMENTS". Answer it from the brain before you search the codebase.

1. `node brain/neurolane.mjs ignite --text "$ARGUMENTS"`. Read every fired line: why it fired, `now:` (what exists today) and `code:` (where it lives). Rules (concept neurons) apply to any change you make.
2. Nothing useful fired: `node brain/neurolane.mjs search <key words>`, then `expand <id>` on the best match. For depth on one neuron, `pack <id> --budget 4000`, and `read <id> --tier full` only for the one you will change.
3. Open the `code:` files those neurons name, and only search further inside or next to them. Don't sweep whole directories.
4. If you had to find something the brain did not know, add it once you're done (`update <id> ...` when a neuron is incomplete, `add` for a new capability), so the next session finds it without searching.
5. If the task changes code, continue with the change-lane protocol (the brain-change skill, or section 2 of the protocol in CLAUDE.md, AGENTS.md or GEMINI.md).
