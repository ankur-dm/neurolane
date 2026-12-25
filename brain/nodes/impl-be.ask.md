---
id: impl-be.ask
kind: impl-be
title: "Ask: one-call answers from notes and code"
parent: vision
lifecycle: active
version: 28
created: 2026-12-20
updated: 2026-12-25
summary: "One call per question: ask ranks neuron sentences, receptors and a code index of every symbol together and answers with exact file:line, the owning neuron, the sentences that answer, rules and links. Facts anchored to code get flagged when that code changes."
on_fire: "codeindex.mjs scans code and config into brain/.index/code.json (regex definitions, bracket ranges, comment-free hashes; rescans by size+mtime); C/C++ by braces and headers (cDefs), callbacks and lambdas named by their holder or call (unnamedFunctions). calls.mjs resolves each call through imports, self, parents and stated types: exact, or a guess marked ?. ask.mjs ranks sentences and symbols (BM25), widen follows links, formatAnswer lists 40 places. Text patterns, not a parser: run-time dispatch is missed."
facts:
  - "a where-question puts code lines first; a note with no matching code yields to one that has some @ask#v2.f7171317"
  - "under half the question's words covered means the answer says low confidence @ask#v2.f7171317"
  - "the cache rescans a file only when its size or mtime changed @loadCodeIndex#v2.b6e12f54"
  - "a stamp from an older hash version (no v2. prefix) reads as unverified, never as changed, until fact --refresh @anchorState#v2.ef497efc"
  - "body hashes keep string contents and drop comments and whitespace, so a changed rate in quotes is a change and a re-wrapped call is not @codeOnly#v2.e7dc4c06"
  - "a call links to a definition only when an import, self, a parent or a stated type leads there, or one specific name fits; otherwise it is left out @resolver#v2.ba1f98b3"
  - "the prompt and search hooks never load the links: only formatAnswer, answerJson and the index command do @loadCalls#v2.2e996731"
  - "a brace-language definition ends where its braces balance (strings, JS regexes and the parameter list don't count), an arrow body at its semicolon or, in JS without one, where the next line starts something new, Python at the next line after its signature that is back at its indent @braceEnd#v2.8a69d75a"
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
  paths: [brain/engine/ask.mjs, brain/engine/codeindex.mjs, brain/engine/calls.mjs]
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
  - "2026-12-25 v18: 40 places and real links in ask"
  - "2026-12-25 v19: added a fact"
  - "2026-12-25 v20: added a fact"
  - "2026-12-25 v21: removed a fact"
  - "2026-12-25 v22: added a fact"
  - "2026-12-25 v23: facts re-checked against the code"
  - "2026-12-25 v24: facts re-checked against the code"
  - "2026-12-25 v25: C/C++ scanner and unnamed functions"
  - "2026-12-25 v26: facts re-checked against the code"
  - "2026-12-25 v27: merged the learned-rules change, facts re-checked"
  - "2026-12-25 v28: facts re-checked against the code"
---

## Digest



## Body


