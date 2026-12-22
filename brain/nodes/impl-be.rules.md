---
id: impl-be.rules
kind: impl-be
title: "Rules: check what neurons promise"
parent: impl-be.cli
lifecycle: provisional
lane: claude-project-thread-09i077
version: 3
created: 2026-12-22
updated: 2026-12-22
summary: "Holds the facts neurons keep against the code they are about: lists the rules for chosen files, or shows a rule with all its places for a verdict that reopens when that code changes."
on_fire: "brain/engine/rules.mjs. placedRules finds a fact's code by @anchors (Type.method also in Go/Rust) and by rare `names`. rules --for <files>: the rules about them, no code (rulesFor), for an agent reading those files; prefer it. Plain rules shows code per rule, verdicts in brain/rules.json: too much reading on big code. gaps(): code no rule is about. Planted bugs found, rules vs plain divided: Wagtail 18 vs 15, Gitea 14 vs 21, Gitea with --for 21 vs 21. No proven gain over dividing."
receptors:
  terms: [rules, business rules, invariants, verdict, gaps]
  symbols: [placedRules, rules, gaps]
  paths: [brain/engine/rules.mjs, brain/setup/rules-guide.md]
facets: []
refs: []
tags: []
changelog: ["2026-12-22 v2: Gitea results", "2026-12-22 v3: no claim over plain reading"]
---

## Digest



## Body


