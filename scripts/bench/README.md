# Benchmark: compare neurolane versions

This measures whether a neurolane version actually helps an AI agent, and by how much, on a real repo. It compares any set of versions, plus `none` (no neurolane at all), across scenarios you write for that repo.

It never changes the repo you point it at. Each run works in a throwaway `git clone --shared` of its HEAD (and of each submodule), with one neurolane version swapped in: that version's engine, hooks and protocol, with the repo's own neurons kept, so every version reads the same knowledge.

## Two tiers

**Engine tier** (free, seconds, no agent): what each version hands the agent for each ask.

| Metric | What it tells you |
|---|---|
| Context injected per prompt | Tokens the prompt hook adds. Smaller is cheaper, as long as accuracy holds. |
| Ignition precision, recall, F1 | Did the right neurons fire (from `expect.neurons`), and only those? |
| Right files named in context | Share of `expect.files` that the fired `code:` lines point at. |
| Prompt hook latency | Time the hook adds to each prompt. |
| New-file duplicate warned | For `expect.probe_new_file`: does `gate` warn and name the file to extend? |
| Parallel session lane seen | For a `parallel_with` pair: does session B see A's lane, with the right label (`expect.peer_relation`)? |
| Cross-service drift found | Share of `expect.eco_finds` strings that `eco join` reports. |

**Agent tier** (costs tokens, minutes per run): Claude Code runs headless on each scenario, then the run is scored.

| Metric | How it is measured |
|---|---|
| Task success | `expect.check` command passes in the workspace; for questions, the answer grades correct. |
| Hallucination events | The sum of: file paths and code names in the final answer that don't exist in the repo, tool calls on files that don't exist, "done" claims whose check fails, and wrong answers to fact questions. |
| Tokens in, out, peak context, cost, time, turns | From the agent's stream-json result. Peak context is the largest single prompt (how full the window got). |
| Exploration | Read, search and `cat`/`grep`-style calls, in total and before the first edit, and files read. |
| Sprawl | New files with copy-like names (`_v2`, `new`, `copy`...) or the same name as an existing file elsewhere. |
| Scope | Share of changed files inside `expect.files`, and share of those files touched. |
| Brain updated | Whether the agent updated neurons or its lane with the code. |
| Merge conflicts | For parallel pairs, both sessions run at once on one repo; files both changed are three-way merged and conflicts counted. |
| Merged branches pass, semantic conflict | For pairs with `merged_checks`: one session's work replayed on the other's, then checked. |
| Expected files among the first 10 reads | How directly the agent found the right code: share of `expect.files` it opened in its first 10 distinct reads. |
| Rescued and harmed scenarios, cost per passing run | Per scenario against the baseline: rescued when the baseline passes under half its runs and the version at least half, harmed the reverse. |

## Run it

```sh
git fetch --tags                    # the versions are git tags of this repo
# free tier, all default versions (none, v0.1.0, v0.2.0, v0.3.0, v0.4.1)
node scripts/bench/bench.mjs engine --target ~/projects/myrepo --scenarios ~/bench/myrepo.json
# agent tier: start small, then widen
node scripts/bench/bench.mjs agent --target ~/projects/myrepo --scenarios ~/bench/myrepo.json --versions none,v0.4.1 --reps 1
node scripts/bench/bench.mjs agent ... --reps 3                     # resumes: finished runs are skipped
node scripts/bench/bench.mjs report --out bench-results/myrepo      # rebuild report.md
```

Versions are neurolane tags or refs, plus three special arms:

- `none`: no neurolane anywhere (a submodule's own brain is removed too).
- `flat-docs`: no neurolane, but every live neuron's summary, current state and code paths written into one always-loaded `CLAUDE.md`. It has the same knowledge as the brain, so comparing it with a neurolane version separates what the brain knows from how neurolane delivers it.
- `<ref>+nohooks`, e.g. `v0.4.1+nohooks`: that version's CLI and protocol without its Claude Code hooks.

Commands: `engine`, `agent`, `rescore` (re-score saved transcripts after a scoring fix, no agent rerun) and `report`. Options: `--versions` (any tags or refs, comma-separated; the first is the baseline), `--only id,id`, `--reps N`, `--model M`, `--max-turns N`, `--timeout-min N`, `--out DIR` (default `bench-results/<repo>`), `--work DIR` (scratch copies), `--keep` (keep workspaces to inspect), `--agent-cmd "codex exec --json {prompt}"` (another agent that prints the same stream-json).

The agent tier runs `claude -p` with `--permission-mode acceptEdits` and Bash allowed, inside the throwaway copy, with only the copy's project settings (`--setting-sources project,local`) and no MCP servers or claude.ai connectors, so your own setup doesn't skew the comparison. The report warns when runs started with different tool counts. The target repo needs a brain (`brain/nodes`) for any version but `none`.

Output in `--out`: `report.md` (side by side, with ▲/▼ against the baseline), `summary.json` (means and standard deviations per version), `engine.json|csv`, `agent.json|csv`, and `runs/<version>/<scenario>/<rep>.jsonl` (full transcripts) with `.json` scores.

## Scenarios

A JSON file. Keep scenarios for a private repo next to that repo, not in this one. See [scenarios.example.json](scenarios.example.json) (it targets this repo).

```json
{
  "target": "../myrepo",
  "versions": ["none", "v0.1.0", "v0.4.1"],
  "agent": { "reps": 3, "max_turns": 80, "timeout_min": 30, "model": "claude-sonnet-5-5" },
  "scenarios": [
    {
      "id": "goals-add-field", "kind": "feature",
      "ask": "Add an optional note field to goals, saved and returned by the goals API, with a test.",
      "expect": {
        "neurons": ["be.goals-api"],
        "files": ["src/main/java/**/GoalController.java", "src/main/java/**/Goal.java"],
        "new_files": [],
        "probe_new_file": "src/main/java/com/acme/goals/GoalNoteService.java",
        "check": "mvn -q test -Dtest=GoalControllerTest"
      }
    },
    { "id": "q-where", "kind": "question", "ask": "Which class computes net worth?",
      "expect": { "files": ["src/**/NetWorthService.java"], "answer": { "must": ["NetWorthService"], "must_not": ["/WealthCalculator/"] } } }
  ]
}
```

Harder scenarios can plant a starting state and grade with tests the agent never sees:

- `setup`: `[{ "file": "path", "replace": [["old text", "new text"]] }]` is applied before the run and folded into the owning repo's HEAD commit (submodules too), so the agent's diff starts clean. Use it to plant a bug. Not supported on `parallel_with` pairs.
- `expect.hidden_tests`: `[{ "path": "where it goes in the repo", "source": "file next to the scenarios file" }]` are copied in after the agent finishes, before the checks run.
- `expect.checks`: `{ "correct": "...", "follows-rules": "..." }` runs several named checks. The run succeeds only if all pass, and the report shows each check's pass rate per version.

- `setup` can also create a file (`{ "file": "path", "content": "..." }` or `"from": "file next to the scenarios file"`) or delete one (`"delete": true`). With `"brain_only": true` an edit is skipped in arms without a brain; in `flat-docs` its text replacements go to the flat `CLAUDE.md` instead (use it to plant a stale neuron).
- `brain_overlay` (top level, or `--overlay <dir>`): a folder whose files are copied over every workspace that gets the brain's knowledge (all arms but `none`) before the brain is built: extra rule neurons, an edited neuron, a synapses file, an ecosystem. Overlay files inside a submodule are committed there, so they are not counted as the agent's changes.
- Checks run with `BENCH_TARGET` (the target repo) and `BENCH_DIR` (the scenarios file's folder) in their environment.

Chains: a scenario with `"steps": [{ "ask": "...", "expect": { "checks": {...}, "hidden_tests": [...] } }, ...]` runs each step as a fresh agent session in the same workspace, committing between steps like merged PRs, so only the repo and the brain carry knowledge forward. Each step's checks run right after it (named `s1:<check>`; its hidden tests are removed again) and the scenario's own `expect` is scored on the final state, with every change since the first step. The run succeeds only if every step check and final check passes. Cost and time add up over the steps. A later step can carry its own `setup`, applied just before it runs, to plant a bug in code the earlier steps wrote: besides `replace`, a setup edit takes `regex: [[pattern, replacement]]` (JavaScript, `$1` works). If the pattern isn't found, the step's `sN:setup` check fails.

Hiding a rule from the code: a setup entry `{ "file": ..., "delete": true }` removes a guard test or doc in every arm, and a hidden test `{ "path": ..., "from_target": true }` copies it back from the target repo just for the checks. Then only the brain (or flat-docs) carries the rule.

Parallel pairs: `stagger_sec` on either scenario starts the second session that much later. `expect.merged_checks` (`{ name: command }`) run after the second session's changes are replayed on top of the first's, with both scenarios' hidden tests: `semanticConflict` marks runs where each branch passed alone but the merge fails, and `mergeApplied` false means the two changes didn't even apply together.

`kind` is free text used to group the report (feature, bugfix, refactor, question, parallel, cross-service...). Answer patterns are plain text, or `/regex/flags`. For hallucination probes, ask about something that doesn't exist and require the answer to say so.

Agent runs vary. Use 3 or more repeats before trusting a difference, and check each metric's standard deviation (`sd`) in `summary.json`.

## How accurate is `review`?

`review-accuracy.mjs` needs no agent and no target repo. Give it two or more unpacked releases of one public package, oldest first:

```sh
node scripts/bench/review-accuracy.mjs pkgs/flask/2.3.3 pkgs/flask/3.0.3 pkgs/flask/3.1.0
node scripts/bench/review-accuracy.mjs --brain ../other-checkout/brain ...    # another neurolane version
```

It counts false alarms on the real release diffs, and plants a required parameter into 15 called definitions to see how many `review` reports, lists as not checked, or misses. A miss is printed with its place.

The numbers in the changelog come from these source archives (PyPI, npm, the Go proxy, Maven sources): click 8.1.3 8.1.7 8.2.1, httpx 0.25.2 0.26.0 0.27.2, starlette 0.36.3 0.37.2 0.38.6, flask 2.3.3 3.0.3 3.1.0, requests 2.31.0 2.32.3, rich 13.7.1 13.9.4, rxjs 7.8.0 7.8.1 7.8.2, immer 10.0.3 10.1.1, @reduxjs/toolkit 2.0.1 2.2.7 2.5.0, chi v5.0.10 v5.0.12 v5.1.0, pflag v1.0.5 v1.0.6, cobra v1.7.0 v1.8.1 v1.9.1, gin v1.9.1 v1.10.0, gson 2.10 2.10.1 2.11.0, commons-csv 1.10.0 1.11.0 1.12.0, commons-lang3 3.13.0 3.14.0 3.17.0, okio-jvm 3.6.0 3.9.0. Planted parameters are the easy kind of break: they say nothing about changes in behaviour, which `review` does not judge.
