---
id: impl-be.ecosystem
kind: impl-be
title: "Ecosystem: plugs and sockets"
parent: vision
lifecycle: active
version: 4
created: 2026-12-06
updated: 2026-12-06
summary: "A service's edges kept apart from the neurons in brain/ecosystem/ (open neurolane-eco/v1 format): sockets inbound, plugs outbound, ops for devops, config, security, limits. Signature matching joins several services' maps so agents see one system."
on_fire: "Engines: brain/engine/ecosystem.mjs (cards, join, judge, interdeps, peers), registry.mjs (registry of links: publish, signature index, in-flight, notices, neighbourhood, cascade with decay/diamonds/SCC cycles, observed, dependents) and links.mjs (peers as git links pinned to a commit, sparse fetch of brain/ecosystem into a cache keyed by commit, inferred maps for unmapped repos). CLI verb eco. One owner per fact: no contract copies."
receptors:
  terms:
    - ecosystem
    - socket
    - sockets
    - plug
    - plugs
    - integration
    - integrations
    - client
    - clients
    - rate limit
    - eco
    - registry
    - cascade
    - duplication
    - publish
  symbols:
    - normSig
    - join
    - judge
    - interdeps
    - reach
    - reviewNeeded
    - edgeLine
    - discoverLocal
    - exportCard
    - loadCard
    - publish
    - cascade
    - neighbourhood
    - observed
    - redundantCopies
    - contractFor
    - resolveLink
    - fetchEco
    - resolvePeers
    - dependents
  paths:
    - brain/engine/ecosystem.mjs
    - brain/engine/registry.mjs
    - brain/engine/links.mjs
    - "brain/setup/ecosystem/**"
    - brain/setup/claude/commands/brain-eco.md
    - "brain/test/fixtures/ecosystem/**"
facets: []
refs: []
tags: []
changelog:
  - "2026-12-06 v2: trial fixes"
  - "2026-12-06 v3: registry for many services; one owner per fact"
  - "2026-12-06 v4: peers and registry as links; dependents"
  - 2026-12-06 promoted from lane claude-project-thread-fp4ed8
---

## Digest



## Body


