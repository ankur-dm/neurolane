---
id: impl-be.boot
kind: impl-be
title: How the system starts
parent: impl-be.cli
lifecycle: active
version: 7
created: 2026-12-21
updated: 2026-12-21
summary: "Maps how the system boots: entry points, modules loaded and definitions called at start, env vars and settings it needs, compose services. review ranks breaks, new required env vars and startup config changes on that path first, since they stop a clean start."
on_fire: "brain/engine/launch.mjs discovers starts: launcherKind finds launchers (Makefile, justfile, scripts, npm, compose, CI, k8s, systemd, platform files, pyproject, Gradle/Maven, Dockerfile, Procfile, brain/boot.yaml), commandsOf reads their commands, resolveOne maps a command to code or to the next launcher, discoverLaunch follows chains and lists NOT TRACED starts. boot.mjs adds code mains, follows imports and calls, envReads/settingsEnv, compose; writeBoot keeps facet.boot, check compares bootSignature. Regex-level; misses framework magic, DI and starts outside the repo."
facts:
  - "a required env var is one read with no default (os.environ[...], process.env.X with no ?? or ||, System.getenv, a settings field with no default or None) @envReads#v2.9e85c8b9"
  - "JS/TS top-level code is only lines at the top indent: indented lines sit in callbacks that run per request, not at start @bootMap#v2.a311d630"
  - "start commands that reach no code are reported as untraced, never dropped @discoverLaunch#v2.e7ef7b72"
  - "check warns when the boot map no longer matches facet.boot's signature @bootSignature#v2.1c830aeb"
receptors:
  terms: [boot, startup, start up, entry point, env var, environment, dockerfile, compose, infra]
  symbols: [bootMap, formatBoot, envReads, settingsEnv]
  paths: [brain/engine/boot.mjs, brain/engine/launch.mjs]
facets: []
refs: []
tags: []
changelog:
  - "2026-12-21 v2: added a fact"
  - "2026-12-21 v3: added a fact"
  - "2026-12-21 v4: boot discovers launchers and lives in the brain as facet.boot"
  - "2026-12-21 v5: added a fact"
  - "2026-12-21 v6: added a fact"
  - "2026-12-21 v7: facts re-checked against the code"
---

## Digest



## Body


