---
id: concept.any-agent
kind: concept
title: Works with any AI agent platform
parent: vision
lifecycle: active
version: 2
created: 2026-12-05
updated: 2026-12-19
summary: "neurolane must install and run with any AI coding agent and model: Claude, OpenAI Codex, Gemini, Copilot, Cursor and open-source agents. The CLI is the portable core; per-platform adapters only place the protocol, skills and hooks."
on_fire: "Adapters are the TARGETS table in brain/engine/install.mjs; hook configs come from its HOOKS table per dialect (claude, codex, gemini). Claude Code, Codex (.codex/hooks.json) and Gemini CLI (.gemini/settings.json) get the full hook set; Copilot CLI reads the Claude hooks; other AGENTS.md agents follow the protocol by hand. hook --agent maps dialects in hooks.mjs (AGENTS). doctor checks wiring and heartbeats. A new platform: TARGETS + HOOKS entry, a test, a README row, a minor bump."
receptors:
  terms:
    - openai
    - codex
    - gemini
    - copilot
    - cursor
    - agents.md
    - skill.md
    - platform
    - open source
    - any agent
    - model
  symbols: []
  paths: []
facets: []
refs: []
tags: []
changelog:
  - 2026-12-06 promoted from lane claude-project-thread-75qvhn
  - "2026-12-19 v2: hooks for every agent that has them"
---

## Digest



## Body


