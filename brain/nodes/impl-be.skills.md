---
id: impl-be.skills
kind: impl-be
title: Claude Code skills and hooks
parent: vision
lifecycle: active
version: 7
created: 2026-12-05
updated: 2026-12-22
summary: "The /brain-* slash commands and Claude Code hooks shipped in brain/setup/claude. They are thin prompts over the CLI, so they are versioned together with it rather than per skill."
on_fire: "Source of truth: brain/setup/claude/commands/*.md (descriptions say when to use each, brain-ask answers from the brain first; brain-foresee has the strongest model list a change's hidden effects once, for a cheaper builder) and brain/setup/protocol.md (mirrored in this repo's CLAUDE.md; opens with use-on-every-task). install converts commands to SKILL.md for .agents/.gemini/.github, writes the protocol into CLAUDE.md/AGENTS.md/GEMINI.md and generates each agent's hook config from HOOKS in install.mjs (no settings.json template)."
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
  - "2026-12-06 v5: protocol section 5 and brain-eco skill"
  - "2026-12-19 v6: skill triggers, brain-ask, generated hooks"
  - "2026-12-22 v7: brain-foresee skill"
---

## Digest



## Body


