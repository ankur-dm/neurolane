---
id: impl-infra.bench
kind: impl-infra
title: Benchmark harness
parent: vision
lifecycle: active
version: 4
created: 2026-12-07
updated: 2026-12-08
summary: "Measures whether a neurolane version helps agents, comparing versions or none on a real repo. Engine tier scores what each version injects: context, ignition accuracy, files, guard rails. Agent tier runs Claude headless and scores success, hallucination, tokens, sprawl, conflicts."
on_fire: "scripts/bench/: bench.mjs CLI; workspace.mjs builds clean clones per arm (a tag's engine, none, flat-docs = every neuron in one CLAUDE.md, <ref>+nohooks, brain_overlay neurons); engine.mjs probes hook, gate, peers, eco; agent.mjs runs claude -p solo, as chains of sessions, or as staggered parallel pairs with merged checks; score.mjs and report.mjs score success, hallucination, retrieval, rescue and harm. Private scenarios live beside their repo."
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
changelog:
  - "2026-12-07 v2: shorter summary"
  - "2026-12-07 v3: Harder scenarios: flat-docs and nohooks arms, overlay, chains, staggered pairs with merged checks, retrieval and harm metrics"
  - "2026-12-07 v4: shorter"
  - 2026-12-08 promoted from lane claude-project-thread-52vyep
---

## Digest



## Body


