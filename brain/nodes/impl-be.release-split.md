---
id: impl-be.release-split
kind: impl-be
title: Divide a release for review
parent: impl-be.review
lifecycle: provisional
lane: claude-project-thread-09i077
version: 1
created: 2026-12-23
updated: 2026-12-23
summary: Cuts a diff too big for one reader into even parts, one per agent, each changed place with the unchanged code that relies on it, and tracks what no agent was shown.
on_fire: "brain/engine/release.mjs: releaseUnits makes hunks (layout, type and import changes left out) and lists uses, same-named definitions and names taken away but still used; splitRelease plans parts by file; releasePart pages and records; releaseLeft names the rest. Points, never judges: no verdict of its own."
receptors:
  terms: [release, split, divide, parts, big diff, regression, coverage]
  symbols: []
  paths: [brain/engine/release.mjs]
refs: []
tags: []
---

## Digest



## Body


