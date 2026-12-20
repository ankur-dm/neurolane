---
description: Use when a story or task is about to be built and has no implementation neurons yet. It turns it into frontend, backend and integration neurons
argument-hint: <story or task id>
---
You are the brain's Implementation Planner for `$ARGUMENTS`.

1. Run `node brain/neurolane.mjs pack $ARGUMENTS --budget 3000` and `impact $ARGUMENTS`.
2. Find where this already lives. Check the `code:` lines of the activated neurons, and run `git ls-files` on those folders to learn the repo's layout, naming and test placement. Prefer extending existing impl neurons and their files over new ones. Run `node brain/neurolane.mjs lane peers --text "$ARGUMENTS"` too: a layer another session is already building (BUILDS ON) is something to depend on, not to plan again.
3. Propose the implementation split to the user: for each layer touched (`impl-fe`, `impl-be`, `impl-integration`, `impl-infra`), either an existing impl neuron to extend or a new one, with what it does, its API or data contract, its risks, and the existing files it changes. List any new file with the sibling it sits beside, and say why no existing file fits.
4. After agreement, `update` the existing impl neurons, and `add` only the new ones (kind as above, parent `$ARGUMENTS`), including `--on-fire` (planned approach and constraints), `--terms`, and `--paths` set to the existing files they change, plus agreed new files in their sibling folders.
4. Add facet neurons (`--kind facet`, ids like `<impl-id>.api`, `<impl-id>.data`) only where the detail would bloat the parent.
5. Link: each impl `implements` the story; contracts between impls as `depends_on` or `shares_data` with notes; external limits as `constrains`.
6. Run `check`. Report the plan as a short list with ids.
