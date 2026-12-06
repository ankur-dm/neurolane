---
id: concept.parallel-lanes
kind: concept
title: Parallel sessions see each other's lanes
parent: vision
lifecycle: active
version: 1
created: 2026-12-06
updated: 2026-12-06
summary: Agents in parallel sessions must see other sessions' open change lanes that relate to their change, and fit their work to them (build on, not contradict). Unrelated lanes stay silent so context stays small.
on_fire: "brain/engine/peers.mjs gathers open lanes from other branches (git refs, cached by sha) and a registry in the git common dir (other worktrees, uncommitted). relate() scores each against this lane/ask: conflicts, overlaps, builds-on; below relevance it's dropped. Shown on lane open, lane peers, prompt hook (only when new), and post-edit for shared files. Advisory only."
receptors:
  terms: [parallel, peer lane, other session, in-flight, concurrent, coordinate]
  symbols: [collectPeers, relatePeers]
  paths: [brain/engine/peers.mjs]
facets: []
refs: []
tags: []
changelog: [2026-12-06 promoted from lane claude-project-thread-3wyw0a]
---

## Digest



## Body


