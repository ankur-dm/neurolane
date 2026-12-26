# neurolane

neurolane gives AI coding agents a map of your product, kept as plain files in your git repo. The map is a small "brain": a tree of notes called **neurons**, from the product vision down to the code files, joined by weighted links called **synapses**.

When you or the agent say something, the matching neurons "fire" and the agent gets a short note about each one: what it is, how it works today and which files own it. So the agent reads a few hundred words instead of the whole codebase, and it changes the code in the right place.

Every change also goes through the brain first, in a **change lane** tied to the git branch. The lane keeps the map and the code in step: it is kept when the branch ships, and thrown away when the branch is dropped or rolled back.

- **No server, no database, no install step.** One Node script (Node 18 or later) with zero dependencies, plus files in `brain/`.
- **Works with any agent.** Claude Code, OpenAI Codex, Gemini CLI, GitHub Copilot, Cursor and any agent that reads `AGENTS.md`, including open-source agents on open models.
- **Versioned releases.** Pin a version, and upgrade when you choose.

## Contents

- [How it works](#how-it-works)
- [What we have built](#what-we-have-built)
  - [v0.1.0: versioned releases for any agent](#v010-versioned-releases-for-any-agent)
  - [v0.2.0: extend existing files, follow the repo layout](#v020-extend-existing-files-follow-the-repo-layout)
  - [v0.3.0: parallel sessions see each other](#v030-parallel-sessions-see-each-other)
  - [v0.4.0: plugs and sockets between services (alpha)](#v040-plugs-and-sockets-between-services-alpha)
  - [v0.5.0: the right rules at the right moment, at less cost](#v050-the-right-rules-at-the-right-moment-at-less-cost)
  - [v0.6.0: agents use the brain without being asked](#v060-agents-use-the-brain-without-being-asked)
  - [v0.7.0: one call answers, tied to the code](#v070-one-call-answers-tied-to-the-code)
  - [v0.8.0: rules the agent works out itself](#v080-rules-the-agent-works-out-itself)
- [Install a release](#install-a-release)
- [Using it](#using-it)
- [Docs](#docs)

## How it works

### The big picture

```mermaid
flowchart LR
    You["You"] -->|"ask"| Agent["AI coding agent"]
    Agent -->|"prompt and file edits"| Hooks["Hooks, or the agent runs the CLI"]
    Hooks --> CLI["neurolane CLI<br/>brain/neurolane.mjs"]
    CLI <-->|"reads and writes"| Brain[("brain/ folder<br/>neurons, synapses, lanes")]
    CLI -->|"fired neurons:<br/>why, what exists now, code files"| Agent
    Agent -->|"edits"| Code["Your code"]
    Brain -.->|"committed together"| Git[("git")]
    Code -.-> Git
```

Everything lives in `brain/` next to your code and is committed with it. There is nothing to deploy or keep running.

### Neurons: a map from vision to code

Each neuron is one Markdown file in `brain/nodes/`. It has three levels of detail, so the agent can stop reading early:

- a **summary** of about 40 words (what it is and why it matters),
- an **on_fire** note of about 60 words (how it works today, where it lives, what a change costs),
- a digest and a full body for when the detail is really needed.

Neurons form a tree, and synapses add links across the tree (`depends_on`, `implements`, `constrains`, `about` and others).

```mermaid
flowchart TD
    V["vision"] --> D1["domain: Checkout"]
    V --> D2["domain: Accounts"]
    D1 --> E1["epic: One-click pay"]
    E1 --> S1["story: Saved cards"]
    S1 --> T1["task: Card vault API"]
    T1 --> FE["impl-fe: card form"]
    T1 --> BE["impl-be: vault service"]
    C(["concept: validation"])
    C -. about .-> FE
    C -. about .-> BE
    BE -. depends_on .-> D2
```

Ideas that cut across many places, such as validation, auth or payments, go in a **concept** neuron linked with `about` to every place that implements them.

### Ignition: the right context, automatically

Each neuron has **receptors**: words people use (`terms`), code names (`symbols`) and file patterns (`paths`). When a prompt or an edited file matches, the neuron gets a charge. The charge spreads along synapses and grows weaker at each hop. Neurons above a threshold fire, and only the strongest few are shown, within a token budget.

```mermaid
sequenceDiagram
    participant U as You
    participant A as Agent
    participant H as Hook
    participant N as neurolane
    U->>A: "Let users save a second card"
    A->>H: prompt
    H->>N: ignite --text "..."
    N->>N: match receptors, spread charge, pick the top neurons
    N-->>A: [brain] Neurons fired: why, now:, code:
    A->>A: open only the files under code:
```

In Claude Code, Codex, Gemini CLI and Copilot CLI, hooks do this without being asked: a short brain map when a session starts, notes on every prompt, edit and subagent, and the brain's answer next to a code search it already covers. Agents with no hooks run `ignite` themselves, as the protocol tells them to. `doctor` shows whether each agent's hooks really run.

### Change lanes: the map changes with the code

The rule is simple: **change the brain first, then the code.** The agent checks the ask against the brain, opens a lane for its branch, updates the neurons the change touches, and only then edits code. In Claude Code a hook blocks code edits until a lane is open.

What happens to the lane depends on what happens to the branch:

```mermaid
stateDiagram-v2
    [*] --> Open: lane open --ask "..."
    Open --> Open: update / add / link / lane remove
    Open --> Merged: branch merges to main (lane sync)
    Open --> Dropped: branch closed, reverted or rolled back (lane drop)
    Merged --> Permanent: production deploy (lane promote --merged)
    Dropped --> [*]: everything the lane added is removed
    Permanent --> [*]
```

- Inside a lane, new neurons are **provisional** and new links are **temporary**.
- A neuron marked for removal leaves the graph only when the branch merges to main.
- A production deploy makes the lane's work permanent.

## What we have built

| Version | In one line |
| --- | --- |
| **v0.1.0** | Pinnable releases, and one install command for any AI agent. |
| **v0.2.0** | Agents extend the files that already own a behaviour, and new files follow the repo's layout. |
| **v0.3.0** | Agents working in parallel see each other's related changes, and fit to them. |
| **v0.4.0** | Plugs and sockets (alpha): how services connect, so agents can see several services as one system. |
| **v0.5.0** | The project's own rules reach the agent while it writes the code, with less bookkeeping; cheaper and faster than a plain agent on long chains, a tie on single tasks. |
| **v0.5.1** | New-file warnings see code inside git submodules and catch near-copies by name (OtpRateLimitFilter beside RateLimitingFilter). |
| **v0.6.0** | Agents use the brain on every task without being asked: at session start, in subagents and next to code searches, in Claude Code, Codex, Gemini CLI and Copilot CLI. `doctor` shows the hooks really run. |
| **v0.7.0** | One `ask` call answers a question with the exact code lines and the notes that explain them; facts tied to code are flagged when that code changes. |
| **v0.8.0** | "Build the brain" does everything in one go, team rules are worked out from the project and follow the links between functions, and `ask` lists far more of the right code. |
| **v0.8.1** | Passwords, tokens and keys are hidden in what neurolane prints, building again no longer piles up links, and every name neurolane suggests is accepted in a rule. |

See [`CHANGELOG.md`](CHANGELOG.md) for the full list.

### v0.1.0: versioned releases for any agent

**The problem.** neurolane used to be copied by hand and only worked with Claude Code. Teams want a stable version they can pin, and they use many different agents.

**What we built.**

- **One version for everything.** The CLI, the engine, the `brain-*` skills, the hooks and the protocol ship together under one version number. Skills are short prompts over CLI commands, so a skill and the CLI it calls always come from the same release.
- **Releases publish themselves.** When a "Release vX.Y.Z" pull request merges to main, a GitHub Actions workflow tests on Node 18, 20 and 22, builds `.tar.gz` and `.zip` archives with `SHA256SUMS`, tries the archive in a fresh repo, then tags and publishes the release.
- **One install for any agent.** `install --target ...` writes the protocol into the file each agent reads and converts the skills into each agent's format.

```mermaid
flowchart LR
    PR["Release vX.Y.Z PR"] -->|"merge"| Main["main"]
    Main --> WF["release workflow"]
    WF --> T["tests on Node 18, 20, 22"]
    T --> B["build .tar.gz, .zip, SHA256SUMS"]
    B --> S["smoke test in a fresh repo"]
    S --> R["tag vX.Y.Z and GitHub Release"]
    R --> U["Your repo:<br/>download, then install --target ..."]
    U --> C1["CLAUDE.md + /brain-* + hooks"]
    U --> C2["AGENTS.md + .agents/skills"]
    U --> C3["GEMINI.md + .gemini/skills"]
    U --> C4["AGENTS.md + .github/skills"]
```

`install` writes the protocol between `<!-- neurolane:begin -->` and `<!-- neurolane:end -->` markers, so the rest of your `CLAUDE.md` or `AGENTS.md` is never touched. Agents without hooks use `gate <path>` to run the same lane check by command. [`RELEASING.md`](RELEASING.md) says what each kind of version bump promises.

### v0.2.0: extend existing files, follow the repo layout

**The problem.** Agents tend to create new files (`helpers2.ts`, `new_service.py`, a parallel folder) instead of changing the file that already does the job. The codebase sprawls and logic gets duplicated.

**What we built.**

- **Every neuron says where its code lives.** Fired neurons, `impact`, `pack` and `read` all print a `code:` line, so the agent opens and extends those files.
- **A record of the repo's layout.** `layout --write` saves the repo's folders, file naming style and test placement as `facet.layout`. `lane open` shows it, so any new file goes beside its siblings with matching names.
- **A warning on new files.** When an edit creates a file that no neuron covers, or one that looks like a copy, the agent is told which neurons own that area, which sibling files exist and what naming to follow. It warns and never blocks. `lane status` and `check` keep listing the file until it is folded into existing code or added to a neuron.
- **Clear rules.** The protocol and the `brain-change` and `brain-plan` skills say: extend before you add.

```mermaid
flowchart TD
    Ask["Agent needs to change behaviour X"] --> Fire["Neurons fire with code: lines"]
    Fire --> Q{"Does a listed file<br/>already do this job?"}
    Q -->|"yes"| Edit["Edit that file, next to similar code"]
    Q -->|"no"| New["Create a new file"]
    New --> Gate{"Covered by a neuron,<br/>and named like its siblings?"}
    Gate -->|"yes"| OK["Fine"]
    Gate -->|"no"| Warn["Warning: owners, siblings, naming to follow"]
    Warn --> Fix["Fold it into an existing file,<br/>or add it to a neuron's paths"]
```

### v0.3.0: parallel sessions see each other

**The problem.** Several agent sessions often change the same system at once, for example one building a data layer while another builds the service on top of it. Without knowing about each other they duplicate work or break each other's assumptions.

**What we built.** Each session now sees the other sessions' open lanes, but only the ones related to its own change. Unrelated lanes stay silent, so context stays small.

- **Where it looks.** Open lanes on other local and pushed branches (read with git, cached by commit, so `git fetch` brings in other machines' work), plus a small registry inside `.git/` that shows other worktrees of the same clone even before they commit.
- **How it labels them.**
  - **CONFLICTS**: one lane removes a neuron the other relies on, or both add the same id.
  - **OVERLAPS**: both change the same neuron or file.
  - **BUILDS ON**: they are adding something your change can use.
  - **BUILT ON**: they need what you are adding.
- **Where it shows.** `lane open`, `lane peers`, the prompt hook (only new news) and the post-edit hook (when you edit a file another lane also edits). It advises and never blocks. On a real conflict, the agent stops and asks you.

```mermaid
flowchart LR
    subgraph S1["Session A: branch repo-layer"]
        L1["lane: adds impl-be.orders-repo"]
    end
    subgraph S2["Session B: branch order-service"]
        L2["lane: changes impl-be.orders"]
    end
    L1 -->|"saved to"| Reg[("registry in .git/<br/>+ pushed branches")]
    L2 -->|"saved to"| Reg
    Reg -->|"relate and score"| P["lane peers"]
    P -->|"BUILDS ON: use orders-repo,<br/>don't build it again"| S2
    P -->|"BUILT ON: keep its contract stable"| S1
```

### v0.4.0: plugs and sockets between services (alpha)

> Released in [v0.4.0](https://github.com/ankur-dm/neurolane/releases/tag/v0.4.0) as an alpha. The format and the `eco` commands may still change in a minor release; the changelog will say how to migrate.

**The problem.** The brain describes one repo. Real systems are many services that call each other. When an agent changes an API, it can't see which clients use it, and when it adds a call to another service, it can't check that the other side accepts it.

**The idea.** Next to its brain, each service describes only its edges, in `brain/ecosystem/`:

- **Sockets**: the ways in. Endpoints, topics or queues other services call, with their contract, auth and rate limits.
- **Plugs**: the ways out. What this service calls, publishes to or reads from, and which fields it really uses.
- **Ops**: DevOps, config, security and rate limits.

This map stays out of everyday context. It is loaded only when the work crosses a service boundary. Each socket and plug has a **signature**, such as `http POST /orders`. When two services' maps are loaded together, each plug is matched to the socket with the same signature, and every plug-to-socket **connection** gets a verdict.

```mermaid
flowchart LR
    subgraph web["checkout-web"]
        P1(["plug: place-order<br/>http POST /orders"])
    end
    subgraph orders["orders-api"]
        S1[["socket: orders-create<br/>http POST /orders"]]
        P2(["plug: charge-payment"])
    end
    subgraph pay["payments-service"]
        S2[["socket: charge"]]
    end
    P1 -->|"fits"| S1
    S1 -->|"handler calls"| P2
    P2 -->|"drift: sends a field<br/>the socket doesn't accept"| S2
```

Verdicts are **fits**, **drift** (fields or types disagree), **version-gap** (the plug expects a contract version the socket doesn't offer) and **auth-mismatch**. Plugs with no socket are **dangling**, and sockets nobody calls are **open**. The alpha also reports links between connections, such as a rate limit two clients share, or a chain of calls whose timeouts and retries multiply.

What v0.4.0 adds, in short:

- An open file format, `neurolane-eco/v1`, that any tool can read.
- A `brain-eco` skill that maps a service's edges. It first asks you which sources to use (the code, connectors such as GitHub or Slack, a local scan).
- `eco join` to combine services, `eco connection` and `lane open --connection` to work on one plug-to-socket connection in its own lane, and `eco dependents` to find who calls a service.
- For many services: a shared registry that stores links to each repo rather than copies (`eco publish`), notices only for the clients a change reaches (`eco changes`), and `eco cascade` to see how far a change travels across tiers.
- Neurons that own a socket or plug show an `edges:` line when they fire, so a code change that alters an edge is flagged for review.

### v0.5.0: the right rules at the right moment, at less cost

**The problem.** Every team has rules that live in nobody's code: "no floating buttons", "a new database collection needs a review", "every bug fix is logged with a test". A plain agent can't know them, so it breaks them. Earlier versions stored such rules as neurons, but often didn't show them: a busy note crowded them out, they matched the wrong words, or they arrived only when the agent was done. The process also cost time, with brain commands on every small change and a full test run after every edit.

**What we built.**

- **Better matching.** Rare words count for more than common ones ("chargeback" beats "order"), a note's own text counts as well as its listed terms, and a note that doesn't fit the budget is skipped rather than ending the list. Rule (`concept`) neurons get their own slots.
- **Rules for a kind of request.** `pin_on: [bugfix]` makes a rule fire on every bug fix, and `must_change` names a file such a change must touch, such as a fixed-bugs log.
- **Rules while the agent writes.** A rule fires on what the new code uses (say `FloatingActionButton`), right after the edit, including edits made by shell commands.
- **A quiet finish check.** Before the agent says it is done, a check names only the rules that clearly apply and that it hasn't seen yet in this session. Otherwise it says nothing.
- **Less bookkeeping.** Lanes open by themselves, hooks record every changed file, and a new file joins the neuron that owns the change. A small change needs no brain commands, and a new capability needs one `add` at the end. Tests: related tests while working, the full suite once before a commit.

```mermaid
flowchart LR
    Ask["Request"] --> P["Prompt: notes + pinned rules"]
    P --> W["Agent writes code<br/>(edit or shell)"]
    W --> R["Rules the new code touches"]
    R --> W
    W --> F{"Finish check:<br/>an unseen rule applies,<br/>or a must_change file untouched?"}
    F -->|"no"| Done["Done, no extra turn"]
    F -->|"yes"| Fix["Fix only what breaks it"]
    Fix --> Done
```

**Measured.** We tested on a real multi-repo app (web, mobile and backend) with the benchmark in `scripts/bench`. In coding tasks that depend on unwritten owner decisions, a plain agent got 0 of 6 right. v0.5.0 got 6 of 6, at 28% less cost than putting every note in one big `CLAUDE.md`. On 14 everyday, bug and multi-step tasks it was 8% cheaper and 19% faster than a plain agent. Most of the gain came on long chains of requests. On a second project it was never tuned for, it showed a connected note for every request, up from 85%, with less text.

### v0.6.0: agents use the brain without being asked

**The problem.** Installing neurolane wrote instructions and a few Claude Code hooks, yet agents often worked as if it wasn't there, until someone said "use the brain". Instructions are advice an agent can skip. Nothing reached it where it decides where to look: when a session starts, when it runs its own code search, and inside the subagents that do most of the exploring. Codex, Gemini and Copilot had no hooks at all. And installed hooks that never ran looked the same as working ones.

**What we built.**

- **A brain map at session start**, and again after the context is compacted, saying to start every task there.
- **Subagents get it too:** the map plus the neurons the request fired.
- **Notes next to a code search.** When Grep, Glob, `grep` or `rg` looks for something the brain already covers, its notes and their code files appear beside the search. Only direct matches, never twice for one request.
- **Hooks for every agent that has them.** Claude Code, OpenAI Codex (new default `codex` target) and Gemini CLI get the same set from one table; Copilot CLI reads the Claude Code hooks.
- **`doctor`** says, per agent, whether its protocol, skills and hooks are current and when the hooks last ran, and how to fix hooks that never ran (restart, or trust them in Codex's `/hooks`).
- **Clearer triggers.** The protocol opens with "use it on every task", skill descriptions say when to use each skill, and a new `brain-ask` skill answers questions from the brain first.

```mermaid
flowchart LR
    S["Session starts"] --> M["Brain map"]
    Q["Request"] --> N["Fired notes"]
    N --> Sub["Subagent: map + notes"]
    N --> G{"Agent searches code"}
    G -->|"brain covers it"| C["Notes + code: files beside the search"]
    G -->|"new ground"| X["Search as usual"]
    D["doctor"] -.->|"checks"| M
```

### v0.7.0: one call answers, tied to the code

**The problem.** The brain told agents which part of the system a question was about, but stopped one step short of the answer: a note named a folder like `src/orders/**`, and the agent still had to grep and read to find the function and check what it really does. `search` used a weaker ranking than the hooks and often put the wrong neuron first. And a note could quietly go out of date when the code changed, with nothing to say so.

**What we built.**

- **A code index.** Every function, class, method, route and table in the repo, with its line, the comment above it and what it calls, joined to the neuron that owns its file. It lives in `brain/.index/` (never committed) and only rescans files that changed. Language-neutral patterns cover JavaScript and TypeScript, Python, Java, Kotlin, Dart, Go, Rust, Swift, C# and SQL.
- **`ask "<question>"`: one call per question.** It reads the question's shape (where, how, why, what depends) and answers in short labelled lines: the code lines that answer (`at file:line`), the owning neuron, the one or two sentences of its notes that answer, rules and links, and the range to `open`. It says when it isn't sure instead of guessing, and when the code changed after the note was written, so the agent trusts the code there. `--json` gives the same answer to scripts.
- **Exact lines everywhere.** Fired notes carry `at:` lines, a code search for a defined name is told its line, and `search` uses the same ranking as `ask`.
- **Facts tied to the code.** `fact <id> "refunds over 30 days need approval @approveRefund"` records a fact with an anchor stamped with that code's hash. When the code changes, `ask` marks the fact, `check` lists it, and the hook after an edit says so while the agent is still in that code. `fact <id> --refresh` re-stamps it once it is checked. Nothing in today's notes is dropped or rewritten.

**Measured.** On this repo's own brain, with 22 plain-English questions, the first code line of one `ask` call was in the right file for 20 (91%), at about 280 tokens and 0.2 s an answer. On a real multi-repo app (web, mobile and backend) it finds code the notes describe far better than code they don't mention: for 40 questions about randomly picked classes, the right note came first for 17 (7 with v0.6.0's `search`) but the right file came first only once. So treat `at:` lines as a strong hint where the notes name the code, and write notes that name each area's main classes. Building this also found and fixed a bug where a large submodule was left out of the brain's view.

In a full benchmark on that app (26 coding, change-request, bug, edge-case, decision and question tasks, one run each), this version, v0.5.1 and v0.1.0 all got 26 of 26 right; a plain agent got 22, missing four tasks that depend on unwritten owner decisions. This version cost about the same as v0.5.1 ($45 against $44), made fewer searches and reads than a plain agent (170 against 275), and was the only one whose agents warned that a parallel session was editing the same files. Its prompt hook takes about 0.36 s on that app, against 0.21 s for v0.5.1.

```mermaid
flowchart LR
    Q["Question"] --> A["ask"]
    N["Neurons: notes, facts"] --> A
    C["Code index: symbols, lines, calls"] --> A
    A --> L["at file:line + owning neuron"]
    A --> F["The sentences that answer"]
    A --> S{"Code changed since the note?"}
    S -->|"yes"| T["Flag it: trust the code, refresh the fact"]
```

### v0.8.0: rules the agent works out itself

**The problem.** Rules only helped when a person had written them down, and they reached an agent only when words or file names matched. And `ask` showed only three code lines, so it often left out code that had to change too.

**What we built.**

- **"Build the brain" does everything.** `build --all` goes from an empty brain to a map of the code, its rules and its links in one request. It can stop anywhere and go on later.
- **`learn` works rules out.** neurolane gathers the evidence (code, callers, tests, history, docs, and any ticket, spec, schema or log you hand it) and the agent adds the common sense. Each rule is kept with its evidence and marked assumed until you confirm it. One you reject stays rejected.
- **Rules follow the links.** Change a function and you see the rules of what it calls and what calls it, even if none of them mentions your file.
- **More of the right code in one call.** Under the first lines of an `ask`, `link` shows what the code calls and what calls it, `more` lists up to 40 other places grouped by file (`--places N`), and `test` names the tests that reach it. Calls are followed through imports, parent classes and stated types; a guess is marked `?`.
- **Better reading of the code.** C and C++ functions are found from their braces and headers, and callbacks, lambdas and other unnamed functions are listed too.
- **Less repetition.** `ask` doesn't list the same places twice in a session, and learns from which code was edited after a question.
- **Repos you haven't cloned.** `ask --repo <git url> "<question>"`.

**Measured.** On 240 past changes in four open-source repos, the places `ask` lists hold 62% of the functions each change edited, against 21% for v0.7.0, in about 690 tokens instead of 140. In a test with real agents on 24 tasks this made no difference to the result: agents with and without it found the same code. On two C++ projects the code index finds 95% and 94% of the functions, against 47% and 3% before.

The rules know no language or framework. They were tried on one open-source project each in Python, TypeScript, Go, Rust and Java. Whether agents make fewer mistakes with them has not been measured yet.

```mermaid
flowchart LR
    E["Code, callers, tests, history, docs, tickets"] --> W["learn: worksheet"]
    W --> A["Agent's common sense"]
    A --> R["Rules + evidence (assumed)"]
    P["You confirm or reject"] --> R
    R -->|"along function links"| X["Shown at the next edit or ask"]
```

## Install a release

Pick a version from [Releases](https://github.com/ankur-dm/neurolane/releases) and pin it. From the root of the repo you want to map:

```sh
V=v0.8.1
curl -fsSL https://github.com/ankur-dm/neurolane/releases/download/$V/neurolane-$V.tar.gz \
  | tar -xz --strip-components=1 neurolane-$V/brain
node brain/neurolane.mjs init --vision "One or two sentences about the product"
node brain/neurolane.mjs install --target all    # or pick targets, see below
cp brain/git-hooks/post-merge .git/hooks/
```

On Windows, download `neurolane-$V.zip` instead and copy its `brain/` folder into your repo. Each release also has a `SHA256SUMS` file to check the download against.

### Agent platforms

`install --target` takes a comma-separated list. The default is `claude,codex,agents`.

| Target | For | Protocol goes into | Skills go into | Hooks |
| --- | --- | --- | --- | --- |
| `claude` | Claude Code | `CLAUDE.md` | `.claude/commands/` (as `/brain-*`) | `.claude/settings.json`: session map, prompt, subagent, search notes, edit gate and notes, shell edits, finish check |
| `codex` | OpenAI Codex | `AGENTS.md` | `.agents/skills/` | `.codex/hooks.json`: the same set. Codex runs project hooks once you trust them in `/hooks` |
| `agents` | Cursor, OpenCode, Amp, Jules, Kiro, Goose, Aider and other `AGENTS.md` agents | `AGENTS.md` | `.agents/skills/` | none: the protocol tells the agent to run `ignite` and `gate` |
| `gemini` | Gemini CLI | `GEMINI.md` | `.gemini/skills/` | `.gemini/settings.json`: the same set, with search notes after the search |
| `copilot` | GitHub Copilot | `AGENTS.md` | `.github/skills/` | `.claude/settings.json`, which Copilot CLI reads too |
| `all` | every target above | | | |

After installing, restart the agents, send one prompt, and run `node brain/neurolane.mjs doctor`. It lists each wired agent and says when its hooks last ran, or why they have not (agent not restarted, Codex hooks not trusted yet, hooks from an older version).

Skills use the [Agent Skills](https://agentskills.io) `SKILL.md` format. For an agent that reads none of these files, put `brain/setup/protocol.md` in its system prompt.

### Upgrade

Upgrades replace only the CLI, engine, skills and hooks. Your neurons, lanes, synapses and `schema.yaml` stay as they are.

```sh
V=v0.8.1
rm -rf brain/engine brain/setup brain/git-hooks
curl -fsSL https://github.com/ankur-dm/neurolane/releases/download/$V/neurolane-$V.tar.gz \
  | tar -xz --strip-components=1 neurolane-$V/brain
node brain/neurolane.mjs install --target all   # refresh the protocol, skills and hooks
node brain/neurolane.mjs version
```

Read [`CHANGELOG.md`](CHANGELOG.md) before a minor upgrade while neurolane is on 0.x: breaking changes and their migration steps are listed there.

## Using it

Restart your agent, then ask it to "build the brain" (`/brain-build` in Claude Code). One go maps the code, works out the team rules, links the parts and writes the summaries. After that, just work as usual: the agent reads fired neurons, opens a lane for each change and keeps the brain up to date.

Commands you will use most (all run as `node brain/neurolane.mjs <command>`):

| Command | What it does |
| --- | --- |
| `overview` | The vision and top branches, summaries only. |
| `ask "<question>"` | One call for a question: the code lines, the owning neuron and the notes that answer. |
| `search <words>` | Find neurons, with their best code line. |
| `fact <id> "... @symbol"` | Record a fact tied to code, flagged when that code changes. |
| `pack <id> --budget 4000` | The smallest useful context for a job. |
| `impact <id>` | What a change to this neuron would reach. |
| `lane open --ask "..."` | Check an ask and open a lane for this branch. |
| `lane peers` | Other sessions' related open lanes. |
| `layout --write` | Record this repo's folders and naming. |
| `eco overview` | This service's plugs and sockets (alpha). |
| `check` | Validate the graph and list loose ends. |
| `view` | Write `brain/viewer.html`, a map you can open in a browser. |

To describe how this service connects to others (its clients, the services it calls, rate limits, config, security and deploy), run the `brain-eco` skill. It keeps that map in `brain/ecosystem/`, out of everyday context, and `node brain/neurolane.mjs eco join --with ../other-service` combines two services' maps so an agent sees one system. Across many services, each one publishes its card to a shared registry folder (`eco publish`), hears only about changes that reach its own plugs (`eco changes`), and can see how far a change would travel (`eco cascade`). This is an alpha: see [the spec](brain/setup/ecosystem/SPEC.md).

`help` lists every command. In your deploy pipeline, after a successful production deploy, run:

```sh
node brain/neurolane.mjs lane promote --merged
```

Then commit the `brain/` changes.

## Docs

- [`brain/setup/protocol.md`](brain/setup/protocol.md): the protocol every agent session follows. `install` copies it into `CLAUDE.md`, `AGENTS.md` or `GEMINI.md`.
- [`brain/README.md`](brain/README.md): file layout, neuron fields, and the details of ignition, lanes and parallel sessions.
- [`brain/setup/ecosystem/SPEC.md`](brain/setup/ecosystem/SPEC.md): the open `neurolane-eco/v1` format for sockets, plugs and ops (alpha).
- [`CHANGELOG.md`](CHANGELOG.md): what changed in each release.
- [`RELEASING.md`](RELEASING.md): what a version number promises, and how to cut a release.
- Tests: `npm test` (Node 18 or later, no install step).

## License

[MIT](LICENSE)
