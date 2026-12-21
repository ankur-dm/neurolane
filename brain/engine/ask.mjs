// One call for a question: which neuron owns the answer, the code lines that implement it, the
// one or two sentences of the notes that say how, the rules that apply and what depends on it.
// Built for agents: short labelled lines, exact file:line, and an honest "not sure" instead of a
// confident wrong answer. Neurons stay the source; the code index adds where things are and
// whether the code moved on since a note about it was written.
import fs from 'node:fs';
import path from 'node:path';
import { isLive, section, hash, globMatch } from './store.mjs';
import { loadIndex, tokens, lightStem, pathTo } from './graph.mjs';
import { matchSeeds, contentScores } from './ignite.mjs';
import { loadCodeIndex, allSymbols, symbolsNamed, ownersOf, filesOwnedBy, symbolParts, splitWords, indexDir, HASH_V, scanText, skippedText } from './codeindex.mjs';

// Words that say what kind of question it is, not what it is about.
const STOP = new Set(('a an and any are as at be by can could do does did for from get has have how i if in into is it its me my of on or our should so that the their them then there these this those to us was we were what when where which who why will with would you your '
  + 'implement implemented implementation defined define handle handled handles happen happens work works working logic code file files function method live lives located find show tell explain please exactly '
  // Filler that matches everywhere and says nothing about the code (plain English, any project).
  + 'may might same not out many much between someone something anyone anything again also other others more some such very just ever still really '
  + 'no up go he she they ok vs am be been being um').split(' ').map(lightStem));

// Two-letter words count (AI, UI, PR) unless they are filler; "80C" stays one word (see splitWords).
const words = (s) => tokens(splitWords(String(s))).map(lightStem).filter((w) => w.length > 1 && !STOP.has(w) && !/^\d+$/.test(w));

// What shape of answer the question wants.
export function askIntent(q) {
  const s = q.toLowerCase();
  // The question word leads; topic words ("the password rule") only decide when it doesn't.
  if (/^\s*(where|which (file|module|class|function|folder|method))\b/.test(s)) return 'where';
  if (/^\s*why\b/.test(s)) return 'rule';
  if (/^\s*how\b/.test(s) && !/\b(depend|depends|impact|break|breaks|affect|affects)\b/.test(s)) return 'how';
  if (/\b(depend|depends|dependent|impact|break|breaks|affect|affects|affected|blast|downstream|upstream|who (calls|uses)|what uses|callers?|consumers?|ripple)\b|\bwhat else\b|\b(touched|changes) if\b|\bwhat happens to\b/.test(s)) return 'impact';
  if (/^\s*(may|can|could|must|should|is it (ok|okay|allowed|fine)|are we allowed|am i allowed)\b/.test(s)) return 'rule';
  if (/\b(why|rule|rules|must|allowed|policy|decision|decided|constraint|convention|should we|may i|can i|forbidden|never|always)\b/.test(s)) return 'rule';
  if (/^\s*(where|which (file|module|class|function|folder))\b|\bwhere (is|are|do|does|did)\b|\blocat/.test(s)) return 'where';
  return 'how';
}

const TESTY = (f) => /(^|\/)(test|tests|spec|__tests__|integration_test)\/|[._-](test|spec)\.\w+$|Tests?\.\w+$/.test(f);

// ---------- facts: the notes cut into sentences, each findable on its own ----------
// An anchor: @name (a function, class, constant or config key), @Class.method, @path/File.ext,
// @path/File.ext:name, @Class#method (Javadoc style, same as @Class.method), each with an
// optional stamp: #v2.1a2b3c4d (hash version 2), or a bare #1a2b3c (version 1, before 0.7.0).
// "()" after the name is allowed and dropped.
const ANCHOR = /(^|[\s([])@([A-Za-z_$][\w$]*(?:[./:-][\w$]+)*)(#(?!(?:v\d+\.)?[0-9a-f]{6,12}(?![\w$]))[A-Za-z_$][\w$]*)?(?:\(\))?(?:#(?:v(\d+)\.)?([0-9a-f]{6,12})(?![\w$]))?/g;
export function parseFact(raw) {
  const anchors = [];
  const text = String(raw).replace(ANCHOR, (m, pre, name, member, v, h) => {
    anchors.push({ name: member ? `${name}.${member.slice(1)}` : name, written: name + (member || ''), hash: h || null, v: h ? Number(v || 1) : null });
    return `${pre}@${name}${member || ''}`;
  }).trim();
  return { text, anchors };
}
const sentences = (s) => String(s || '').split(/(?<!\b(?:e\.g|i\.e|etc|vs|approx))(?<=[.!?])\s+(?=[A-Za-z0-9`(])|(?<=;)\s+/).map((x) => x.trim()).filter((x) => x.length > 12);

function factsOf(brain, n) {
  const out = [];
  for (const raw of n.facts || []) out.push({ ...parseFact(raw), src: 'fact', raw });
  for (const s of sentences(n.summary)) out.push({ text: s, anchors: [], src: 'summary' });
  for (const s of sentences(n.on_fire)) out.push({ text: s, anchors: [], src: 'now' });
  if (n.body !== undefined) for (const s of sentences(section(n.body, 'Digest')).slice(0, 20)) out.push({ text: s, anchors: [], src: 'digest' });
  return out;
}

// ---------- BM25 over a set of documents with weighted fields ----------
function bm25(docs, q) {
  const df = new Map();
  let len = 0;
  for (const d of docs) { for (const w of d.tf.keys()) df.set(w, (df.get(w) || 0) + 1); len += d.len; }
  const N = docs.length || 1, avg = len / N || 1;
  const out = [];
  for (const d of docs) {
    let s = 0, hit = new Set();
    for (const w of q) {
      const tf = d.tf.get(w);
      if (!tf) continue;
      hit.add(w);
      s += Math.log(1 + (N - df.get(w) + 0.5) / (df.get(w) + 0.5)) * (tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * d.len / avg));
    }
    if (s) out.push({ d, s, hit });
  }
  return out;
}
const tf = (parts) => {
  const m = new Map();
  let len = 0;
  for (const [text, w] of parts) for (const x of words(text)) { m.set(x, (m.get(x) || 0) + w); len += 1; }
  return { tf: m, len };
};

// Symbols scored against the question. Test files count for less unless the question is about tests.
// Postings for every symbol (word -> symbol numbers and weights), built once per change of the code
// index and kept beside it, so a question reads only the lists of its own words.
function postings(brain, code) {
  if (code._post) return code._post;
  const file = path.join(brain.dir, '.index', 'terms.json');
  let p = null;
  try { p = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* build it */ }
  if (!p || p.gen !== code.gen) {
    const all = allSymbols(code), post = Object.create(null), len = new Array(all.length); // words like "constructor" are keys too
    let total = 0;
    all.forEach((sym, i) => {
      const t = tf(symbolParts(sym));
      len[i] = t.len; total += t.len;
      for (const [w, v] of t.tf) (post[w] ||= []).push(i, Math.round(v * 100) / 100);
    });
    p = { gen: code.gen, n: all.length, avg: total / (all.length || 1), len, post };
    try { indexDir(brain); fs.writeFileSync(file, JSON.stringify(p)); } catch { /* read-only: keep it in memory */ }
  }
  Object.defineProperty(code, '_post', { value: p, enumerable: false, configurable: true });
  return p;
}

// The whole code index and its word lists, built now (the `index` command; hooks start it in the
// background on a cold repo).
export function buildCodeIndex(brain) {
  const t0 = Date.now();
  const code = loadCodeIndex(brain);
  postings(brain, code);
  try { fs.rmSync(path.join(brain.dir, '.index', 'building'), { force: true }); } catch { /* fine */ }
  return { files: Object.keys(code.files).length, symbols: allSymbols(code).length, skipped: skippedText(code), ms: Date.now() - t0 };
}

function bm25All(brain, code, q) {
  const p = postings(brain, code), all = allSymbols(code), acc = new Map();
  for (const w of q) {
    const list = Object.hasOwn(p.post, w) ? p.post[w] : null;
    if (!list) continue;
    const df = list.length / 2, idf = Math.log(1 + (p.n - df + 0.5) / (df + 0.5));
    for (let k = 0; k < list.length; k += 2) {
      const i = list[k], t = list[k + 1];
      const r = acc.get(i) || { s: 0, hit: new Set() };
      r.s += idf * (t * 2.2) / (t + 1.2 * (0.25 + 0.75 * p.len[i] / p.avg));
      r.hit.add(w);
      acc.set(i, r);
    }
  }
  return [...acc].map(([i, r]) => ({ d: { s: all[i] }, s: r.s, hit: r.hit }));
}

function scoreSymbols(brain, code, q, qText, syms) {
  const aboutTests = /\btests?\b|\bspec\b/i.test(qText);
  const testy = TESTY;
  const raw = syms ? bm25(syms.map((s) => ({ s, ...tf(symbolParts(s)) })), q) : bm25All(brain, code, q);
  // Covering more of the question's words beats repeating one of them.
  return raw.map((r) => ({ ...r, s: r.s * (testy(r.d.s.file) && !aboutTests ? 0.4 : 1) * (r.d.s.nested ? 0.3 : 1) * (r.d.s.kind === 'file' ? 0.7 : 1) * (0.5 + r.hit.size / Math.max(1, q.length)) }));
}

// Exact identifiers the question names (finishRules, OrderService.place, /api/orders).
function namedSymbols(code, qText) {
  const out = [];
  for (const m of qText.matchAll(/[A-Za-z_$][\w$]{2,}/g)) {
    const call = /\(/.test(qText.slice(m.index + m[0].length, m.index + m[0].length + 1));
    if (!/[A-Z_]/.test(m[0].slice(1)) && !call) continue; // plain words aren't identifiers
    if (/^[A-Z0-9]+$/.test(m[0]) && !call) continue; // nor abbreviations (EMI, SIP, HUF): they score as words
    out.push(...symbolsNamed(code, m[0]));
  }
  // Dotted names (config keys like jwt.expiration, Class.method) that the code has exactly.
  for (const m of qText.matchAll(/[A-Za-z_$][\w$-]*(?:\.[A-Za-z_$][\w$-]*)+/g)) out.push(...symbolsNamed(code, m[0]).filter((s) => !out.includes(s)));
  for (const m of qText.matchAll(/\/[\w{}:/-]+/g)) for (const s of allSymbols(code)) if (s.kind === 'route' && s.name.endsWith(` ${m[0]}`)) out.push(s);
  return out;
}

// ---------- the answer ----------
export function ask(brain, question, { limit = 3, idx, code } = {}) {
  idx ||= loadIndex(brain);
  code ||= loadCodeIndex(brain);
  const q = [...new Set(words(question))];
  const intent = askIntent(question);
  const live = Object.values(idx.nodes).filter(isLive);
  const nodes = new Map(live.map((n) => [n.id, brain.get(n.id) || n]));

  // 1. Facts (sentences of every live note), symbols, and the neurons' own receptors.
  const facts = [];
  for (const n of nodes.values()) for (const f of factsOf(brain, n)) facts.push({ ...f, id: n.id, ...tf([[`${n.title} ${f.text}`, 1]]) });
  // A fact tied to code was written to answer exactly this kind of question: it counts for more
  // than a sentence of a general note.
  const factHits = bm25(facts, q).map((h) => (h.d.src === 'fact' ? { ...h, s: h.s * 1.5 } : h)).sort((a, b) => b.s - a.s);
  const symHits = scoreSymbols(brain, code, q, question).sort((a, b) => b.s - a.s);
  const named = namedSymbols(code, question);
  const seeds = matchSeeds(brain, idx, { text: question });
  const content = contentScores(idx, question);

  // 2. Rank neurons: what their notes say, what their receptors match, and what their code does.
  const norm = (arr) => { const max = Math.max(0, ...arr.map((x) => x.s)); return (x) => (max ? x.s / max : 0); };
  const nf = norm(factHits), ns = norm(symHits);
  const rank = new Map();
  const add = (id, v) => { if (nodes.has(id)) rank.set(id, (rank.get(id) || 0) + v); };
  const bestFact = new Map();
  for (const h of factHits.slice(0, 40)) if (!bestFact.has(h.d.id)) { bestFact.set(h.d.id, true); add(h.d.id, 1.2 * nf(h)); }
  const symBy = new Map();
  for (const h of symHits.slice(0, 60)) for (const o of ownersOf(idx, h.d.s.file)) { const c = symBy.get(o) || []; if (c.length < 3) { c.push(ns(h)); symBy.set(o, c); } }
  const codeWeight = intent === 'where' ? 1.4 : 0.8;
  for (const [o, arr] of symBy) add(o, codeWeight * Math.min(1.5, arr.reduce((a, b) => a + b, 0)) / 1.5);
  const maxSeed = Math.max(0, ...[...seeds.values()].map((s) => s.score || 0)) || 1;
  for (const [id, s] of seeds) add(id, 0.8 * Math.min(1, (s.score || 0) / maxSeed) + (s.pinned ? 0 : 0));
  for (const [id, s] of content) add(id, 0.8 * s);
  for (const s of named) for (const o of ownersOf(idx, s.file)) add(o, 2);
  // A neuron that lists a symbol in its receptors owns it even when the file glob is broad.
  const listed = new Map();
  for (const n of nodes.values()) for (const raw of n.receptors?.symbols || []) listed.set(String(raw).split(':')[0], n.id);
  // Broad parents (the vision, a domain) match everything a little; prefer the specific owner.
  for (const id of rank.keys()) { const n = nodes.get(id); if (n.kind === 'vision') rank.set(id, rank.get(id) * 0.5); }
  // "Where" wants code: a note with no matching code line yields to one that has some.
  if (intent === 'where' && symBy.size) for (const id of rank.keys()) if (!symBy.has(id)) rank.set(id, rank.get(id) * 0.6);
  const ranked = [...rank].sort((a, b) => b[1] - a[1]);
  // No neuron covers it: the code that matches is still an answer.
  if (!ranked.length || !q.length && !named.length) {
    const found = [...new Set([...named, ...symHits.filter((h) => h.hit.size >= Math.max(1, q.length / 2)).map((h) => h.d.s)])].filter((x) => x.kind !== 'file').slice(0, 5);
    return { question, intent, q, top: [], lines: found, confident: false, idx, code, nodes };
  }

  // 3. For the top neurons: their code lines and sentences. A symbol counts for a neuron when the
  // neuron owns its file or lists it, and more when one of its matching sentences names it.
  const top = [];
  const topIds = intent === 'rule' ? ranked.map(([id]) => id).sort((a, b) => (nodes.get(b).kind === 'concept') - (nodes.get(a).kind === 'concept')).slice(0, limit) : ranked.slice(0, limit).map(([id]) => id);
  for (const id of topIds) {
    const n = nodes.get(id);
    const myFacts = factHits.filter((h) => h.d.id === id).slice(0, 3).map((h) => ({ ...h.d, score: nf(h), hit: h.hit }));
    const mentioned = new Set(myFacts.flatMap((f) => f.text.match(/[A-Za-z_$][\w$]{3,}/g) || []));
    const mine = (s) => ownersOf(idx, s.file).includes(id) || listed.get(s.name) === id;
    const syms = [];
    for (const s of named) if (mine(s)) syms.push({ s, score: 2 });
    for (const h of symHits.slice(0, 200)) {
      const s = h.d.s;
      if (!mine(s) || syms.some((x) => x.s === s)) continue;
      syms.push({ s, score: ns(h) + (mentioned.has(s.name) ? 0.5 : 0) + (listed.get(s.name) === id ? 0.3 : 0) });
    }
    // Symbols a matching sentence names, even when the question's words aren't in their text.
    for (const name of mentioned) for (const s of symbolsNamed(code, name)) if (mine(s) && !syms.some((x) => x.s === s)) syms.push({ s, score: 0.6 });
    syms.sort((a, b) => b.score - a.score);
    top.push({ n, score: rank.get(id), facts: myFacts, syms: syms.slice(0, 4) });
  }
  // The code lines that answer, across neurons: how well the symbol fits the question, how well
  // its owner fits, and whether a matching sentence of the notes names it.
  const maxRank = ranked[0][1] || 1;
  const ownerRank = (s) => Math.max(0, ...ownersOf(idx, s.file).map((o) => rank.get(o) || 0), rank.get(listed.get(s.name)) || 0) / maxRank;
  // Code-like names (camelCase, PascalCase, snake_case), anchors, and plain words only where at
  // most two files define that name ("publish"): a common one ("keys", "regime") would lift
  // every method of that name.
  const codeLike = (x) => /[a-z][A-Z]|^[A-Z][a-z]+[A-Z]|[a-z]_[a-z]/.test(x) || new Set(symbolsNamed(code, x).map((y) => y.file)).size <= 2;
  const topMentioned = new Set(factHits.slice(0, 6).flatMap((h) => [...(h.d.text.match(/[A-Za-z_$][\w$]{3,}/g) || []).filter(codeLike), ...(h.d.anchors || []).map((a) => a.name.split(/[.:]/).pop())]));
  const lineScore = new Map();
  const bump = (sym, v) => lineScore.set(sym, Math.max(lineScore.get(sym) || 0, v));
  for (const h of symHits.slice(0, 80)) bump(h.d.s, ns(h) + 0.6 * ownerRank(h.d.s) + (topMentioned.has(h.d.s.name) ? 0.4 : 0));
  // The notes pick code too: a name a matching sentence gives (an @anchor, or a camelCase or
  // PascalCase identifier) is a candidate even when its own text shares no word with the question,
  // when the same neuron owns it and the name is specific (few symbols share it). Inside a named
  // class, the member that fits the question best is preferred to the class itself.
  const cover = (hit) => (q.length ? hit.size / q.length : 0);
  const fromNotes = new Set();
  for (const h of factHits.slice(0, 6)) {
    const names = new Set([...(h.d.anchors || []).map((a) => a.name.split(':').pop()),
      ...(h.d.text.match(/[A-Za-z_$][\w$]{3,}(?:\.[a-z_]\w*)?/g) || []).filter((x) => /[a-z][A-Z]|^[A-Z][a-z]+[A-Z]/.test(x))]);
    for (const raw of names) {
      const [outer, member] = raw.includes('.') ? raw.split('.').slice(-2) : [raw, null];
      const own = symbolsNamed(code, outer).filter((x) => ownersOf(idx, x.file).includes(h.d.id) || listed.get(x.name) === h.d.id);
      if (!own.length || own.length > 4) continue;
      const base = 0.5 * nf(h) * (0.5 + cover(h.hit)) + 0.6 * ownerRank(own[0]) + 0.4;
      let target = own[0];
      const inside = allSymbols(code).filter((x) => x.file === target.file && x.line > target.line && x.end <= target.end && x.kind !== 'file');
      const want = member ? inside.find((x) => x.name === member) : null;
      if (want) target = want;
      else if (target.kind === 'class' && inside.length) {
        const best = scoreSymbols(brain, code, q, question, inside).sort((x, y) => y.s - x.s)[0];
        if (best && best.hit.size) target = best.d.s;
      }
      bump(target, base);
      fromNotes.add(target);
    }
  }
  for (const sym of named) bump(sym, 3 + ownerRank(sym));
  // A test (a guard that scans the source, a spec) is rarely the line asked for: it ranks below
  // the code unless the question is about tests or names it.
  if (!/\btests?\b|\bspec\b|\bguard\b/i.test(question)) for (const [sym, v] of lineScore) if (TESTY(sym.file) && !named.includes(sym)) lineScore.set(sym, v * 0.5);
  const lines = [...lineScore].sort((a, b) => b[1] - a[1]).map(([sym]) => sym)
    .filter((sym, i, all) => all.findIndex((o) => o.file === sym.file && o.line === sym.line) === i).slice(0, 4);
  // Confident only when the signals agree: the first line belongs to the first neuron, it is
  // backed by the notes or covers most of the question, and it clearly beats the next file's line.
  const symCover = new Map(symHits.slice(0, 200).map((h) => [h.d.s, cover(h.hit)]));
  const first = lines[0], scoreOf = (x) => lineScore.get(x) || 0;
  const rival = lines.find((x) => first && x.file !== first.file);
  // Agreement: the line's owner is one of the neurons the answer names, or linked to the first.
  const owners = first ? ownersOf(idx, first.file) : [];
  const linked = (a, b) => idx.synapses.some((x) => (x.from === a && x.to === b) || (x.from === b && x.to === a));
  const agrees = first && top[0] && owners.some((o) => top.some((t) => t.n.id === o) || linked(o, top[0].n.id));
  const backed = first && (fromNotes.has(first) || named.includes(first) || (symCover.get(first) || 0) >= 0.5);
  const margin = !rival || scoreOf(first) >= (brain.schema.ask?.confidence_margin ?? 1.15) * scoreOf(rival); // see DEFAULT_SCHEMA.ask
  const best = Math.max(0, ...factHits.slice(0, 5).map((h) => cover(h.hit)), first ? symCover.get(first) || 0 : 0, named.length ? 1 : 0);
  const confident = Boolean(named.length && first && named.includes(first)) || Boolean(agrees && backed && margin && best >= 0.5);
  return { question, intent, q, top, lines, confident, coverage: best, why: confident ? '' : !first ? 'no code line matched' : !agrees ? 'the first code line belongs to none of the neurons named here' : !backed ? 'no note names the first code line and it covers few of the words' : !margin ? 'another file scores almost as high' : 'few of the question\'s words matched', idx, code, nodes, rank };
}

// ---------- staleness: has the code moved on since the note was written? ----------
// An anchored fact (@symbol#hash) is stale when that symbol's body hash differs, gone when no
// symbol or file of that name exists. Unanchored notes are compared by date: a file changed in a
// commit after the neuron's last update.
export function anchorState(brain, code, n, a) {
  const exists = (f) => { try { return fs.statSync(path.join(brain.root, f)).isFile(); } catch { return false; } };
  const mine = (sym) => (n.receptors?.paths || []).some((p) => globMatch(String(p).replace(/:\d*\.?\d+$/, ''), sym.file));
  const pick = (cands) => cands.find(mine) || cands[0];
  const verdict = (cands, at) => {
    if (!cands.length) return { ...a, state: 'gone' };
    const own = pick(cands);
    const where = at || `${own.file}:${own.line}`;
    if (!a.hash) return { ...a, at: where, now: own.hash, state: 'unstamped' };
    // A stamp from an older hash (before 0.7.0 strings were blanked) can't be compared: neither
    // ok nor changed until someone checks the fact and refreshes it.
    if ((a.v || 1) !== HASH_V) return { ...a, at: where, now: own.hash, state: 'unverified' };
    return { ...a, at: where, now: own.hash, sym: own, state: cands.some((x) => x.hash.startsWith(a.hash)) ? 'ok' : 'changed' };
  };
  const inFile = (file) => allSymbols(code).filter((x) => x.file === file);
  // A symbol named `last`, inside `outer` (a class of that name, or a file whose name is it).
  const member = (outer, last, pool) => {
    const classes = pool.filter((x) => x.name === outer && x.kind === 'class');
    return pool.filter((x) => (x.name === last || x.name === `${outer}.${last}`) && x.kind !== 'file'
      && (classes.some((c) => c.file === x.file && c.line <= x.line && c.end >= x.end) || path.basename(x.file).replace(/\.[^.]+$/, '') === outer));
  };
  const colon = a.name.lastIndexOf(':');
  if (colon > 0) { // path/File.java:method or path/File.java:Class.method
    let file = a.name.slice(0, colon); const sym = a.name.slice(colon + 1);
    if (!exists(file) && !file.includes('/')) { // a bare file name: the one file of that name in the code
      const same = [...new Set(allSymbols(code).filter((x) => x.kind === 'file' && x.name === file).map((x) => x.file))];
      if (same.length === 1) file = same[0];
    }
    if (!exists(file)) return { ...a, state: 'gone' };
    const pool = inFile(file), parts = sym.split('.');
    // An exact name first: a config key is dotted itself (app.properties:jwt.expiration).
    const exact = pool.filter((x) => x.name === sym);
    return verdict(exact.length || parts.length < 2 ? exact : member(parts[parts.length - 2], parts[parts.length - 1], pool));
  }
  if (/\//.test(a.name) || /\.[a-z]{1,6}$/i.test(a.name) && exists(a.name)) { // a whole file
    if (!exists(a.name)) return { ...a, state: 'gone' };
    const f = inFile(a.name).find((x) => x.kind === 'file');
    const h = f?.hash || hash(fs.readFileSync(path.join(brain.root, a.name), 'utf8'));
    return { ...a, at: a.name, now: h, sym: f || { name: path.basename(a.name), file: a.name, line: 1, end: Infinity }, state: !a.hash ? 'unstamped' : h.startsWith(a.hash) ? 'ok' : 'changed' };
  }
  const exact = symbolsNamed(code, a.name);
  if (exact.length || !a.name.includes('.')) return verdict(exact);
  const parts = a.name.split('.'); // Class.method
  return verdict(member(parts[parts.length - 2], parts[parts.length - 1], symbolsNamed(code, parts[parts.length - 1]).concat(symbolsNamed(code, parts[parts.length - 2]))));
}

// Facts stamped by an older hash version: they need a look and a refresh, not a warning each edit.
export function unverifiedFacts(brain, code, nodes = [...brain.loadNodes().values()].filter(isLive)) {
  const out = [];
  for (const n of nodes) for (const raw of n.facts || []) {
    const f = parseFact(raw);
    if (f.anchors.some((a) => a.hash && (a.v || 1) !== HASH_V)) out.push({ id: n.id, text: f.text });
  }
  return out;
}

// A fact whose code changed is stale only when the change touches what the fact says. A body hash
// changes on any edit, so on its own it flagged facts that still held (7 of 7 flags on one real-world
// review benchmark). The change is found by diffing the code against the version the stamp was
// taken from (its hash, looked up in recent git history); the fact's own tokens (numbers, quoted
// values, code names, then plain words) must appear in the lines that changed, or have left the
// code. A change elsewhere in the same function is `drift`: listed by check, not raised on edits.
// A fact's tokens: strong ones (numbers, quoted text, code-shaped names) and plain words.
export function claimTokens(text, skip = []) {
  const t = String(text).replace(/(^|[\s([])@[\w$./:-]+(?:#[\w.]+)?/g, ' ');
  const strong = new Set();
  for (const m of t.matchAll(/[`'"]([^`'"]{1,60})[`'"]/g)) strong.add(m[1].trim());
  for (const m of t.matchAll(/(?<![\w.])-?\d+(?:\.\d+)?(?![\w])/g)) strong.add(m[0]);
  for (const m of t.matchAll(/[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*(?:\(\))?/g)) {
    const w = m[0].replace(/\(\)$/, '');
    if (/_|[a-z][A-Z]|\.|^[A-Z][A-Z0-9_]{2,}$|\(\)$/.test(m[0]) && !/^(e\.g|i\.e)$/i.test(w) && !skip.includes(w)) strong.add(w);
  }
  const plain = new Set(words(t.replace(/[`'"][^`'"]*[`'"]/g, ' ')).filter((w) => w.length > 3));
  return { strong: [...strong].filter(Boolean), plain: [...plain] };
}
const codeLines = (body) => String(body).split('\n').map((l) => l.trim()).filter((l) => l && !/^(?:\/\/|#|\*|\/\*|--)/.test(l));
const hasToken = (line, tok) => /^-?[\d.]+$/.test(tok) ? new RegExp(`(?<![\\w.])${tok.replace(/\./g, '\\.')}(?![\\w])`).test(line) : /^[\w$.]+$/.test(tok) ? new RegExp(`(?<![\\w$])${tok.replace(/[$.]/g, '\\$&')}(?![\\w$])`).test(line) : line.includes(tok);
// A line with what decides its outcome masked: literals, comparisons, negations. Two lines equal
// once masked are one line whose outcome changed (return True -> return False, > -> >=).
const outcomeMask = (l) => l.replace(/\b(?:true|false|null|none|nil|undefined)\b/gi, '#').replace(/[!=]==?|[<>]=?/g, '#').replace(/\bnot\s+|!(?=[\w(])/g, '').replace(/\b(?:and|or)\b|&&|\|\|/g, '#').replace(/\b\d[\w.]*\b/g, '#').replace(/\s+/g, '');
const LEAVES = /^\s*(?:return|raise|throw|break|continue|panic|abort|exit)\b/;
const ORDERED = /\b(before|after|first|last|then|until|once|prior|order|earlier|later)\b/i;
// Does the change from oldBody to newBody touch what the fact says? { verdict, why }:
//   touches  the change is about what the fact says: treat the fact as broken
//   nearby   the code's logic changed and nothing ties that to the fact: say so, let a reader judge
//   drift    formatting, comments, or lines only added beside the old ones
//   unknown  no earlier version to compare with
export function factTouch(factText, oldBody, newBody, skip = []) {
  const { strong, plain } = claimTokens(factText, skip);
  const now = codeLines(newBody);
  const gone = strong.filter((t) => !now.some((l) => hasToken(l, t)));
  if (oldBody == null) {
    if (!strong.length) return { verdict: 'unknown', why: 'no earlier version to compare with' };
    const wasThere = gone; // without the old code, a strong token missing now is the best sign
    return wasThere.length ? { verdict: 'touches', why: `no longer in the code: ${wasThere.slice(0, 3).join(', ')}` } : { verdict: 'drift', why: `still has ${strong.slice(0, 3).join(', ')}` };
  }
  const before = codeLines(oldBody);
  // Lines compared by how often each occurs: a second `return False` where `return True` stood is a change.
  const minus = (xs, ys) => { const n = new Map(); for (const y of ys) n.set(y, (n.get(y) || 0) + 1); return xs.filter((x) => { const k = n.get(x) || 0; if (k) n.set(x, k - 1); return !k; }); };
  const removed = minus(before, now), added = minus(now, before);
  const changed = [...removed, ...added];
  if (!changed.length) {
    if (before.join('\n') === now.join('\n') || before.length !== now.length) return { verdict: 'drift', why: 'only formatting or comments changed' };
    return { verdict: ORDERED.test(factText) ? 'touches' : 'nearby', why: 'its lines run in a different order now' };
  }
  const left = strong.filter((t) => before.some((l) => hasToken(l, t)) && !now.some((l) => hasToken(l, t)));
  if (left.length) return { verdict: 'touches', why: `no longer in the code: ${left.slice(0, 3).join(', ')}` };
  const hit = strong.filter((t) => changed.some((l) => hasToken(l, t)));
  if (hit.length) return { verdict: 'touches', why: `changed lines use ${hit.slice(0, 3).join(', ')}` };
  const changedWords = new Set(changed.flatMap((l) => words(l)));
  const wordHits = plain.filter((w) => changedWords.has(w));
  if (wordHits.length >= 2 && wordHits.length >= 0.3 * plain.length) return { verdict: 'touches', why: `changed lines mention ${wordHits.slice(0, 3).join(', ')}` };
  const cut = (l) => (l.length > 60 ? `${l.slice(0, 57)}...` : l);
  // The fact names something the code still has, untouched: whatever changed is elsewhere.
  const held = strong.some((t) => now.some((l) => hasToken(l, t)));
  const flip = removed.map((l) => [l, added.find((a) => outcomeMask(a) === outcomeMask(l))]).find((p) => p[1]);
  if (flip) return { verdict: !held && (before.length <= 12 || wordHits.length) ? 'touches' : 'nearby', why: `\`${cut(flip[0])}\` became \`${cut(flip[1])}\`` };
  // A step that went away whose words the fact uses (approval, for "refunds need approval").
  const dropped = removed.find((l) => /\(|^\s*(?:if|raise|throw|return)\b/.test(l) && !added.some((a) => outcomeMask(a) === outcomeMask(l)) && words(l).some((w) => plain.includes(w) && !added.some((a) => words(a).includes(w))));
  if (dropped) return { verdict: held ? 'nearby' : 'touches', why: `removed: \`${cut(dropped)}\`` };
  if (!removed.length && !added.some((l) => LEAVES.test(l))) return { verdict: 'drift', why: `${added.length} line(s) added, none changed` };
  return { verdict: 'nearby', why: `${changed.length} changed line(s), none naming what the fact says` };
}

// The body of `sym` as it was when its hash began with `stamp`: the working tree's HEAD first, then
// recent commits that touched the file. null when it isn't found (older than the history looked at).
const stampedCache = new Map();
export function stampedBody(brain, file, name, stamp, depth = 15) {
  const key = `${brain.root}\0${file}\0${name}\0${stamp}`;
  if (stampedCache.has(key)) return stampedCache.get(key);
  let found = null;
  const revs = ['HEAD', ...(brain.git(['log', `-${depth}`, '--format=%H', '--', file]) || '').split('\n').filter(Boolean)];
  for (const rev of [...new Set(revs)]) {
    const text = brain.git(['show', `${rev}:${file}`]);
    if (text == null) continue;
    const lines = text.split('\n');
    if (name === path.basename(file) && hash(text).startsWith(stamp)) { found = text; break; }
    const s = scanText(text, file).find((x) => x.name === name && x.hash.startsWith(stamp));
    if (s) { found = lines.slice(s.line - 1, s.end).join('\n'); break; }
  }
  stampedCache.set(key, found);
  return found;
}
function currentBody(brain, sym) {
  try { const lines = fs.readFileSync(path.join(brain.root, sym.file), 'utf8').split('\n'); return lines.slice(sym.line - 1, Math.min(lines.length, sym.end)).join('\n'); } catch { return ''; }
}
// Every anchor of a fact that changed, with whether the change touches the fact.
function judgeChanged(brain, f, st) {
  if (st.state !== 'changed' || !st.sym) return st;
  const old = stampedBody(brain, st.sym.file, st.sym.name, st.hash);
  const t = factTouch(f.text, old, currentBody(brain, st.sym), f.anchors.flatMap((a) => [a.name, a.written, a.name.split(/[.:]/).pop()]));
  return { ...st, touch: t.verdict, why: t.why };
}

// One changed anchor for a message: name, state, where, and why it matters to the fact.
export const badText = (b) => `${b.name} ${b.state}${b.at ? ` at ${b.at}` : ''}${b.why ? ` (${b.why})` : ''}`;

// Facts whose code no longer matches them: `bad` holds anchors that are gone or whose change touches
// the fact (or can't be judged). With { drift: true }, facts whose code changed only elsewhere come
// back too, with `drift` and no `bad`; each of those says whether it is `nearby` (logic changed) or `drift`.
export function staleFacts(brain, code, nodes = [...brain.loadNodes().values()].filter(isLive), { drift: withDrift = false } = {}) {
  const out = [];
  for (const n of nodes) for (const raw of n.facts || []) {
    const f = parseFact(raw);
    const states = f.anchors.map((a) => judgeChanged(brain, f, anchorState(brain, code, n, a)));
    const bad = states.filter((s) => s.state === 'gone' || s.state === 'changed' && s.touch !== 'drift' && s.touch !== 'nearby');
    const drift = states.filter((s) => s.state === 'changed' && (s.touch === 'drift' || s.touch === 'nearby'));
    if (bad.length) out.push({ id: n.id, text: f.text, bad });
    else if (withDrift && drift.length) out.push({ id: n.id, text: f.text, bad: [], drift });
  }
  return out;
}

// Stamp a fact's anchors with the current hashes of what they name.
export function stampFact(brain, code, n, raw) {
  const f = parseFact(raw);
  const missing = [];
  let text = String(raw).replace(ANCHOR, (m, pre, name, member) => {
    const written = name + (member || '');
    const st = anchorState(brain, code, n, { name: member ? `${name}.${member.slice(1)}` : name, hash: null });
    if (st.state === 'gone') { missing.push(written); return `${pre}@${written}`; }
    return `${pre}@${written}#v${HASH_V}.${st.now.slice(0, 8)}`;
  }).trim();
  return { text, anchors: f.anchors.map((a) => a.name), missing };
}

// The day of the last commit that touched any of these files: one git call.
function lastCommitDay(brain, files) { return brain.git(['log', '-1', '--format=%cs', '--', ...files]) || null; }

// ---------- output ----------
const shortSig = (s) => `${s.name}${['function', 'method'].includes(s.kind) ? '()' : ` (${s.kind})`}`;

export function formatAnswer(brain, res) {
  const { question, intent, top, lines, idx, code } = res;
  const out = [`? ${question.trim()}  [${intent}]`];
  if (!top.length && lines.length) {
    out.push('No neuron covers this. Code that matches:');
    for (const s of lines) out.push(`at   ${s.file}:${s.line} ${shortSig(s)}`);
    return out.join('\n');
  }
  if (!top.length) {
    out.push('No neuron or code matched. Try other words, or `overview` for the map; grep is the fallback.');
    if (skippedText(code)) out.push(`Not indexed here, so it could be in one of these: ${skippedText(code)}.`);
    return out.join('\n');
  }
  if (!res.confident) out.push(`(low confidence: ${res.why}; check before relying on it)`);
  const owner = (s) => top.find((t) => ownersOf(idx, s.file).includes(t.n.id))?.n.id || ownersOf(idx, s.file)[0];
  // 1. The code: where it is, what it calls, what its comment says.
  const showLines = intent === 'rule' ? lines.slice(0, 2) : lines.slice(0, 3);
  showLines.forEach((s, i) => {
    const calls = i === 0 ? s.calls.filter((c) => symbolsNamed(code, c).length).slice(0, 4) : [];
    const doc = i === 0 && s.doc ? String(s.doc).split(/(?<!\b(?:e\.g|i\.e))(?<=[.;])\s/)[0].slice(0, 140) : '';
    const o = owner(s);
    out.push(`at   ${s.file}:${s.line} ${shortSig(s)}${calls.length ? `  calls ${calls.join(', ')}` : ''}${o ? `  [${o}]` : ''}${doc ? `\n       ${doc}` : ''}`);
  });
  // 2. The notes: the neuron that owns it and the sentences that answer.
  const stale = new Map(staleFacts(brain, code, top.map((t) => t.n), { drift: true }).map((s) => [s.text, s]));
  top.forEach((t, i) => {
    const n = t.n;
    const head = `${i + 1} ${n.id} (${n.kind}${n.lifecycle !== 'active' ? `, ${n.lifecycle}` : ''})  ${n.title || ''}`;
    let facts = t.facts.length ? t.facts.slice(0, i === 0 ? 2 : 1) : [{ text: String(n.summary || n.title).split(/(?<=[.;])\s/)[0], src: 'summary', anchors: [] }];
    if (i === 0) {
      // A fact tied to a code line the answer shows says how that code behaves: it comes first.
      const shown = (a) => showLines.some((l) => [l.name, l.file, `${l.file}:${l.name}`].includes(a.name) || a.name.endsWith(`.${l.name}`));
      const tied = factsOf(brain, n).filter((f) => f.src === 'fact' && f.anchors.some(shown));
      facts = [...tied, ...facts.filter((f) => !tied.some((x) => x.text === f.text))].slice(0, 2);
    }
    if (i > 0) {
      const f = facts[0], max = 150;
      out.push(`${head}: ${f.text.length > max ? `${f.text.slice(0, max - 3)}...` : f.text}`);
      return;
    }
    out.push(head);
    for (const f of facts) {
      const st = stale.get(f.text);
      const near = (st?.drift || []).filter((b) => b.touch === 'nearby');
      const mark = st?.bad.length ? `  (code changed since this was written: ${st.bad.map(badText).join(', ')})` : near.length ? `  (its code changed since; confirm it there: ${near.map(badText).join(', ')})` : '';
      out.push(`  ${f.src === 'fact' ? 'fact' : f.src === 'now' ? 'now ' : 'note'} ${f.text.length > 220 ? `${f.text.slice(0, 217)}...` : f.text}${mark}`);
    }
    // A note is only as current as the code it describes.
    const files = [...new Set(showLines.filter((s) => owner(s) === n.id).map((s) => s.file))].slice(0, 3);
    const day = n.updated && files.length ? lastCommitDay(brain, files) : null;
    if (day && day > String(n.updated)) out.push(`  note updated ${n.updated}; its code (${files.map((f) => path.basename(f)).join(', ')}) changed ${day}: where they differ, trust the code`);
    if (intent !== 'where') {
      const syn = idx.synapses.filter((s) => (s.from === n.id || s.to === n.id) && idx.nodes[s.from] && idx.nodes[s.to] && isLive(idx.nodes[s.from]) && isLive(idx.nodes[s.to]));
      for (const s of syn.slice(0, intent === 'impact' ? 8 : 2)) {
        const other = s.from === n.id ? s.to : s.from;
        out.push(`  link ${s.from === n.id ? `${s.type} ->` : `<- ${s.type}`} ${other}${s.note ? `: ${s.note}` : ''}`);
      }
    }
    if (intent === 'impact' && showLines.length) {
      const callers = callersOf(code, showLines.slice(0, 2).map((x) => x.name), new Set(showLines.map((x) => x.file)));
      if (callers.length) out.push(`  used by ${callers.slice(0, 6).map((c) => `${c.file}:${c.line} ${c.name}`).join(', ')}`);
    }
    // Only rules that bear on this question, not every rule linked to a broad neuron.
    const rules = idx.synapses.filter((s) => s.type === 'about' && s.to === n.id && idx.nodes[s.from]?.kind === 'concept' && isLive(idx.nodes[s.from])).map((s) => idx.nodes[s.from]);
    for (const r of rules.filter((r) => (res.rank?.get(r.id) || 0) > 0.4 * (res.rank?.get(n.id) || 1)).slice(0, 2)) if (!top.some((x) => x.n.id === r.id)) out.push(`  rule ${r.id}: ${String(r.summary || r.title).split(/(?<=[.;])\s/)[0]}`);
  });
  const first = showLines[0];
  if (first) out.push(`open ${first.file}:${first.line}-${first.end}`);
  return out.join('\n');
}

function callersOf(code, names, skipFiles) {
  if (!names.length) return [];
  const set = new Set(names);
  return allSymbols(code).filter((s) => s.calls.some((c) => set.has(c)) && !set.has(s.name)).sort((a, b) => skipFiles.has(a.file) - skipFiles.has(b.file));
}


// For the prompt hook: the best code lines of one neuron for an ask, as a short "at:" line.
export function codeHits(brain, idx, code, text, id, k = 2) {
  const q = [...new Set(words(text))];
  if (!q.length) return [];
  const listed = new Set((brain.get(id)?.receptors?.symbols || []).map((x) => String(x).split(':')[0]));
  const tests = /\btests?\b|\bspec\b/i.test(text);
  const owned = filesOwnedBy(idx, code, id);
  const mine = allSymbols(code).filter((s) => (owned.has(s.file) || listed.has(s.name)) && (tests || !TESTY(s.file)));
  if (!mine.length) return [];
  return scoreSymbols(brain, code, q, text, mine).filter((r) => r.hit.size >= Math.min(2, q.length)).sort((a, b) => b.s - a.s).slice(0, k).map((r) => r.d.s);
}

export function answerJson(res) {
  return {
    question: res.question, intent: res.intent, confident: res.confident,
    answers: res.top.map((t) => ({
      id: t.n.id, kind: t.n.kind, title: t.n.title, score: Number(t.score.toFixed(3)),
      code: t.syms.map(({ s }) => ({ file: s.file, line: s.line, end: s.end, name: s.name, kind: s.kind, doc: s.doc || undefined })),
      facts: t.facts.map((f) => ({ text: f.text, source: f.src })),
    })),
  };
}
