---
id: impl-be.sweep
kind: impl-be
title: "Sweep: read code once, divide audits"
parent: impl-be.cli
lifecycle: provisional
lane: claude-project-thread-09i077
version: 2
created: 2026-12-22
updated: 2026-12-22
summary: Prints code as logic only, remembers on disk which functions any session was shown, and divides a whole codebase into even parts for several agents. For audits of code too big for one agent to read.
on_fire: "brain/engine/sweep.mjs. The reader picks files and functions (pick); split/partFiles divide; seen.json in brain/.index holds a hash per function, so changed code comes back. Shown is not checked: for that, use rules. In training, reading this way found no more planted bugs than a plain agent; dividing helps when the code is too big for one agent."
receptors:
  terms: [sweep, audit, coverage, split, unread]
  symbols: [sweep, pick, split, unread, readShare, compact]
  paths: [brain/engine/sweep.mjs]
facets: []
refs: []
tags: []
changelog: ["2026-12-22 v2: rules added"]
---

## Digest



## Body


