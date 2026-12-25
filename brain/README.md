# neurolane: the brain/ folder

`brain/` is a hierarchical, self-igniting knowledge graph that keeps AI context small. It is plain files in git. There is no server, no database and no dependencies: you only need Node 18 or later.

First-time setup, from the repo root: `node brain/neurolane.mjs init`, then `node brain/neurolane.mjs install --target all` (writes the protocol into `CLAUDE.md`, `AGENTS.md` and `GEMINI.md`, the `brain-*` skills into each agent's skills folder, and the Claude Code hooks into `.claude/`), then restart your agent. `node brain/neurolane.mjs version` shows the installed release.

```
brain/
  setup/protocol.md  the agent protocol that `install` writes into CLAUDE.md, AGENTS.md or GEMINI.md
  setup/claude/      hooks + slash commands; `install` copies them into .claude/ and turns the
                     commands into SKILL.md skills for other agents
  neurolane.mjs            CLI (node brain/neurolane.mjs help)
  schema.yaml        registry: kinds, facets, lifecycle, synapse types, signals, tuning
  nodes/<id>.md      one neuron per file: YAML frontmatter + "## Digest" + "## Body"
  synapses.yaml      typed, weighted influence links with notes
  lanes/<branch>.yaml  change lanes (provisional work tied to a branch)
  _archive/          retired neurons (ids are never reused)
  ecosystem/         this service's sockets, plugs and ops (optional; `eco` commands)
  index.json, receptors.json   generated indexes (rebuilt automatically)
  .index/            the code index: symbols with lines, comments, calls, hashes (not committed)
  .state/            short-term activation memory (not committed)
  engine/            implementation
  test/              node --test brain/test/neurolane.test.mjs
  git-hooks/post-merge
```

## Neuron fields

`id`, `kind`, `title`, `parent`, `lifecycle` (provisional, active, deprecated, obsolete, archived), `status`, `lane`, `version`, `created`, `updated`, `summary` (about 40 words), `on_fire` (current-state note, about 60 words), `facts` (short lines tied to code with `@symbol#hash` anchors, written by `fact`), `receptors` (`terms`, `symbols`, `paths`), `fires_on`, `threshold`, `facets`, `refs`, `tags`, `owner`, `superseded_by`, `replaces`, `deprecation_reason`, `children_hash`, `changelog`. Unknown fields are kept as they are.

## How self-ignition works

A Claude Code hook feeds every prompt (and every edited file) to `neurolane ignite`, which runs four steps:

1. Receptors (terms, after stemming; code symbols; path globs) give matching neurons their first charge.
2. The charge spreads along synapses and the parent/child tree. At each hop it is multiplied by the link weight and by `decay_per_hop`. A synapse's `conducts` field limits which signals it carries.
3. Neurons above `threshold` fire. Only the `top_k` strongest are kept, within `token_budget`. A neuron that fired in the last `refractory_turns` turns is reported as "still active" rather than repeated in full.
4. The fired neurons, each with why it fired and its `on_fire` note, are injected into the agent's context.

All tuning values live in `schema.yaml` under `ignition`.

## Questions and the code index

`ask "<question>"` answers in one call. It cuts every live neuron's `summary`, `on_fire`, digest and `facts` into sentences, and reads `brain/.index/code.json`: every function, class, method, route and SQL table in the repo's code files with its line range, the comment above it, the names it calls and a hash of its body (rescanned per file when its size or mtime changes; `terms.json` beside it holds the word lists). One BM25 ranking over sentences and symbols, plus the neurons' receptors, picks the neuron and the lines. The question's first words choose the shape: `where` (code lines first), `how`, `why`/rules (concept neurons first), `what depends` (links and callers). An answer whose best match covers under half the question's words says it is low confidence.

`ask` also follows real links. `brain/.index/calls.json` holds, for each file, its imports, class parents, the types it names and every call, and from those the definition each call reaches: through imports and re-exports, `self` and inherited methods, and variables or fields whose type the code states. Such a link is exact. When none of that says where a call leads, it is linked only if one definition in the repo has that name and the name is specific, and it is marked `?`; otherwise it is left out. The best 40 matches pass their score along these links, and the 40 best places are listed by file. JavaScript/TypeScript, Python, Go, Java and Kotlin are read most fully; other languages get same-file, same-class and unique-name links. It reads text patterns, not a compiler's output, so calls decided at run time are missing.

`learn` keeps rules an agent worked out in `brain/rules.jsonl`, one JSON object per line: the rule, the code that must keep it (stamped with its hash), why, the evidence and a state (`assumed`, `confirmed`, `rejected`). The engine gathers evidence and checks what a rule names; the judgement is the agent's. After an edit, and in `ask`, rules are found by walking the links from the code in hand, two steps at most both ways: a guessed link counts less than an exact one, and one of many callers less than one of few. An assumed rule counts for a little less than a confirmed one. `brain/.state/` holds what a session has been shown and which code was edited after which question.

A fact's anchors (`@name`, a function, class or a file path) are stamped with the hash of what they name when the fact is added. When that hash no longer matches, `ask` marks the fact, `check` warns, and the post-edit and post-bash hooks name it. For notes without anchors, `ask` compares the neuron's `updated` date with the last commit to the files it shows.

## Change lanes

Every code change goes through a lane. See section 2 of `setup/protocol.md` for the full protocol. In short:

- **Open and block:** `lane open --ask` opens the lane. Until a lane is open, the pre-edit hook blocks code edits.
- **Provisional work:** inside a lane, `add` and `link` create provisional neurons and temporary synapses, and `lane remove` marks neurons for removal.
- **Merge to main:** `lane sync` makes the marked removals obsolete. Install it once with `cp brain/git-hooks/post-merge .git/hooks/`, then commit the result.
- **Production deploy:** `lane promote --merged` makes the lane's work permanent. Add it as a step in your deploy pipeline and commit the result.
- **Closed branch, revert or rollback:** `lane drop <name>` undoes the lane.

## Parallel sessions

Several agent sessions can change one system at once, for example one building a repository layer while another builds the service logic on top of it. Each session sees the others' open lanes that relate to its own change, so it can fit its work to them instead of contradicting them.

- **Where lanes come from:** the open lane on every other local or pushed branch (read with git and cached by commit, so `git fetch` brings in other machines' work), plus a registry in the git common dir (`.git/neurolane/lanes/`) that every lane save writes to. The registry shows other worktrees on the same clone before they commit.
- **How they're judged:** CONFLICTS when one lane retires a neuron the other relies on or both add the same id; OVERLAPS when both change the same neuron or file; BUILDS ON when your ask or files match a neuron they're adding, or their new links touch your neurons; BUILT ON for the reverse. Merely firing the same neurons is too weak to report, so unrelated lanes cost no context. Tune it with `lanes.peer_threshold` in `schema.yaml` (default 0.5).
- **Where they show:** `lane open`, `lane peers [--text ...] [--all]`, the prompt hook (only news it hasn't shown yet) and the post-edit hook (when you edit a file another lane edits). It advises; it never blocks.

## Ecosystem: plugs and sockets (alpha)

`brain/ecosystem/` describes a service's edges in an open format (`neurolane-eco/v1`, see `setup/ecosystem/SPEC.md`): sockets (inbound: who calls, with what), plugs (outbound), and ops files for DevOps, config, security and rate limits. It is kept out of ignition so it costs no context, but the two are linked: a neuron whose `--paths` overlap an edge's `paths`, or that lists `refs: [eco:socket/<id>]`, names its edges when it fires, and a lane that changes it lists those edges for review (`eco ok <id>` or an edit clears them).

- **Matching:** each socket and plug has a signature such as `http POST /v1/orders`. `eco join` loads peers (`eco peer add <name> <path>`, `--with <path>`, or another service's `card.json` from `eco export`), pairs plugs to sockets by normalised signature and judges each connection: fits, drift (fields), version-gap (`expects` vs `contract.version`) or auth-mismatch. Unpaired plugs are dangling, unused sockets open.
- **Connections:** each pairing has an id (`client/plug -> service/socket`). `eco connection "<id>"` shows one alone, `lane open --connection "<id>"` scopes a lane to it, and parallel lanes on the same connection or socket see each other. Interdependencies are reported: shared contract, shared rate limit, call chains (timeouts, retry multiplication, SLA), fan-out, shared auth or config.
- **Lanes:** sockets and plugs added inside a lane are provisional: `lane promote` keeps them, `lane drop` deletes them.
- **Many services:** a shared registry folder holds one published card per service and an index by signature, with no copied contracts. `eco publish` (in flight from an open lane), `eco changes` (notices for your plugs, plus lanes elsewhere that would change them), `eco neighbourhood --hops k`, `eco cascade <socket>` (tiers, indirect chains, diamonds, cycles) and `eco observed <traffic>` (declared vs seen). A plug keeps only the fields it uses, or none to inherit; `eco contract <plug>` reads the provider's.
- **Links, not copies:** a peer is a git link pinned to a commit (`eco peer add <name> <url>`, `eco peers update`); its `brain/ecosystem/` is fetched on demand into a cache keyed by commit. Repos without one get an inferred map in the cache (`eco peer map`). The registry stores links and signatures only. `eco dependents` finds who calls a socket.
- **Discovery:** optional and asked first. The `brain-eco` skill offers code, connectors (GitHub, Slack, Teams, other MCPs) and `eco discover --local <folders>` and records the choice under `discovery:` in `service.yaml`.

## Repo layout and new files

Agents tend to add new files rather than extend existing ones. Three things push back:

- Every neuron shown by ignition, `impact`, `pack` or `read` carries a `code:` line: its path receptors and refs. Agents open and extend those files.
- `layout --write` records the repo's top folders, naming style and test placement in `facet.layout`. `lane open` prints it, so new files follow the target repo's structure. The brain folder itself is left out.
- When an edit creates a file that no live neuron covers (or that looks like a copy, such as `foo2.ts` or `new_foo.ts`), the post-edit hook warns with the owning neurons, sibling files, naming mismatch and layout. Hookless agents get the same warning from `gate <path>`. It never blocks. `lane status` and `check` keep listing such files until they're folded into existing code or added to a neuron's `--paths`.

## Escape hatch

`NEUROLANE_GATE=off` disables the pre-edit gate for one session. Use it for emergencies only.
