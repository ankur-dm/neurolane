---
id: impl-infra.release
kind: impl-infra
title: Versioning and release pipeline
parent: vision
lifecycle: active
version: 5
created: 2026-12-05
updated: 2026-12-07
summary: Repo-wide semver for the CLI and skills, a Keep a Changelog CHANGELOG, and a tag-driven GitHub Actions release that tests, packages and publishes versioned archives users install and pin.
on_fire: "Version lives in package.json and brain/engine/version.mjs; scripts/release/bump.mjs changes both and rolls CHANGELOG Unreleased into a dated section. .github/workflows/release.yml runs on every push to main (and vX.Y.Z tags): if tag v<version> is missing it tests (brain/test and scripts/bench), builds archives + SHA256SUMS, smoke-tests and publishes. README.md is the plain-English guide with Mermaid diagrams, one section per release. Before a release, scripts/bench compares it with earlier tags."
receptors:
  terms:
    - release
    - version
    - versioning
    - semver
    - changelog
    - tag
    - upgrade
    - pipeline
    - readme
    - "docs:0.7"
    - "documentation:0.7"
  symbols: [VERSION]
  paths:
    - "scripts/release/**"
    - ".github/workflows/**"
    - CHANGELOG.md
    - RELEASING.md
    - package.json
    - brain/engine/version.mjs
    - README.md
    - .gitignore
    - .editorconfig
    - LICENSE
facets: []
refs: []
tags: []
changelog:
  - "2026-12-05 v2: add RELEASING.md"
  - 2026-12-06 promoted from lane claude-project-thread-75qvhn
  - "2026-12-06 v3: release on merge to main, no manual tag"
  - "2026-12-06 v4: README rewritten in simple English with diagrams; owns readme/docs terms"
  - "2026-12-07 v5: npm test also runs the bench tests; bench before releases"
---

## Digest



## Body


