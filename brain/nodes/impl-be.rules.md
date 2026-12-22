---
id: impl-be.rules
kind: impl-be
title: "Rules: check what neurons promise"
parent: impl-be.cli
lifecycle: provisional
lane: claude-project-thread-09i077
version: 6
created: 2026-12-22
updated: 2026-12-22
summary: "Holds the team's rules: lists every rule by title for the agent to choose from, lists those about chosen files, or shows a rule with all its places for a verdict that reopens when that code changes."
on_fire: "brain/engine/rules.mjs. ruleTitles/readMany: rules --titles, then read <name> ...; the prompt hook points there once per session above 40 rules (titlesPointer, ignition.rule_titles_over), because word matching showed 26 of 46 needed rules among 1,000 and agents choosing by title 44-45. placedRules finds a fact's code by @anchors and rare names. rules --for <files>: rules about them, no code. Plain rules shows code per rule, verdicts in brain/rules.json. gaps(): code no rule is about. No gain for whole-codebase bug hunts."
receptors:
  terms: [rules, business rules, invariants, verdict, gaps]
  symbols: [placedRules, rules, gaps]
  paths: [brain/engine/rules.mjs, brain/setup/rules-guide.md]
facets: []
refs: []
tags: []
changelog:
  - "2026-12-22 v2: Gitea results"
  - "2026-12-22 v3: no claim over plain reading"
  - "2026-12-22 v4: extra findings checked"
  - "2026-12-22 v5: equal-effort result"
  - "2026-12-22 v6: agent chooses rules by title"
---

## Digest



## Body


