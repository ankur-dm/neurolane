---
id: impl-be.cli
kind: impl-be
title: neurolane CLI and engine
parent: vision
lifecycle: active
version: 16
created: 2026-12-05
updated: 2026-12-24
summary: "The zero-dependency Node CLI (brain/neurolane.mjs) and its engine modules: storage, graph queries, ignition, lanes, hooks, maintenance and viewer. Everything users run, and what the /brain-* skills call."
on_fire: "Entry brain/neurolane.mjs; modules in brain/engine/*.mjs. ignite ranks by charge plus idf-weighted match score, concepts get own slots, pin_on pins rules to ask intents. hooks.mjs: session (one line for an open lane; after a compaction the request's notes and rules come back), prompt (readOnlyAsk: a review gets reviewPointer only, a question notes without lane text, an ask that names a plan file a line to run ignite per step), subagent notes, pre-search (at most two one-line pointers, exact lines, a function's call sites), pre-edit gate, post-edit, post-bash, stop finish check; --agent dialects. Tests in brain/test. Command or output changes are semver contract changes."
facts:
  - "a review ask gets only the review pointer and owners from the prompt hook; a question gets notes without the lane text; anything with a change verb is a change @readOnlyAsk#v3.789fcdcf"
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
  - "2026-12-21 v10: read-only asks (review, question) get a pointer, not notes; search notes capped per ask; a function search gets its call sites"
  - "2026-12-21 v11: added a fact"
  - "2026-12-21 v12: facts re-checked against the code"
  - "2026-12-21 v13: facts re-checked against the code"
  - "2026-12-22 v14: automatic context cut after the v0.5.0 comparison"
  - "2026-12-22 v15: plan asks"
  - "2026-12-24 v16: facts re-checked against the code"
---

## Digest



## Body


