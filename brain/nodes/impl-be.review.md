---
id: impl-be.review
kind: impl-be
title: Review a change
parent: impl-be.cli
lifecycle: provisional
lane: claude-project-thread-jt7197
version: 3
created: 2026-12-21
updated: 2026-12-21
summary: "One call to review a diff: changed definitions with callers, calls whose arguments no longer fit the signature they call or that call a removed function, facts the change touches, owners and rules. Built after a real-world benchmark where every agent missed a caller left passing old arguments."
on_fire: "brain/engine/review.mjs: resolveBase (merge-base with origin/main or main, else HEAD), changedFiles (git diff + untracked), scanText old vs new per file, checkCalls resolves names conservatively (same file, imports tied to the defining file, self/this, known class, module alias, Go receiver type; skips plain JS, unknown receivers, Java/Kotlin constructors, unseen overloads via defLikeLines) and misfit from codeindex signatures. Regex-level; precision over recall."
facts:
  - "a call is judged only when resolution is sure (same file, an import tied to the defining file, self/this, a known class, a module alias, a Go receiver type); anything else is skipped, never guessed @checkCalls#v2.2bb17e3f"
  - "a removed function counts as a break only when nothing in the repo still defines that name, it isn't a builtin, and it wasn't turned into an attribute @review#v2.35acdbfb"
receptors:
  terms: [review, regression, diff, callers, signature, arguments, breaks]
  symbols: [review, checkCalls, misfit, signatureAt, callArgs]
  paths: [brain/engine/review.mjs]
facets: []
refs: []
tags: []
changelog: ["2026-12-21 v2: added a fact", "2026-12-21 v3: added a fact"]
---

## Digest



## Body


