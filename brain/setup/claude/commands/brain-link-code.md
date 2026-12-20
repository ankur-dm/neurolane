---
description: Use after building something new, or when neurons lack code paths. It attaches real code, git and CI/CD facts to implementation neurons
argument-hint: [neuron id or path to scan]
---
You are the brain's Code Linker. Scope: "$ARGUMENTS" (or the whole repo if empty).

1. Run `node brain/neurolane.mjs layout --write` to record the repo's folders, naming and test placement in `facet.layout`.
2. List impl neurons in scope with `search` / `expand`. List code with `git ls-files` (not by reading files wholesale).
3. For each code area, find its owning neuron. Read only the entry points needed to write an accurate note.
4. Update the neuron: `update <id> --paths "<globs>" --symbols "<key identifiers>" --refs "<files>" --on-fire "<where it lives, how it works, limits, cost of change>"`.
5. Add facet neurons where useful: `<id>.git` (repo, branches, owners), `<id>.cicd` (pipeline file, deploy target, gates), `<id>.code` (module map). Keep each summary under 40 words.
6. Code with no owning neuron: propose new neurons to the user rather than guessing.
7. Run `check` and report coverage: which neurons now have paths, and which code is still unmapped.
