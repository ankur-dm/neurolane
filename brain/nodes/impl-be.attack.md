---
id: impl-be.attack
kind: impl-be
title: "Self-attack: edge cases in code with no diff"
parent: impl-be.cli
lifecycle: active
version: 3
created: 2026-12-21
updated: 2026-12-21
summary: "Self-attack mode: treats main as possibly broken, finds the use cases the code implements and the edge cases it already has (bypasses, poison), with evidence lines, so an agent can hunt bugs that no diff shows."
on_fire: "brain/engine/attack.mjs: surfaces() finds routes/commands/jobs (decorators, view classes with get/post, route tables), reach() follows calls via boot.resolve, GUARD/WRITE name patterns. Findings: whole-repo checkCalls with loose unique-method receivers (py/js/ts/go only), optionalKeys (x['k'] vs .get('k') elsewhere), aliasGaps (plural missing in alias tuples, sent by a template). guardGaps and hunt are hints, not findings. writeUsecases keeps facet.usecases. Regex-level; no data-flow."
facts:
  - "guard gaps are listed as hints to check, never as findings @guardGaps#v3.0b217530"
  - "whole-repo call checks run only on Python, JS/TS and Go files and skip constructors @attackMap#v3.fb170b8e"
receptors:
  terms: [attack, self-attack, edge case, bypass, poison, guardrail, use case, hidden bug]
  symbols: []
  paths: [brain/engine/attack.mjs]
facets: []
refs: []
tags: []
changelog: ["2026-12-21 v2: added a fact", "2026-12-21 v3: added a fact"]
---

## Digest



## Body


