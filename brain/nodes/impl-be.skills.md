---
id: impl-be.skills
kind: impl-be
title: Claude Code skills and hooks
parent: vision
lifecycle: active
version: 3
created: 2026-12-05
updated: 2026-12-05
summary: "The /brain-* slash commands and Claude Code hooks shipped in brain/setup/claude. They are thin prompts over the CLI, so they are versioned together with it rather than per skill."
on_fire: "Source of truth: brain/setup/claude/commands/*.md and brain/setup/protocol.md (mirrored in this repo's CLAUDE.md). Protocol section 2 and brain-change/brain-plan carry the extend-before-add rule: update owning neurons, edit files under code:, new files only beside siblings. install converts commands to SKILL.md for .agents/.gemini/.github and writes the protocol into CLAUDE.md/AGENTS.md/GEMINI.md. Only Claude gets hooks."
receptors:
  terms: [skill, skills, slash command, brain-map, brain-change, hooks]
  symbols: []
  paths: ["brain/setup/**", "brain/git-hooks/**", CLAUDE.md]
facets: []
refs: []
tags: []
changelog: ["2026-12-05 v2: skills ship to every agent platform", "2026-12-05 v3: extend-before-add rule"]
---

## Digest



## Body


