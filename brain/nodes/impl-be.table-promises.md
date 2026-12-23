---
id: impl-be.table-promises
kind: impl-be
title: Checks derived from what is stored
parent: impl-be.cli
lifecycle: provisional
lane: claude-project-thread-09i077
version: 1
created: 2026-12-23
updated: 2026-12-23
summary: Shows per table what its declaration promises beside every place that makes, reads, changes or removes its records, and runs the checks an agent derives from it on this code and an older version.
on_fire: "brain/engine/tables.mjs: readTables finds declarations (SQL, Django, SQLAlchemy, decorators, Go tags, Prisma) and follows inheritance; usesOf sorts functions by the verbs they call and lists classes that open the table; runChecks compares failing test names between the checkout and a temporary worktree of the base, and keeps commands in brain/checks.json. It derives no expectations itself: the agent does."
receptors:
  terms:
    - table
    - schema
    - column
    - crud
    - lifecycle
    - validation
    - constraint
    - discovery
    - checks
    - expected behaviour
  symbols: []
  paths: [brain/engine/tables.mjs]
refs: []
tags: []
---

## Digest



## Body


