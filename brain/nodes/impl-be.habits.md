---
id: impl-be.habits
kind: impl-be
title: "Habits: what code like this usually does"
parent: impl-be.cli
lifecycle: provisional
lane: claude-project-thread-09i077
version: 1
created: 2026-12-22
updated: 2026-12-22
summary: "The common-sense path read from code: where a thing lives and its lookalikes, places that break a habit most similar code follows, and a one-line-per-function map of rules, lookups, conditions and changes for audits."
on_fire: "brain/engine/habits.mjs: readHabits() parses every function's calls, arguments, conditions and class members once per run (about 2 s on 680 files, so it is not wired into edit hooks). Leads: habit, argument, member, compare, twin, counted from the repo with no known-name list. Random breakages leave a lead in only about 4 of 100 cases; --map is for the agent to compare. Not proven to help yet."
receptors:
  terms: [habit, lookalike, common sense, deviation, audit map, missing check]
  symbols: []
  paths: [brain/engine/habits.mjs]
refs: []
tags: []
---

## Digest



## Body


