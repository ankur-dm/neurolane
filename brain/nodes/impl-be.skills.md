---
id: impl-be.skills
kind: impl-be
title: Claude Code skills and hooks
parent: vision
lifecycle: active
version: 2
created: 2026-12-05
updated: 2026-12-05
summary: "The /brain-* slash commands and Claude Code hooks shipped in brain/setup/claude. They are thin prompts over the CLI, so they are versioned together with it rather than per skill."
on_fire: "Source of truth: brain/setup/claude/commands/*.md and brain/setup/protocol.md. install copies commands to .claude/commands (Claude), converts them to Agent Skills SKILL.md (name, description, metadata.neurolane-version) in .agents/skills, .gemini/skills or .github/skills, and writes protocol.md between neurolane:begin/end markers in CLAUDE.md/AGENTS.md/GEMINI.md. Only Claude gets hooks; other agents run ignite and gate themselves."
receptors:
  terms: [skill, skills, slash command, brain-map, brain-change, hooks]
  symbols: []
  paths: ["brain/setup/**", "brain/git-hooks/**", CLAUDE.md]
facets: []
refs: []
tags: []
changelog: ["2026-12-05 v2: skills ship to every agent platform"]
---

## Digest



## Body


