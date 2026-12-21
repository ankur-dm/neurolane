---
id: impl-be.ask
kind: impl-be
title: "Ask: one-call answers from notes and code"
parent: vision
lifecycle: active
version: 22
created: 2026-12-20
updated: 2026-12-21
summary: "One call per question: ask ranks neuron sentences, receptors and a code index of every symbol together and answers with exact file:line, the owning neuron, the sentences that answer, rules and links. Facts anchored to code get flagged when that code changes."
on_fire: "brain/engine/codeindex.mjs scans code and config files (regex definitions per language, bracket-balanced ranges, comment above, calls, comment-free body hash, parameters per function; config keys only) into brain/.index/code.json, rescanning by size+mtime, cache format = scanner source hash; prompt hook builds a cold index in the background (index command). ask.mjs: terms.json postings, BM25 over sentences and symbols, notes pick code lines, intent from first words, low confidence when owner, notes and margin disagree. fact stamps @name, @Class.method, @file, @file:name; a changed anchor is stale only when factTouch finds the change touches the fact's tokens (old body from stampedBody via git history), else drift. Regex, not a parser."
facts:
  - "a where-question puts code lines first; a note with no matching code yields to one that has some @ask#v2.feef32f5"
  - "under half the question's words covered means the answer says low confidence @ask#v2.feef32f5"
  - "the cache rescans a file only when its size or mtime changed @loadCodeIndex#v2.b6e12f54"
  - "a stamp from an older hash version (no v2. prefix) reads as unverified, never as changed, until fact --refresh @anchorState#v2.c91d903d"
  - "body hashes keep string contents and drop comments and whitespace, so a changed rate in quotes is a change and a re-wrapped call is not @codeOnly#v2.53bab6e5"
  - "a brace-language definition ends where its braces balance (braces inside the parameter list don't count), an arrow body at its closing semicolon, a Kotlin or Scala expression body (fun f() = x) where its expression ends, Python at the next line back at its indent @braceEnd#v2.2427b492"
  - "a changed anchor is stale only when the change touches the fact: a strong token (number, quoted value, code name) left the code or sits in changed lines, or two words and a third of the fact's words do; otherwise drift @factTouch#v2.ba31d8c6"
receptors:
  terms:
    - ask command
    - code index
    - symbol index
    - fact
    - facts
    - anchor
    - anchored
    - stale fact
    - "file:line"
    - one call
  symbols:
    - ask
    - formatAnswer
    - askIntent
    - loadCodeIndex
    - scanText
    - staleFacts
    - stampFact
    - codeHits
    - factNudge
    - factCmd
  paths: [brain/engine/ask.mjs, brain/engine/codeindex.mjs]
facets: []
refs: []
tags: []
changelog:
  - "2026-12-20 v2: added a fact"
  - "2026-12-20 v3: added a fact"
  - "2026-12-20 v4: added a fact"
  - "2026-12-20 v5: added a fact"
  - "2026-12-20 v6: facts re-checked against the code"
  - "2026-12-20 v7: narrower terms: generic question words fired it on every ask"
  - "2026-12-20 v8: removed a fact"
  - "2026-12-20 v9: added a fact"
  - "2026-12-20 v10: facts re-checked against the code"
  - "2026-12-20 v11: DheeMoney trial fixes"
  - "2026-12-20 v12: facts re-checked against the code"
  - "2026-12-20 v13: added a fact"
  - "2026-12-20 v14: added a fact"
  - "2026-12-20 v15: facts re-checked against the code"
  - "2026-12-20 v16: facts re-checked against the code"
  - "2026-12-20 v17: facts re-checked against the code"
  - 2026-12-20 promoted from lane claude-project-thread-y23b4w
  - "2026-12-21 v18: stale facts judged by whether the change touches what they say"
  - "2026-12-21 v19: removed a fact"
  - "2026-12-21 v20: added a fact"
  - "2026-12-21 v21: added a fact"
  - "2026-12-21 v22: facts re-checked against the code"
---

## Digest



## Body


