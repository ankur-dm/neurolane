---
id: impl-be.learn
kind: impl-be
title: "Learn and build: the brain worked out from the project"
parent: vision
lifecycle: active
version: 3
created: 2026-12-25
updated: 2026-12-25
summary: "Agents work out unwritten team rules from code, tests, history, docs and handed-over material; neurolane gathers the evidence, checks what each rule names, keeps it as assumed until a person confirms, and shows it along the links between functions."
on_fire: "build.mjs: build --all prints one step at a time, links neurons from calls (at most 3 depends_on each; unlink records no_link). learn.mjs: worksheet, addRules (brain/rules.jsonl), reach and rulesFor (two link steps), placeName/findCode round trip. redact.mjs hides secrets by name or look in all project text. trail.mjs: places sent, edits after an answer. links.mjs fetchRepo: ask --repo. ruleNotes: three per edit. Effect on agents not measured."
receptors:
  terms:
    - learned rules
    - assumed rule
    - learn command
    - worksheet
    - unwritten rules
    - build the brain
    - build --all
  symbols: [rulesFor, addRules, worksheet, ruleNotes, followEdit, fetchRepo]
  paths:
    - brain/engine/learn.mjs
    - brain/engine/trail.mjs
    - brain/engine/build.mjs
    - brain/engine/redact.mjs
facets: []
refs: []
tags: []
changelog:
  - "2026-12-25 v2: build --all"
  - 2026-12-25 promoted from lane claude-project-thread-q60j7h
  - "2026-12-25 v3: secrets hidden, links capped, names accepted"
---

## Digest



## Body


