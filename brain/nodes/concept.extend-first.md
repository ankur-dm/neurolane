---
id: concept.extend-first
kind: concept
title: Extend existing code before adding files
parent: vision
lifecycle: active
version: 3
created: 2026-12-05
updated: 2026-12-08
summary: Agents using neurolane must change code where it already lives and follow the target repo's layout and naming. New files are a last resort, placed beside their siblings. Fixes user reports of new-file sprawl.
on_fire: "Fired, impact, pack and read lines show code: (paths, refs). layout --write records folders, naming and test placement in facet.layout, shown on lane open. A new file no neuron covers, a copy-like name, or a name that repeats a sibling's whole name (OtpRateLimitFilter beside RateLimitingFilter) triggers a warning (post-edit hook, gate) with owners, siblings and naming; repoFiles includes submodule files. Warn only, never block."
receptors:
  terms:
    - new file
    - new files
    - extend
    - existing file
    - append
    - repo structure
    - layout
    - conventions
    - file placement
  symbols: []
  paths: []
facets: []
refs: []
tags: []
changelog:
  - "2026-12-06 v2: layout map and new-file warning"
  - 2026-12-06 promoted from lane claude-project-thread-jchnhq
  - "2026-12-08 v3: submodule-aware repoFiles; token lookalikes"
---

## Digest



## Body


