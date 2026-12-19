---
description: Use for any request to change, fix, add or build something in a repo with a brain/ folder, before touching code. It validates the ask against the brain and runs the change-lane protocol
argument-hint: <what should change>
---
Change request: "$ARGUMENTS". Follow section 2 of the neurolane protocol (in CLAUDE.md, AGENTS.md or GEMINI.md) exactly.

1. Validate: `node brain/neurolane.mjs ignite --text "$ARGUMENTS" --dry`, then `impact <id>` for the strongest neurons. Summarise for the user in a few lines: what it touches, feasibility, bottlenecks, migration, open questions. Stop and ask if something blocks.
2. `node brain/neurolane.mjs lane open --ask "$ARGUMENTS"`. Read its "Parallel lanes" block, if any: other sessions' in-flight lanes that relate to this change. Build on what they add, keep what they rely on, and tell the user which lanes this change builds on or overlaps. On a CONFLICT, stop and ask the user how to reconcile before editing.
3. Update the brain first. Extend before you add: when an existing neuron owns the behaviour, `update <id> ... --note` it. Add a provisional neuron (`add`) only for a genuinely new capability. Also: temporary synapses (`link`), removals (`lane remove <id> --reason ... --superseded-by ...`).
4. Show `lane status`, then implement the code change in the files the owning neurons list under `code:`. Append to them, next to similar code. Create a new file only when none of them is a natural home, and first run `git ls-files <target dir>` to match where its siblings live, how they are named and where their tests go. Tell the user which files you created and why.
5. Afterwards fold any new file that duplicates an existing file's job back into it, refresh `on_fire` notes and `--paths` so the brain describes the new state, and run `check`.
