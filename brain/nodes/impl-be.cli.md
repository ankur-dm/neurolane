---
id: impl-be.cli
kind: impl-be
title: neurolane CLI and engine
parent: vision
lifecycle: active
version: 7
created: 2026-12-05
updated: 2026-12-07
summary: "The zero-dependency Node CLI (brain/neurolane.mjs) and its engine modules: storage, graph queries, ignition, lanes, hooks, maintenance and viewer. Everything users run, and what the /brain-* skills call."
on_fire: "Entry brain/neurolane.mjs; modules in brain/engine/*.mjs. ignite ranks by charge plus idf-weighted match score, skips notes over budget, gives concepts own slots (concept_slots/concept_budget) and pins neurons with pin_on to ask intents (ignition.intents, e.g. bugfix). hooks.mjs: prompt, pre-edit, post-edit, post-bash (files a shell command changed: fire rules, record in lane), and stop (finish check: only rules not shown since the ask, once per file set; ignite records shown notes in state). layout, peers, ecosystem, install as before. Tests in brain/test. Command or output changes are semver contract changes."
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
---

## Digest



## Body


