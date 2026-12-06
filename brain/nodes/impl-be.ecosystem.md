---
id: impl-be.ecosystem
kind: impl-be
title: "Ecosystem: plugs and sockets"
parent: vision
lifecycle: provisional
lane: claude-project-thread-fp4ed8
version: 3
created: 2026-12-06
updated: 2026-12-06
summary: "A service's edges kept apart from the neurons in brain/ecosystem/ (open neurolane-eco/v1 format): sockets inbound, plugs outbound, ops for devops, config, security, limits. Signature matching joins several services' maps so agents see one system."
on_fire: "Engine brain/engine/ecosystem.mjs (cards, join, judge, interdeps) and brain/engine/registry.mjs (shared registry: publish, index by signature, in-flight lane cards, notices, neighbourhood, cascade with decay/diamonds/SCC cycles, observed vs declared). CLI verb eco, spec brain/setup/ecosystem/. One owner per fact: plugs keep only used fields or inherit (eco contract). Alpha: registry and peers are local folders, no code scanning."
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
  paths:
    - brain/engine/ecosystem.mjs
    - brain/engine/registry.mjs
    - "brain/setup/ecosystem/**"
    - brain/setup/claude/commands/brain-eco.md
    - "brain/test/fixtures/ecosystem/**"
facets: []
refs: []
tags: []
changelog: ["2026-12-06 v2: trial fixes", "2026-12-06 v3: registry for many services; one owner per fact"]
---

## Digest



## Body


