---
id: impl-be.ask
kind: impl-be
title: "Ask: one-call answers from notes and code"
parent: vision
lifecycle: provisional
lane: claude-project-thread-y23b4w
version: 7
created: 2026-12-20
updated: 2026-12-20
summary: "One call per question: ask ranks neuron sentences, receptors and a code index of every symbol together and answers with exact file:line, the owning neuron, the sentences that answer, rules and links. Facts anchored to code get flagged when that code changes."
on_fire: "brain/engine/codeindex.mjs scans code files (regex definitions per language, line range, comment above, calls, body hash) into brain/.index/code.json, rescanning by size+mtime; ask.mjs builds terms.json postings, BM25 over sentences and symbols, intent from the question's first words, low confidence under 50% word coverage. fact command stamps @anchors; staleFacts feeds ask, check, post-edit/post-bash factNudge. ignite adds at: lines via codeHits; pre-search names definitions. Regex, not a parser: missed symbols fall back to files."
facts:
  - "a where-question puts code lines first; a note with no matching code yields to one that has some @ask#7381e2e5"
  - "under half the question's words covered means the answer says low confidence @ask#7381e2e5"
  - "a definition ends at a closing brace at its own indent, or the next line back at its indent in Python @scanText#67f70864"
  - "the cache rescans a file only when its size or mtime changed @loadCodeIndex#6842006a"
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
---

## Digest



## Body


