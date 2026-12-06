---
id: impl-be.skills
kind: impl-be
title: Claude Code skills and hooks
parent: vision
lifecycle: active
version: 4
created: 2026-12-05
updated: 2026-12-06
summary: "The /brain-* slash commands and Claude Code hooks shipped in brain/setup/claude. They are thin prompts over the CLI, so they are versioned together with it rather than per skill."
on_fire: "Source of truth: brain/setup/claude/commands/*.md and brain/setup/protocol.md (mirrored in this repo's CLAUDE.md). Protocol section 2 and brain-change/brain-plan carry extend-before-add and fit-to-parallel-lanes rules: build on related lanes, stop on a real conflict. install converts commands to SKILL.md for .agents/.gemini/.github and writes the protocol into CLAUDE.md/AGENTS.md/GEMINI.md. Only Claude gets hooks."
receptors:
  terms: [skill, skills, slash command, brain-map, brain-change, hooks]
  symbols: []
  paths: ["brain/setup/**", "brain/git-hooks/**", CLAUDE.md]
facets: []
refs: []
tags: []
changelog:
  - "2026-12-05 v2: skills ship to every agent platform"
  - "2026-12-05 v3: extend-before-add rule"
  - "2026-12-06 v4: parallel lanes rule"
---

## Digest



## Body


