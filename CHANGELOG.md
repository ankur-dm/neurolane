# Changelog

All notable changes to neurolane are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html) as described in [RELEASING.md](RELEASING.md).

## [Unreleased]

### Added

- `probe start | pass | suspect | judge | verdict | report` and the `brain-probe` skill: a fault hunt over a release or a whole product. Three strong readers each go through all of it and file suspicions, judges prove or refute each. Who read what and what was refuted is kept in `brain/checks/`, so the next hunt starts with what changed since. In tests it found 32 of 32 hidden bugs, three plain strong agents with a checker 31 of 32.
- `attack`: self-attack mode for code that can't be trusted as the golden copy. With no diff, it finds the use cases the code implements (entry surfaces followed to the guards they pass and the changes they make) and edge cases it can show from the code alone: calls anywhere that no longer fit their definition (Python, JS/TS, Go), keys read as always present where the rest of the code treats them as optional, and accepted-value tables missing a form that a template or caller sends. It also lists guard gaps and a hunt list for the agent. `init` and `attack --write` record the use cases in `facet.usecases`. On a Datasette copy with 9 planted regressions it finds 3 by itself, and it reports nothing on 9 other public repos.
- Call checks (review and attack): comments between arguments are no longer counted as arguments; a call reaches only definitions in its own language; `this.#name()` is a private method, not a function of that name; `from lib import name` called before the file's own `name` is defined reaches the import.
- `review [--base <ref>] [--json]`: a code review in one call. It diffs the working tree against a base (by default where the branch left main, else HEAD) and lists each changed definition (added, changed, removed, signature before and after) with its callers, then every call whose arguments no longer fit the signature it calls now, or that calls a function the change removed. Calls are resolved conservatively (same file, imports, `self`/`this`, a known class or module, Go receivers) and where a pattern can't be sure (unknown receivers, overloads it can't see, plain JavaScript, constructors in Java and Kotlin) the call goes on a `CALLS NOT CHECKED` list with the reason. Files it can't read go on `CHANGED BUT NOT READ`. It never prints an all-clear while either list has entries. It also lists the facts the change likely breaks, those to confirm, and the owning neurons and rules. Measured with `scripts/bench/review-accuracy.mjs` on 17 public packages: 0 false alarms over 28 release-to-release diffs (8,292 changed definitions; three it raised at first were fixed after being seen), and of 255 planted required parameters, 170 were reported as breaks, 82 listed as not checked and 3 missed.
- `boot [--depth 4] [--json]`: how the system starts. Entry points (a main, a server start, an app factory, a Dockerfile `CMD`/`ENTRYPOINT`, a Procfile line, an npm start script or `bin`), the modules loaded at start (Python and JS/TS imports, whose top-level code runs on load), the definitions called on the way up, the env vars read there (required when read with no default; pydantic `BaseSettings` fields too) and the services a compose file starts with what they wait for. Scripts run by hand are listed apart, and vendored code is left out.
- `boot` finds how the system starts in two passes. First the launchers whose format it knows (Makefile, justfile, shell scripts, npm scripts, compose `command`/`build`, CI steps, Kubernetes manifests, systemd/supervisor units, platform files such as render/fly/railway/app.json, pyproject console scripts and `[tool.*]` entrypoints, Gradle/Maven main classes, Dockerfile, Procfile and others), then any other file that holds a command starting this repo's code. It follows chains of them to code. Commands it can't trace, files that hold commands in a format it doesn't know, and files it couldn't read are listed, so the brain's builder can work them out. `boot add` records a start the repo can't show (brain/boot.yaml), and `boot` follows it. Also new: Rust, C, C#, Dart and Swift mains.
- The boot sequence is part of the brain: `init` writes `facet.boot` (refresh with `boot --write`). Its on_fire says how it starts, its paths are the launchers and entry files, its facts anchor the startup definitions and the functions that read required env, and `check` warns when the repo's boot map no longer matches it.
- Env reads that are tested first (`if (process.env.X)`, `X !== 'off'`, `a || X`) no longer count as required, and a JS template literal `${NAME}` is no longer read as an env placeholder.
- `review` adds a STARTUP PATH section first: calls that no longer fit on the startup chain ("the service may not start"), env vars the change starts reading with no default, definitions changed on the chain, and changed startup config (Dockerfile, compose, Procfile, package.json).
- The code index records each function's parameters (required, optional, keyword-only, variadic), and Go methods' receiver type.

### Changed

- Neurolane puts much less into an agent's context by itself. In a comparison with v0.5.0 on two projects, what had been added since cost tokens and brought no accuracy. The instructions written into CLAUDE.md, AGENTS.md and GEMINI.md went from 15.8 KB to about 3.4 KB, with the details in `brain/setup/guide.md`, opened only when needed. A session no longer starts with a map of the brain. A search gets at most two one-line pointers instead of whole notes. Prompts no longer repeat how lanes work.
- Notes for a request are shorter and hold more rules: up to three rules in full, four more as one line saying when they apply, one code note in full and two as a line. What a neuron's own text says counts more in the ranking. On two test projects this took about 18% off and lost no rule.
- `init` no longer copies the tuning values (`top_k`, `full_notes`, `concept_slots`, `content_weight`) into `schema.yaml`, where they stayed frozen after an upgrade. Values that are still what `init` wrote follow the release; set another value to keep your own.
- A request that only points at a plan or a list of tickets (`Work through TODO.md`) no longer fires loosely matching notes. The prompt hook says to run `ignite --text` before each step instead. A note whose text shares a single word with the ask no longer counts as a fit.
- After a compaction, the session hook brings back the open lane, the files changed so far, and the notes and rules for the request in progress.
- The code index reads far more of a repo: typed TypeScript and C# methods, Rust types, Ruby, PHP, Elixir, Lua, Scala, C and C++, scripts inside Vue, Svelte and Astro files. A regex literal holding brackets, nested template literals, or `/*` inside a line comment no longer hide every function after them. Files it can't read are named by `index`, `ask` and `review`.
- `review` also lists callers whose arguments still fit in number but now land on other parameters (one put in front, or two swapped).
- `ask` returns the code lines that match even when no neuron covers them.
- Facts stamped by an earlier version read as unverified until `fact <id> --refresh`, because definitions now start and end in the right place. `review` and other read-only commands no longer rewrite `brain/index.json`, and a neuron term called `constructor` no longer crashes `check`.
- An ask counts as a review or question only when nothing in it asks for a change ("review and fix" is a change). The per-request note cap no longer silences call-site answers.
- Main branch names, bug-ask words, the confidence margin and the ecosystem's contract and auth kinds can be set in `schema.yaml`. Merges into a branch that isn't the main line no longer settle lanes. Words in any script count when matching notes, not only Latin letters.
- Context diet for read-only asks. A review ask ("review this PR", "could anything break", "safe to merge?") gets one pointer to `review` with the owners and rules of the changed files, instead of the fired notes and lane bookkeeping. A question keeps its notes but loses the lane text. Code-search notes stop after 4 per request, and a read-only ask gets only exact lines, never notes. On this repo, the hook text for a review session (start, prompt, ten searches) went from 10.7 KB to 3.7 KB.
- A code search for one function or method is answered with its definition and the call sites found by name (from one `git grep`), saying when several definitions share the name, when it is used without a call, and that reflection isn't seen.
- A fact is flagged as stale only when the change touches what it says: a number, quoted value or code name from the fact left the code or sits in the changed lines, or two of its words do. The earlier version of the code is found from the stamp's hash in recent git history. A change elsewhere in the same function is drift: `check` counts it, and edits, `ask` and `review` stay quiet. Stale messages say why.
- Python definitions whose header spans lines (`def f(\n    a,\n) -> T:`) end at their body, not at the closing bracket. Definitions inside block comments (javadoc prose) are no longer indexed, `Name() {` counts as a shell function only in shell scripts, and Kotlin and Scala expression-body functions (`fun f() = ...`) end where their expression does.

## [0.7.0] - 2026-12-20

### Added

- `ask "<question>"`: one call per question. It answers with the code lines (`at file:line`, what they call, their comment), the neuron that owns them, the one or two sentences of its notes that answer, rules and links, and an `open` range. The question's shape (where, how, why, what depends) decides what comes first. Says when it is low confidence, and when the code changed after the neuron was last updated. `--json` for scripts.
- A code index in `brain/.index/` (gitignored): every function, class, method, route and SQL table in the repo, with line range, comment, calls and body hash, for JavaScript/TypeScript, Python, Java, Kotlin, Dart, Go, Rust, Swift, C# and SQL. Rescans only files whose size or mtime changed.
- `fact <id> "<text> @symbol"`: facts tied to the code they describe. Anchors are stamped with the code's hash; `ask`, `check` and the post-edit and post-bash hooks flag a fact when that code changes or disappears, including a file deleted by a shell command. Anchors name a function, class or constant, `Class.method` or `Class#method`, a file, or `file:name` (also a config key such as `application.properties:jwt.expiration`). The hash covers the code with comments and whitespace removed, so a changed value inside quotes counts and a re-wrapped call doesn't. `fact <id> --list | --refresh [N] | --remove N`.
- Fired notes carry `at:` lines with the best matching code lines, and the code-search hook names where a searched identifier is defined.
- Engine tier of the benchmark scores one `ask` call per scenario (right neuron, right file first, answer size, latency) and exact `at:` files in the prompt hook's context.

### Changed

- `search` uses the same ranking as `ask` (notes, receptors and code) and shows each neuron's best code line. `search --all` keeps the old word match, including retired neurons.
- No `git config` call for submodules when the repo has no `.gitmodules`.
- Git output over 1 MiB is read whole: a big submodule's file list was silently dropped (its code missing from the index, layout and new-file advice). A submodule git can't list is walked on disk instead of treated as empty.
- Finding other branches' open lanes takes one git call instead of one per branch (0.7 s on a repo with many branches).

## [0.6.0] - 2026-12-20

### Added

- Agents use the brain without being asked. A `SessionStart` hook (`hook session`) gives every session a short brain map and says to start every task there, also after a compaction. A `SubagentStart` hook (`hook subagent`) gives subagents, which never see the prompt hook, the map and the neurons the request fired. A search hook (`hook pre-search`, on Grep and Glob, and on `grep`/`rg`/`find` in the shell) puts the brain's notes next to a code search they already answer, only for neurons the searched words match and never twice for one request. When nothing fires for a request, the prompt hook says to `search` the brain before the code.
- Hooks for OpenAI Codex (`.codex/hooks.json`, new `codex` target, on by default) and Gemini CLI (`.gemini/settings.json`), with the same set as Claude Code. `hook <name> --agent codex|gemini` speaks each agent's dialect: Codex `apply_patch` edits go through the lane gate and notes, Gemini gets its own event names. The `copilot` target writes the Claude Code hooks, which Copilot CLI reads.
- `doctor`: for each wired agent, whether its protocol, skills and hooks are current, and when its hooks last ran. Installed hooks that never ran (agent not restarted, Codex hooks not trusted) are reported with the fix, and `doctor` exits 1.
- A `brain-ask` skill for any question or task about the code: answer from the brain, then open the files it names.

### Changed

- The protocol opens with "use it on every task, without being asked", and skill descriptions say when to use them ("Use for any request to change, fix, add or build..."), so agents that pick skills by description pick them.
- Hook configs are generated from one table in `brain/engine/install.mjs`; `brain/setup/claude/settings.json` is gone. Run `install` again to wire the new hooks.

## [0.5.1] - 2026-12-08

### Fixed

- New-file advice sees the files of checked-out git submodules. Before, existing folders inside a submodule were called "a new folder", with the wrong naming style.
- A new file whose name repeats a sibling's whole name, such as `OtpRateLimitFilter` beside `RateLimitingFilter` or `LateInvoiceService` beside `InvoiceService`, is now warned about as a lookalike, even in a folder a neuron covers. Tests named after what they test don't count.

## [0.5.0] - 2026-12-08

### Added

- Ignition picks the notes that matter: matches add up and rare words weigh more (a note matching "chargeback" beats ten matching "order"), a note over budget is skipped instead of ending the list, and rule (`concept`) neurons get their own slots (`ignition.concept_slots`, `concept_budget`). A neuron with `pin_on: [bugfix]` always fires for asks of that kind (`ignition.intents`; `bugfix` is built in).
- Ignition reads a neuron's own text (title, summary, `on_fire`), not only its listed terms, so the right note fires when the ask uses other words (`ignition.content_weight`). Words that only share a stem ("project" and "projection") count for much less, and rarity is measured over what neurons say. The best two notes come in full and the rest as one line each (`ignition.full_notes`), so more notes fit in less text.
- Lanes open by themselves: the first edit opens one from the request (`lanes.auto_open: false` keeps the old block), and the protocol says which steps a small change can skip.
- Finish check: a Claude Code `Stop` hook hands the agent, once per set of changed files, the project rules that apply to its lane's files and ask, and asks it to check them before finishing. It finds changed files through git, submodules included, so shell edits count too. Rules also fire on what the new code uses: a `concept` neuron's `--symbols` (say `FloatingActionButton`) match the lines an edit adds, right after the edit and again at the finish check, even when the request never mentioned them. Run `install` again to wire it.
- Rules come while the agent is still in the code, not at the end: a `PostToolUse` hook on shell commands (`hook post-bash`) fires the neurons and rules for files a command changed (sed, scripts, generators) and records them in the lane. Run `install` again to wire it.
- Each agent session has its own memory of what it was shown, so a new or parallel session gets the notes and rules itself instead of "still active" ids from another one.
- `must_change` on a pinned rule (say `["**/fixed-bugs.txt"]`): the finish check speaks up when a change of that kind left the file untouched, even if the rule was shown.
- A new source file no neuron covers joins the neuron that owns most of the change by itself; `lane drop` undoes it. A new capability needs one `add` at the end, and linking and `check` are a separate pass.
- After a write, rules come in full and other notes as two lines (`ignition.brief_notes`), about a third of the text.
- Less bookkeeping on small changes: the prompt hook says to open the fired notes' code files directly, and the protocol says the hooks keep the lane's books.
- Benchmark harness (`scripts/bench/`, not shipped in the release archives) to compare neurolane versions, or no neurolane, on a real repo across scenarios. The engine tier measures, with no agent run, what each version injects for an ask: context tokens, ignition precision and recall, the right files named, hook latency, new-file warnings, parallel-lane detection and cross-service drift. The agent tier runs Claude Code headless per scenario in a fresh copy and scores success, hallucination (phantom files and code names, tool calls on missing files, false "done" claims, wrong answers), input and output tokens, peak context, cost, exploration, file sprawl, scope and merge conflicts between parallel sessions. `report` writes a side-by-side `report.md` plus JSON and CSV.

### Changed

- The finish check names only rules that clearly apply: the new code uses what they name, a changed file is on their own paths, or they are pinned to this kind of ask. Rules linked to the area are shown while the agent writes there. "Fixed" as an adjective (fixed price, fixed width) no longer makes an ask a bug fix.
- The finish check stays silent when every rule that applies was already shown during the task in this session, and otherwise lists only the unseen ones. Before, it always cost one more turn that almost always answered "complies".

### Fixed

- `install` over an older version kept only one neurolane hook per event, so adding the shell hook dropped the one for Edit and Write.
- Hooks ignored every edit when the project was opened through a symlink (for example under `/var` or `/tmp` on macOS): the gate let edits through, post-edit notes never came and lanes recorded no files.

## [0.4.1] - 2026-12-06

### Changed

- The README is rewritten in simple English, with diagrams of the design and a section per release (v0.1.0 to v0.4.0) on the problem it solves and how it works.

## [0.4.0] - 2026-12-06

### Added

- Ecosystem (alpha): `brain/ecosystem/` describes a service's edges in the open `neurolane-eco/v1` format ([spec](brain/setup/ecosystem/SPEC.md)): sockets (inbound), plugs (outbound) and ops files for DevOps, config, security and rate limits. It is never loaded by ignition.
- `eco` commands: `init`, `add socket|plug`, `overview`, `show`, `check`, `export` (writes `card.json` with a fingerprint), `peer add`, `join`, `connections`, `connection`, `impact`, `ok`, `discover --local`.
- `eco join` pairs plugs to sockets across services by normalised signature and judges each connection (fits, drift, version-gap, auth-mismatch), lists dangling plugs and open sockets, and reports interdependencies: shared contract, shared rate limit, call chains (timeouts, retry multiplication, SLA), fan-out, shared auth and config.
- `lane open --connection "<id>"` scopes a lane to one plug-to-socket connection; parallel lanes on the same connection or socket are reported to each other.
- Fired neurons that own a socket or plug end with an `edges:` line; lanes that change them list those edges for review in `lane status` and `check` until edited or confirmed with `eco ok`. Edits to an edge's code and asks about clients, limits or config get a one-line `[eco]` pointer.
- The `brain-eco` skill maps a service's ecosystem, asking the user first which discovery sources to use (code, connectors such as GitHub or Slack, a local scan).
- `eco update <id>` and `eco remove <id>` change or delete one entry; inside a lane, `lane drop` restores the old file.
- `plug_base` / `socket_base` in `service.yaml` (and `--base` per entry) for clients whose baseURL ends in a prefix such as `/api`; `external` plugs (`saas`, `db`, `cache`, `file` by default) are listed apart instead of as dangling; optional reads (`field?`) and `contract.any_of` groups; `--retries 3:exponential:429`.
- Ecosystem registry for many services: `eco publish` (one card per service, an index by signature that copies no contract, in-flight cards from open lanes, unchanged fingerprints skipped), notices to the clients whose connection changed and `eco changes` (plus a one-line prompt pointer), `eco neighbourhood --hops k` and `--registry R [--hops k]` on `join`, `connections`, `impact`, `cascade` and `observed`.
- `eco cascade <socket>`: how far a change travels upstream across tiers and indirect service-to-service chains, with decay, `passthrough`, diamonds (routes), cycles and hub summaries; `--kind latency` follows synchronous hops only.
- `eco observed <traffic file>`: declared connections checked against gateway or OTel traffic.
- One owner per fact: plugs list only the fields they use or inherit the provider's contract; `eco contract <plug>` shows it and `eco check` flags plugs that copy a whole contract. `tier` and `registry` in `service.yaml`, `--passthrough` on entries.
- Peers as links: `eco peer add <name> <git url[#ref]>` stores only the link and a pinned commit; the peer's `brain/ecosystem/` is fetched sparse and shallow into a cache keyed by commit (works offline), `eco peers [update]` shows status and moves pins, and `eco peer map` builds an inferred map in the cache for a repo with none. The registry stores a link and commit per service instead of its card when the map is pushed.
- `eco dependents [socket] [--observed traffic]`: who calls this service, from the registry, peers and traffic, with `known_clients` checked and search terms for unregistered callers.
- YAML reader: inline maps (`{a: b}`), nested inline lists and trailing `# comments`.

### Fixed

- From a first trial on a three-app system: client path params (`${id}`, `$id`, `#{id}`, `{{id}}`) and full URLs now normalise; `--fields` keeps `enum(A,B)` and `map<K,V>` whole; folder paths in `--paths` cover their files; plug-only services get a real fingerprint; `eco connections` shows reasons, dangling, open and external entries; shared-limit notes say whether a limit is keyed per user or per IP; `edges:` counts known clients and says so; `eco check` warns about plugs that still hold template text or lack a base.
- From a second trial run: `eco check` says whether a contract change is compatible (bump minor) or breaking (bump major, with the reason); invalid field types such as `enum(A,B` are refused by `eco add`/`update` and reported by `eco check`; IP-keyed shared limits are worded correctly; chains warn when no side sets a timeout; `eco connections` lists every interdependency.
- `lane status` prints "Temporary synapses: none" with its space again.

## [0.3.0] - 2026-12-06

### Added

- Parallel lanes: sessions now see other sessions' open lanes that relate to their change, from other worktrees (a registry in the git common dir) and other local or pushed branches. Each is labelled CONFLICTS, OVERLAPS, BUILDS ON or BUILT ON with the evidence; unrelated lanes are left out. Shown by `lane open`, the new `lane peers [--text] [--files] [--all]`, the prompt hook (only news) and the post-edit hook (shared files). Advisory, never blocks. `lanes.peer_threshold` tunes it.
- `update` inside an open lane records the neuron in the lane's `updates`, so parallel sessions can see which neurons a branch reshapes.

### Changed

- The protocol and `brain-change`/`brain-plan` skills tell agents to fit their change to related parallel lanes (build on what they add, keep what they rely on) and to stop and ask on a real conflict.

## [0.2.0] - 2026-12-06

### Added

- `layout [--write]` records the repo's folders, naming style and test placement as `facet.layout`; `lane open` shows it so new files follow the repo's structure.
- A new-file warning: when an edit creates a file no neuron covers, or one that looks like a copy (`foo2.ts`, `new_foo.ts`), the post-edit hook and `gate <path>` name the owning neurons, sibling files and naming to follow. It warns and never blocks. `lane status` and `check` list such files until they're resolved.

### Changed

- Fired neurons, `impact`, `pack` and `read` now list each neuron's code locations (`code:`), so agents edit the files that already own a behaviour instead of creating new ones.
- The protocol and the `brain-change` and `brain-plan` skills now say to extend existing neurons and files before adding new ones, and to place any new file beside its siblings following the repo's layout and naming.

## [0.1.0] - 2026-12-06

First tagged release.

### Added

- The neurolane CLI (`node brain/neurolane.mjs`): neurons, synapses, self-ignition, change lanes, `check`, `rollup` and the HTML viewer. Zero dependencies, Node 18 or later.
- Seven `brain-*` skills: map, change, impact, plan, link-code, prune and rollup.
- `install --target claude,agents,gemini,copilot|all` wires neurolane into any agent: the protocol as a managed block in `CLAUDE.md`, `AGENTS.md` or `GEMINI.md`, the skills as Agent Skills (`SKILL.md`) in `.agents/skills`, `.gemini/skills` or `.github/skills`, and for Claude Code the `/brain-*` slash commands and hooks.
- `gate <path>`: the change-lane check as a command, for agents without hooks.
- `version` (also `--version`) prints the installed release.
- Versioned releases: `scripts/release/bump.mjs` and `scripts/release/build.mjs`, and a GitHub Actions workflow that publishes `.tar.gz` and `.zip` archives with `SHA256SUMS` as soon as a new version lands on main (or a `vX.Y.Z` tag is pushed).

[Unreleased]: https://github.com/ankur-dm/neurolane/compare/v0.7.0...HEAD
[0.7.0]: https://github.com/ankur-dm/neurolane/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/ankur-dm/neurolane/compare/v0.5.1...v0.6.0
[0.5.1]: https://github.com/ankur-dm/neurolane/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/ankur-dm/neurolane/compare/v0.4.1...v0.5.0
[0.4.1]: https://github.com/ankur-dm/neurolane/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/ankur-dm/neurolane/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/ankur-dm/neurolane/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/ankur-dm/neurolane/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/ankur-dm/neurolane/releases/tag/v0.1.0
