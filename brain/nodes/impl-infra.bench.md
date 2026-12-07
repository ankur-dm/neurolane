---
id: impl-infra.bench
kind: impl-infra
title: Benchmark harness
parent: vision
lifecycle: provisional
lane: claude-project-thread-52vyep
version: 2
created: 2026-12-07
updated: 2026-12-07
summary: "Measures whether a neurolane version helps agents, comparing versions or none on a real repo. Engine tier scores what each version injects: context, ignition accuracy, files, guard rails. Agent tier runs Claude headless and scores success, hallucination, tokens, sprawl, conflicts."
on_fire: "scripts/bench/: bench.mjs CLI (engine, agent, report), workspace.mjs (git clone --shared of target + submodules, engine swapped from a neurolane tag, none strips it), engine.mjs (hook prompt, gate, lane peers, eco join probes), agent.mjs (claude -p stream-json, parallel pairs via worktree, merge-file conflicts), score.mjs (pure scoring), report.mjs (md/json/csv). Not shipped in archives. Scenario ground truth for private repos lives beside them. Hook output format changes need parseFired updates."
receptors:
  terms:
    - benchmark
    - bench
    - "compare versions:0.9"
    - "performance:0.7"
    - "hallucination:0.8"
    - "metrics:0.7"
    - "context usage:0.7"
    - "evaluation:0.7"
  symbols: [runEngine, runAgents, scoreRun, parseTranscript, prepare, renderReport]
  paths: ["scripts/bench/**"]
facets: []
refs: []
tags: []
changelog: ["2026-12-07 v2: shorter summary"]
---

## Digest



## Body


