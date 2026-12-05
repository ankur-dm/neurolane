---
id: impl-be.cli
kind: impl-be
title: neurolane CLI and engine
parent: vision
lifecycle: active
version: 2
created: 2026-12-05
updated: 2026-12-05
summary: "The zero-dependency Node CLI (brain/neurolane.mjs) and its engine modules: storage, graph queries, ignition, lanes, hooks, maintenance and viewer. Everything users run, and what the /brain-* skills call."
on_fire: "Entry is brain/neurolane.mjs; modules in brain/engine/*.mjs. 'version' prints VERSION (brain/engine/version.mjs). 'install --target claude,agents,gemini,copilot|all' (brain/engine/install.mjs) writes the protocol block, SKILL.md skills and Claude hooks. 'gate <path>' is the lane check for hookless agents. Tests in brain/test on Node 18/20/22. A command or flag change is a semver contract change."
receptors:
  terms: [cli, command, engine, neurolane.mjs]
  symbols: [install, gate, parseTargets, commandToSkill, VERSION]
  paths: [brain/neurolane.mjs, "brain/engine/**", "brain/test/**", brain/README.md]
facets: []
refs: []
tags: []
changelog: ["2026-12-05 v2: install targets, gate and version commands"]
---

## Digest



## Body


