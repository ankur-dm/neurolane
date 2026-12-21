---
id: impl-be.review
kind: impl-be
title: Review a change
parent: impl-be.cli
lifecycle: provisional
lane: claude-project-thread-jt7197
version: 9
created: 2026-12-21
updated: 2026-12-21
summary: "One call to review a diff: changed definitions with callers, calls whose arguments no longer fit the signature they call or that call a removed function, facts the change touches, owners and rules. Built after a real-world benchmark where every agent missed a caller left passing old arguments."
on_fire: "brain/engine/review.mjs: resolveBase, changedFiles (code files plus others it can't read), scanText old vs new per file, findCalls reads files once, checkCalls resolves names conservatively and calls skip(reason) for the rest, misfit compares arguments. Output: STARTUP PATH (startupChange), breaks, CALLS NOT CHECKED, CHANGED BUT NOT READ, facts likely broken vs to confirm. Never all-clear while something is unchecked. Pattern-level; sees signatures and names, not behaviour."
facts:
  - "a removed function counts as a break only when nothing in the repo still defines that name, it isn't a builtin, and it wasn't turned into an attribute @review#v3.96574c7e"
  - "a call is judged only when resolution is sure (same file, an import tied to the defining file, self/this, a known class, a module alias, a Go receiver type); any other is listed as not checked with the reason @checkCalls#v3.502e9fb4"
receptors:
  terms: [review, regression, diff, callers, signature, arguments, breaks]
  symbols: [review, checkCalls, misfit, signatureAt, callArgs]
  paths: [brain/engine/review.mjs, scripts/bench/review-accuracy.mjs]
facets: []
refs: []
tags: []
changelog:
  - "2026-12-21 v2: added a fact"
  - "2026-12-21 v3: added a fact"
  - "2026-12-21 v4: audit fixes: unchecked calls and unread files are listed"
  - "2026-12-21 v5: removed a fact"
  - "2026-12-21 v6: added a fact"
  - "2026-12-21 v7: facts re-checked against the code"
  - "2026-12-21 v8: accuracy script"
  - "2026-12-21 v9: facts re-checked against the code"
---

## Digest



## Body


