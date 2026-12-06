---
id: impl-infra.release
kind: impl-infra
title: Versioning and release pipeline
parent: vision
lifecycle: provisional
lane: claude-project-thread-75qvhn
version: 2
created: 2026-12-05
updated: 2026-12-05
summary: Repo-wide semver for the CLI and skills, a Keep a Changelog CHANGELOG, and a tag-driven GitHub Actions release that tests, packages and publishes versioned archives users install and pin.
on_fire: "Version lives in package.json and brain/engine/version.mjs; scripts/release/bump.mjs changes both and rolls CHANGELOG Unreleased into a dated section. Pushing tag vX.Y.Z runs .github/workflows/release.yml: tests, check tag==version, scripts/release/build.mjs makes neurolane-vX.Y.Z.tar.gz/.zip + SHA256SUMS, then a GitHub Release with the changelog section. Archives exclude user data (nodes, lanes, schema, synapses)."
receptors:
  terms: [release, version, versioning, semver, changelog, tag, upgrade, pipeline]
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
changelog: ["2026-12-05 v2: add RELEASING.md"]
---

## Digest



## Body


