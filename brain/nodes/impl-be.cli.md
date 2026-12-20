---
id: impl-be.cli
kind: impl-be
title: neurolane CLI and engine
parent: vision
lifecycle: active
version: 9
created: 2026-12-05
updated: 2026-12-20
summary: "The zero-dependency Node CLI (brain/neurolane.mjs) and its engine modules: storage, graph queries, ignition, lanes, hooks, maintenance and viewer. Everything users run, and what the /brain-* skills call."
on_fire: "Entry brain/neurolane.mjs; modules in brain/engine/*.mjs. ignite ranks by charge plus idf-weighted match score, concepts get own slots, pin_on pins rules to ask intents. hooks.mjs: session (brain map primer), prompt, subagent (primer + fired neurons), pre-search (notes for Grep/Glob/grep the brain covers, seeds only, once per ask), pre-edit gate, post-edit (also Codex apply_patch), post-bash, stop finish check; --agent dialects; heartbeats for doctor. Tests in brain/test. Command or output changes are semver contract changes."
receptors:
  terms: [cli, command, engine, neurolane.mjs]
  symbols:
    - install
    - gate
    - parseTargets
    - commandToSkill
    - VERSION
    - codeOf
    - codeLine
    - newFileAdvice
    - analyzeLayout
    - writeLayout
    - factCmd
  paths: [brain/neurolane.mjs, "brain/engine/**", "brain/test/**", brain/README.md]
facets: []
refs: []
tags: []
changelog:
  - "2026-12-05 v2: install targets, gate and version commands"
  - "2026-12-05 v3: code: lines in ignition output"
  - "2026-12-06 v4: layout command and new-file warning"
  - "2026-12-06 v5: parallel lanes: peers.mjs, lane peers"
  - "2026-12-06 v6: eco verb, edges lines, YAML inline maps"
  - "2026-12-07 v7: ranking, rule slots, intent pins and the stop hook from the v5 benchmark"
  - "2026-12-19 v8: new hooks and doctor"
  - "2026-12-20 v9: fact command"
---

## Digest



## Body


