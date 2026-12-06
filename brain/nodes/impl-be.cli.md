---
id: impl-be.cli
kind: impl-be
title: neurolane CLI and engine
parent: vision
lifecycle: active
version: 4
created: 2026-12-05
updated: 2026-12-06
summary: "The zero-dependency Node CLI (brain/neurolane.mjs) and its engine modules: storage, graph queries, ignition, lanes, hooks, maintenance and viewer. Everything users run, and what the /brain-* skills call."
on_fire: "Entry brain/neurolane.mjs; modules in brain/engine/*.mjs. ignite/impact/pack/read print code: lines (codeOf in graph.mjs). layout.mjs: 'layout --write' builds facet.layout from git ls-files; newFileAdvice warns on uncovered or copy-like new files via post-edit hook and 'gate'. install.mjs wires protocol, skills and hooks. Tests in brain/test on Node 18/20/22. Command or output changes are semver contract changes."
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
---

## Digest



## Body


