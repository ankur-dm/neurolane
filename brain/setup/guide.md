# Guide: the details behind the short protocol

Open the section you need; nobody has to read this from top to bottom. The short version agents work by is `protocol.md` (the block in CLAUDE.md, AGENTS.md or GEMINI.md).

This repo keeps a neural knowledge graph in `brain/`: neurons (vision → domains → epics → stories → tasks → frontend/backend/integration code, plus facets such as git, CI/CD and code) joined by weighted synapses. Use it to keep your context small: read summaries first and open deeper only where you need to.

**Use it on every task, without being asked.** Questions, reviews, plans, fixes and features all start here: neurolane was installed so nobody has to say "use the brain". Before your first code search or file read, read the brain's notes for the ask (hooks inject them) or run `node brain/neurolane.mjs ignite --text "<the ask>"` yourself. When you hand exploration to a subagent, tell it to start from the brain too.

All commands below run with `node brain/neurolane.mjs <command>` from the repo root, in any agent that can run a shell command. Run `help` to see them all, and `version` to see which neurolane release is installed.

## 1. Start from the brain, not the codebase

- **With hooks** (Claude Code, Codex, Gemini CLI, Copilot CLI): a `[brain] Neurons fired` block arrives when your prompt or a file edit matches neurons, a one-line pointer next to a code search the brain already covers, the notes again after the context is compacted, and the same notes for subagents. Read them before searching code. `doctor` shows whether the hooks really run.
- **Without hooks** (any other agent): at the start of every ask run `ignite --text "<the ask>"`, and after editing a file run `ignite --files <path>`. The output is the same block.
- Each fired line says why the neuron fired and what exists today (`now:`). If nothing fired, run `overview`, `search <words>` or `expand <id>`. Use `pack <id> --budget 4000` to load the context for a job, and `read <id> --tier full` only for the neuron you're actually changing.
- **Many team rules (more than 40):** notes are picked by matching words, so they miss a rule that binds for a reason the request doesn't name. `rules --titles` lists every rule by title, about 8,000 tokens for 1,000 rules. Read it once per session before you write code, choose by meaning for every step of the job, and read your choice in one call: `read <name> <name> ...`. The prompt hook says when a brain is that large.
- **A question gets one call:** `ask "<question>"` (where is, how does, why, what depends on). It returns the exact code lines (`at file:line`, what they call), the neuron that owns them, the sentences of its notes that answer, rules and links, and an `open` range. It says when the code changed after the note was written (trust the code there) and when it isn't sure. Fired notes carry the same `at:` lines. Open those lines instead of grepping.
- **A review gets one call too:** `review` (or `review --base <ref>`) reads the diff against where the branch left main and lists each changed definition with its callers, the calls it can show no longer fit the signature they call (or that call a removed function), the facts the change likely breaks and those to confirm, and the owning neurons and rules. It checks signatures and names, not behaviour: a changed default, value, order or message is yours to find in the diff. Work through its `CALLS NOT CHECKED` and `CHANGED BUT NOT READ` lists too: those are calls it couldn't resolve and files it can't read, so no reported break is not an all-clear.
- **A release, or a diff too big for one reader:** `review --split [n] --base <ref>` cuts it into even parts, one per agent. Each changed place comes with the unchanged code that relies on it: uses, same-named definitions, and names the change took away that other code still says. Changes of layout, types or imports only are left out. Give each part to its own agent, which runs `review --part <number>` until it is done; `review --left` names what no agent was shown. Check each finding in the code before you report it.
- **What the product should obviously do:** `tables` lists every table with how many places make, change and remove its records; `tables <name> ...` puts what a table promises (columns, rules, what points at it) beside those places. Derive from the declaration what must hold when a record is made, read, changed and removed, before reading how the code does it, and write the doubtful ones as small tests in the project's own tools. `checks run "<test command>" --with <test files> --base <older ref>` runs them on this code and on the older version: failing on both is a bug nobody knew, failing only now is a regression. Checks are kept in `brain/checks.json`; `checks run` alone runs them all again after a later change.
- **A fault hunt by several agents:** `probe start --base <ref>` (a release) or `probe start [folder ...]` (the product as it is, grouped around its tables) puts the code on pages. Three strong readers each go through all of it with another question (`probe pass a|b|c`) and only file suspicions; judges that read none of it before prove or refute each one with `probe judge`. `probe report` says what is real, what was refuted and why, and what nobody read. What was read and refuted is kept in `brain/checks/`: commit it, and the next hunt starts with what changed since. The `brain-probe` skill has the steps. In our tests it found as many hidden bugs as three plain strong agents with a checker (32 against 31 of 32), so use it for the record and the coverage, not instead of a review.
- **How the system starts:** the brain records it in `facet.boot` when it is built (`init`; refresh with `boot --write`), and `check` says when it no longer matches the repo. `boot` shows it live: it reads the launchers whose format it knows (Dockerfile, Makefile, shell and npm scripts, compose, CI steps, Kubernetes and others), searches the remaining files for commands that start this repo's code, and follows each start command through the launchers it calls (`CMD` -> `./start.sh` -> `make run` -> `python -m app`) to the code, plus mains and server starts in the code. Then it lists the modules loaded and definitions called on the way up, the env vars read there (required when read with no default and not tested first) and the compose services. What it could not work out is listed, not dropped: commands not traced to code, files that hold commands but fit no known format, files it could not read. Working those out is your job when you build or refresh the brain: open them, find what really starts, and record that (and any start the repo can't show, such as a cloud console or a deploy repo) with `boot add "<command or file>" --why "..."` (brain/boot.yaml). `review` puts breaks on that path, new required env vars and changed startup config first, under STARTUP PATH.
- **Self-attack, when main can't be trusted:** `attack` treats the code as possibly broken and needs no diff. It finds the use cases the code implements (routes, commands, jobs, followed down to the guards they pass and the changes they make; `init` and `attack --write` keep them in `facet.usecases`) and lists edge cases it can show from the code alone: calls that no longer fit their definition, keys read as always present that the rest of the code treats as optional, alias tables missing a form something sends. It then lists GUARD GAPS (an entry point reaching a change without the guard most others pass) and HUNT NEXT (entry points that change state, unguarded first) for you to work through: try to reach each change past its guards, and check what reads what it writes. A handled negative (a validation error, a refusal) is the code working, not a finding.
- **A review or a question needs no lane and no other brain commands.** The prompt hook says so and names the owners; one `review` or `ask` call, then the code. Searches get a few notes per request at most, and a search for one function gets its definition and the call sites found by name (it says when the name is shared, or used without a call).
- Don't read whole directories to orient yourself. Fired neurons list their files under `code:`: open those. If the brain lacks something you needed, add it (step 3), so the next session finds it.

## 2. Every change goes through a change lane (mandatory)

This applies to every change request, whether or not anyone invoked the brain commands.

**Small changes stay small.** A fix, or a change inside code an existing neuron already covers, needs none of the steps below beyond the edit itself: where hooks are installed the lane opens by itself from the request (without hooks, run `lane open` once). When the fired notes name the code, open their `code:` files directly: no `search`, `pack` or `read` first. The hooks keep the books for you: they record every changed file (shell edits too) and show the rules that apply as you write the code. Run `update <id>` only if what a neuron says is no longer true. Don't run `lane status`, `impact` or `check` for it. Follow the fired `concept` neurons as you go; the finish check speaks up only for a rule you haven't been shown.

**A new capability needs one brain step, at the end.** Write and test the code first, guided by the rules the hooks show. Then add one neuron for it in a single command: `add <id> --kind ... --parent ... --summary ... --on-fire ... --terms ... --paths ...`. Links, `rollup` and `check` are housekeeping for a separate pass (the `brain-link-code` and `brain-rollup` skills), not part of the task. Use the numbered steps when a change reshapes a contract, or replaces or conflicts with a neuron.

**Tests.** While you work, run only the tests for what you changed and the checks a rule names. Run the full suite once, just before a commit, if you were asked to commit or the project requires it.

1. **Validate the ask.** Run `ignite --text "<the ask>" --dry` and `impact <id>` on the neurons it hits. Check feasibility, conflicts, bottlenecks and migration notes. Raise anything blocking with the user before you continue.
2. **Open the lane.** Run `lane open --ask "<the ask>"`. Only one lane is open per branch, and later asks are appended to it.
   - Other sessions may be changing the same system in parallel. `lane open` (and the prompt hook, or `lane peers` where there are no hooks) lists only their open lanes that relate to your change: CONFLICTS, OVERLAPS, BUILDS ON (they add something you can use) or BUILT ON (they need what you add). Unrelated lanes are left out.
   - Fit your change to them so you don't conflict in the first place: use what they add instead of building it again, keep their contracts, and don't retire or reshape a neuron they rely on. Tell the user which lanes your change builds on or overlaps. If a CONFLICT is real, stop and ask the user before editing.
3. **Change the brain first.** Extend before you add: most changes belong to a neuron that already exists.
   - Neurons whose facts change get `update <id> --summary/--on-fire/--paths ... --note "why"`. This is the usual case.
   - A new neuron is for a genuinely new capability, not for each change. New neurons go in with `add <id> --kind ... --parent ... --summary ... --on-fire ... --terms/--symbols/--paths ...`. Inside a lane they're provisional.
   - New influences go in with `link <from> <to> --type ... --note "..."`. Inside a lane they're temporary.
   - Neurons this change replaces or retires get `lane remove <id> --reason "..." --superseded-by <ids>`.
4. **Then change the code, where it already lives.**
   - Edit or append to the files listed under the owning neuron's `code:`. Add the new function, route, component or test next to the ones like it.
   - Create a new file only when none of those files is a natural home (a new module, page or migration). Before you do, read the repo layout (`read facet.layout`; `layout --write` creates it) and list the sibling files in the target folder (`git ls-files <dir>`), then match their location, naming, exports and test placement. Never start a parallel folder or a `new_`/`v2` copy of an existing file.
   - When you create a file that no neuron covers, neurolane warns you (post-edit hook, or `gate <path>` output) with the owners, siblings and lookalike files it found. Act on it: move the code into the existing file, or add the new file to the owning neuron's `--paths`.
   - Before editing a file, run `gate <path>`: it exits non-zero and says why when no lane is open. Where hooks are installed, a pre-edit hook runs the same gate for you and blocks the edit.
5. **Before you finish:** review the files you created and fold any that duplicate an existing file's job back into it. Check that every touched file is covered by some neuron's `--paths` or `refs`, refresh the `on_fire` notes so they describe the new state, and run `check`.

Lifecycle after the branch:

- **Merge to main:** run `lane sync` (the `brain/git-hooks/post-merge` hook does this). Neurons marked for removal become obsolete, and only a main merge removes a neuron.
- **Production deploy:** run `lane promote --merged` in the deploy step. Provisional neurons and temporary synapses become permanent.
- **Closed branch, revert or rollback:** run `lane drop <name>`. Everything the lane added is removed and its removals are restored.

Commit the `brain/` changes with the code they describe.

## 3. Writing good neurons

- `summary` is about 40 words, written for an AI reader: what it is and why it matters. No filler.
- `on_fire` is about 60 words describing the current state: where it lives, how it works today, known limits, and what a change costs (migration, coupling).
- Receptors decide self-ignition:
  - `--terms` for the words people use, with optional weights (`validation,validate:0.9`).
  - `--symbols` for code identifiers.
  - `--paths` for file globs. These are also the `code:` list agents edit, so point them at the real files a neuron owns today, never at files you hope to create.
- When a note says how a specific function, class or file behaves, record it as a fact tied to that code: `fact <id> "refunds over 30 days need approval @approveRefund"`. The anchor is stamped with the code's hash; when that code changes, `ask`, `check` and the post-edit hook flag the fact, and you refresh it (`fact <id> --refresh`) or correct it. Notes without anchors still work, but nothing can tell when they go stale.
- Put cross-cutting ideas such as validation, auth, payments or notifications in a `concept` neuron, linked with `about` to every neuron that implements them. A rule that applies to a whole kind of ask (every bug fix must be logged, say) gets `pin_on: [bugfix]` so it always fires for those asks. If following it always means touching a certain file, add `must_change: ["**/docs/fixed-bugs.txt"]`: the finish check then speaks up when that file wasn't changed.
- `kind`, facet types, synapse types and signals are registered in `brain/schema.yaml`. Add a new one there instead of misusing an existing one.
- Never reuse an id. Never delete neuron files by hand: use lanes, then `archive` (only with the user's approval).

## 4. Housekeeping

- `check` validates the graph, flags new files in your lane that no neuron covers, and lists obsolete candidates. Review those with the user (the `brain-prune` skill).
- `rollup` lists parents whose summaries went stale. Rewrite each one, then run `rollup --mark <id>`.
- `layout --write` refreshes `facet.layout` after the repo's structure changes.
- `view` writes `brain/viewer.html`, a browsable map where double-clicking a neuron expands it.

## 5. Across services: the ecosystem

`brain/ecosystem/` describes this service's edges, apart from the neurons so it costs no context until you need it: sockets (who calls this service, with what), plugs (what it calls), and ops (DevOps, config, security, rate limits). Format: `brain/setup/ecosystem/SPEC.md`.

- You get pointers, not contents: a fired neuron that owns an edge ends with `edges: ...`, an edit to a socket's or plug's code adds an `[eco]` line, and an ask about clients, integrations, limits, config or deploy adds one line pointing at `eco overview`.
- Before changing a socket's contract, run `eco impact <socket>`: its known clients, every connection into it, everything downstream, and lanes already changing them. Bump `contract.version` when the shape changes, then `eco export`.
- When your lane changes a neuron or code linked to an edge, `lane status` and `check` list that socket or plug until you update its YAML or confirm it is unchanged with `eco ok <id>`.
- For work across services, load them together: `eco join` (peers from `eco peer add`, or `--with <path>`) pairs plugs to sockets, judges each connection (fits, drift, version-gap, auth-mismatch) and lists how connections depend on each other. `eco connection "<id>"` shows one alone; `lane open --connection "<id>"` scopes a lane to it.
- With many services, share a registry (a folder: `--registry`, `NEUROLANE_REGISTRY` or `registry:` in `service.yaml`). `eco publish` after `eco export` (from an open lane it is published as in flight), `eco changes` shows what reached your plugs, `eco join --registry R --hops 1` loads only your neighbours, and `eco cascade <socket>` shows how far a change travels before you make it breaking.
- Peers and registry entries are links (`eco peer add <name> <git url>`): only the link and a pinned commit are stored, and the peer's ecosystem is fetched when a join needs it. For a repo with no ecosystem, `eco peer map <name>` builds an inferred map in the cache, never in that repo. `eco dependents <socket>` answers who calls this service (registry, peers, traffic) and checks `known_clients`.
- Don't copy a provider's contract into a plug: list only the fields this client sends or reads, or none to inherit it. `eco contract <plug>` shows the provider's contract where it lives.
- Discovery is optional: ask the user which sources to use (code, connectors such as GitHub or Slack, a local scan with `eco discover --local`) before looking beyond this repo. The `brain-eco` skill walks through it.

## 6. Skills

`neurolane install` also installs the `brain-*` skills (map, change, impact, plan, link-code, prune, rollup, eco, probe) where your agent looks for them. If your agent has no skill support, the same instructions are in `brain/setup/claude/commands/*.md`: read the one you need and follow it.
