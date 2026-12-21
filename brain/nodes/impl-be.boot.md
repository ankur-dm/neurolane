---
id: impl-be.boot
kind: impl-be
title: How the system starts
parent: impl-be.cli
lifecycle: active
version: 3
created: 2026-12-21
updated: 2026-12-21
summary: "Maps how the system boots: entry points, modules loaded and definitions called at start, env vars and settings it needs, compose services. review ranks breaks, new required env vars and startup config changes on that path first, since they stop a clean start."
on_fire: "brain/engine/boot.mjs: entryPoints (Dockerfile CMD, Procfile, package.json scripts/main/bin, git grep for __main__, main(), app objects, listen/run), service entries vs hand-run scripts, loadModule follows Python/JS imports and their top-level code, resolve() by same file, import, package or a unique name, envReads regexes + settingsEnv (BaseSettings). Read fresh each call, regex-level; misses framework magic and DI containers."
facts:
  - "a required env var is one read with no default (os.environ[...], process.env.X with no ?? or ||, System.getenv, a settings field with no default or None) @envReads#v2.ba2cec46"
  - "JS/TS top-level code is only lines at the top indent: indented lines sit in callbacks that run per request, not at start @bootMap#v2.2553ffe0"
receptors:
  terms: [boot, startup, start up, entry point, env var, environment, dockerfile, compose, infra]
  symbols: [bootMap, formatBoot, envReads, settingsEnv]
  paths: [brain/engine/boot.mjs]
facets: []
refs: []
tags: []
changelog: ["2026-12-21 v2: added a fact", "2026-12-21 v3: added a fact"]
---

## Digest



## Body


