---
id: impl-be.cli
kind: impl-be
title: neurolane CLI and engine
parent: vision
lifecycle: active
version: 3
created: 2026-12-05
updated: 2026-12-05
summary: "The zero-dependency Node CLI (brain/neurolane.mjs) and its engine modules: storage, graph queries, ignition, lanes, hooks, maintenance and viewer. Everything users run, and what the /brain-* skills call."
on_fire: "Entry is brain/neurolane.mjs; modules in brain/engine/*.mjs. ignite, impact, pack and read print each neuron's code: list (path receptors + refs, via codeOf in graph.mjs) so agents extend existing files. 'install --target ...' (install.mjs) writes protocol, skills and hooks; 'gate <path>' is the hookless lane check. Tests in brain/test on Node 18/20/22. Command or output changes are a semver contract change."
receptors:
  terms: [cli, command, engine, neurolane.mjs]
  symbols: [install, gate, parseTargets, commandToSkill, VERSION, codeOf, codeLine]
  paths: [brain/neurolane.mjs, "brain/engine/**", "brain/test/**", brain/README.md]
facets: []
refs: []
tags: []
changelog:
  - "2026-12-05 v2: install targets, gate and version commands"
  - "2026-12-05 v3: code: lines in ignition output"
---

## Digest



## Body


