---
id: impl-be.boot
kind: impl-be
title: How the system starts
parent: impl-be.cli
lifecycle: active
version: 13
created: 2026-12-21
updated: 2026-12-21
summary: "Maps how the system boots: entry points, modules loaded and definitions called at start, env vars and settings it needs, compose services. review ranks breaks, new required env vars and startup config changes on that path first, since they stop a clean start."
on_fire: "launch.mjs finds starts in two passes: known launcher formats (launcherKind, commandsOf), then any file holding a command that starts repo code (mayHoldCommands, anyCommands). discoverLaunch follows chains to the end and returns what it could not work out (untraced, others, unread, limits); the brain's builder resolves those with boot add. startupChange compares start commands for review. boot.mjs adds code mains, imports and calls, envReads, compose, bootGaps. Pattern-level; misses framework magic and starts outside the repo."
facts:
  - "a required env var is one read with no default (os.environ[...], process.env.X with no ?? or ||, System.getenv, a settings field with no default or None) @envReads#v3.e73031f7"
  - "JS/TS top-level code is only lines at the top indent: indented lines sit in callbacks that run per request, not at start @bootMap#v3.9ae6e354"
  - "check warns when the boot map no longer matches facet.boot's signature @bootSignature#v3.2e17c439"
  - "commands it can't trace, files holding commands in an unknown format and unread files are returned as gaps, never dropped @discoverLaunch#v3.c738f5ed"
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
  - "2026-12-21 v8: audit fixes: content-based discovery, gaps listed"
  - "2026-12-21 v9: removed a fact"
  - "2026-12-21 v10: added a fact"
  - "2026-12-21 v11: facts re-checked against the code"
  - "2026-12-21 v12: facts re-checked against the code"
  - "2026-12-21 v13: facts re-checked against the code"
---

## Digest



## Body


