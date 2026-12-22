---
id: impl-be.sweep
kind: impl-be
title: "Sweep: read code once, divide audits"
parent: impl-be.cli
lifecycle: provisional
lane: claude-project-thread-09i077
version: 1
created: 2026-12-22
updated: 2026-12-22
summary: Prints code as logic only, remembers on disk which functions any session was shown, and divides a whole codebase into even parts for several agents. For audits of code too big for one agent to read.
on_fire: "brain/engine/sweep.mjs. The reader picks files and functions (pick); split/partFiles divide; seen.json in brain/.index holds a hash per function, so changed code comes back. Training on pretix, Gitea and Wagtail: no more planted bugs found than a plain agent; letting it choose the order (sweep without names) was worse. Dividing helps only when the code is too big for one agent."
receptors:
  terms: [sweep, audit, coverage, split, unread]
  symbols: [sweep, pick, split, unread, readShare, compact]
  paths: [brain/engine/sweep.mjs]
refs: []
tags: []
---

## Digest



## Body


