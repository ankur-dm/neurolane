---
id: facet.boot
kind: facet
title: "Boot sequence: how the system starts"
parent: vision
lifecycle: active
version: 10
created: 2026-12-21
updated: 2026-12-24
summary: "How this system starts: the launchers (Dockerfile, Makefile, scripts, compose, CI, manifests), the entry code they run, the definitions and modules on the way up, the env it needs and the services it waits for. Read before changing startup code or config."
on_fire: "Starts at brain/neurolane.mjs. launched by package.json:7 bin neurolane: node brain/neurolane.mjs. 21 modules load at start. no required env found. 1 file(s) hold commands not followed (scripts/bench/scenarios.example.json). Changes on this path can stop the service starting: review lists them under STARTUP PATH."
facts: ["startup runs main (from brain/neurolane.mjs (module code)) @main#v3.1afcc221"]
receptors:
  terms:
    - boot
    - startup
    - start up
    - server start
    - entry point
    - entrypoint
    - does not start
    - won't start
    - crash on start
    - env var
    - environment variable
    - dockerfile
    - makefile
    - deploy
  symbols: []
  paths: [brain/neurolane.mjs, package.json]
facets: []
refs: []
tags: []
changelog:
  - "2026-12-21 v2: boot sequence refreshed"
  - "2026-12-21 v3: boot sequence refreshed"
  - "2026-12-21 v4: boot sequence refreshed"
  - "2026-12-21 v5: boot sequence refreshed"
  - "2026-12-21 v6: facts re-checked against the code"
  - "2026-12-21 v7: boot sequence refreshed"
  - "2026-12-21 v8: facts re-checked against the code"
  - "2026-12-21 v9: facts re-checked against the code"
  - "2026-12-24 v10: facts re-checked against the code"
boot_signature: 40757ed667ad
---

## Digest

Starts at brain/neurolane.mjs. launched by package.json:7 bin neurolane: node brain/neurolane.mjs. 21 modules load at start. no required env found. 1 file(s) hold commands not followed (scripts/bench/scenarios.example.json). Changes on this path can stop the service starting: review lists them under STARTUP PATH.

## Boot map

```
boot: 2 entry point(s), 389 definition(s) on the startup chain, 5 env var(s), 0 service(s)

ENTRY
  brain/neurolane.mjs:1  started by package.json bin neurolane: node brain/neurolane.mjs
  package.json:7  bin neurolane: node brain/neurolane.mjs

LAUNCHERS READ: ci 2, npm 1 (1 start command(s), 1 followed all the way to code)

ALSO RUN REPO CODE, under names that don't say they start it (check whether one does)
  .github/workflows/release.yml:51 steps: node brain/neurolane.mjs check  -> brain/neurolane.mjs
  .github/workflows/release.yml:65 Build archives (fails unless the changelog has this version): node scripts/release/build.mjs --tag "$TAG  -> scripts/release/build.mjs
  .github/workflows/test.yml:19 steps: node brain/neurolane.mjs check  -> brain/neurolane.mjs
  .github/workflows/test.yml:28 Build the release archives (checks versions and changelog): npm run build  -> scripts/release/build.mjs
  package.json:12 bench: node scripts/bench/bench.mjs  -> scripts/bench/bench.mjs
  package.json:14 build: node scripts/release/build.mjs  -> scripts/release/build.mjs
  package.json:16 view: node brain/neurolane.mjs view  -> brain/neurolane.mjs

HOLD COMMANDS THIS COULD NOT FOLLOW (open them)
  scripts/bench/scenarios.example.json:25 "npm test --silent"

This map covers what the repo shows. A start set outside it (cloud console, a deploy repo, a manual step) is unknown: record it with `boot add "<command or file>" --why "..."`.

MODULES LOADED AT START (21): brain/neurolane.mjs, brain/engine/store.mjs, brain/engine/yaml.mjs, brain/engine/graph.mjs, brain/engine/ignite.mjs, brain/engine/ecosystem.mjs, brain/engine/links.mjs, brain/engine/codeindex.mjs, brain/engine/layout.mjs, brain/engine/ask.mjs, ...

STARTUP CHAIN (depth, definition, called from)
  1 brain/neurolane.mjs:465 main  <- brain/neurolane.mjs (module code)
  2 brain/neurolane.mjs:170 parseArgs  <- main
  2 brain/engine/store.mjs:85 Brain  <- main
  2 brain/engine/store.mjs:12 findBrain  <- main
  2 brain/engine/peers.mjs:48 publishLane  <- main
  2 brain/engine/hooks.mjs:44 setAgent  <- main
  2 brain/engine/hooks.mjs:283 onSession  <- main
  2 brain/engine/hooks.mjs:341 onPreSearch  <- main
  2 brain/engine/hooks.mjs:389 onSubagent  <- main
  2 brain/engine/hooks.mjs:159 onPrompt  <- main
  2 brain/engine/hooks.mjs:425 onPreEdit  <- main
  2 brain/engine/hooks.mjs:437 onPostEdit  <- main
  2 brain/engine/hooks.mjs:489 onPostBash  <- main
  2 brain/engine/hooks.mjs:546 onStop  <- main
  2 brain/engine/store.mjs:235 UserError  <- main
  2 brain/neurolane.mjs:187 init  <- main
  2 brain/engine/install.mjs:110 install  <- main
  2 brain/engine/install.mjs:57 parseTargets  <- main
  2 brain/engine/install.mjs:154 doctor  <- main
  2 brain/engine/hooks.mjs:404 gate  <- main
  ... 369 more (--limit N)

ENV READ ON THE WAY (required: the start fails without it; no default: read bare, empty when missing)
  NEUROLANE_BRAIN no default  at brain/engine/store.mjs:13
  NEUROLANE_BRANCH  at brain/engine/store.mjs:230
  NEUROLANE_GATE  at brain/engine/hooks.mjs:430
  NEUROLANE_ECO_DIR  at brain/neurolane.mjs:341
  NEUROLANE_REGISTRY  at brain/engine/registry.mjs:33
```

## Body

Generated by `neurolane boot --write` from the repo's launchers and code. Ways it starts that the repo can't show live in brain/boot.yaml (`boot add`). The map, on_fire and facts are rewritten on refresh; edit the summary freely.
