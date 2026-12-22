---
id: impl-be.rules
kind: impl-be
title: "Rules: check what neurons promise"
parent: impl-be.cli
lifecycle: provisional
lane: claude-project-thread-09i077
version: 1
created: 2026-12-22
updated: 2026-12-22
summary: "Checks the facts neurons hold against all the code they are about: a rule brings up its places, the reader gives a verdict, and it reopens when that code changes. Finds broken business logic that reading page by page misses."
on_fire: "brain/engine/rules.mjs: placedRules matches a fact to code by @anchors and by `names` used in at most 14 functions; verdicts in brain/rules.json; gaps() lists functions no rule is about. How to write rules: brain/setup/rules-guide.md. Wagtail, 24 new planted bugs, 3 sessions each: 18 with rules, 10 plain, 15 plain divided. Costs one rule-writing pass. One project, one trial."
receptors:
  terms: [rules, business rules, invariants, verdict, gaps]
  symbols: [placedRules, rules, gaps]
  paths: [brain/engine/rules.mjs, brain/setup/rules-guide.md]
refs: []
tags: []
---

## Digest



## Body


