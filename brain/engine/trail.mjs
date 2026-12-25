// What a session already has in front of it, and what it did with an answer.
//   Seen: places `ask` listed before are named in one short line the next time, not sent again. Only
//   while the context surely still holds them: a new, cleared or compacted session starts over, and
//   a session that started a subagent stops leaving things out, since both answer to one session id.
//   Followed: which code was edited after a question. The next question in the same words ranks that
//   code higher, and `ask --stats` says how often the answer had named it. Kept on this machine
//   (brain/.state), never committed.
import fs from 'node:fs';
import path from 'node:path';

// The agent's own session, when it tells the commands it runs. Others can set NEUROLANE_SESSION.
export const sessionFromEnv = (env = process.env) => env.NEUROLANE_SESSION || env.CLAUDE_CODE_SESSION_ID || env.CODEX_THREAD_ID || env.GEMINI_SESSION_ID || '';
const keyOf = (s) => `${s.file}:${s.name}:${s.hash.slice(0, 8)}`; // changed code is new again
const placeOf = (s) => `${s.file}:${s.name}`;

export function startSession(brain, source = '') {
  const st = brain.loadState();
  if (source === 'resume') return; // the same context goes on
  st.seen = {}; st.rules_seen = {}; st.live = true; st.forked = false;
  if (source !== 'compact') st.asks = []; // compacted: the same work goes on
  brain.saveState(st);
}
// The subagent has seen no rule yet, so each is said once more.
export function forkSession(brain) {
  const st = brain.loadState();
  st.forked = true;
  st.rules_seen = st.rules_seen?.learn ? { learn: st.rules_seen.learn } : {};
  brain.saveState(st);
}

// Whether leaving something out is safe: the hooks tell when a context starts over; without them,
// nothing says whether an earlier answer is still there.
const remembers = (st) => st.live === true && !st.forked;
export function seenBefore(brain) {
  const st = brain.session ? brain.loadState() : {};
  const seen = remembers(st) ? st.seen || {} : {};
  return (s) => Object.hasOwn(seen, keyOf(s));
}
export function rulesSeen(brain) {
  const st = brain.session ? brain.loadState() : {};
  const seen = st.rules_seen || {};
  return (id) => Object.hasOwn(seen, id);
}
export function markRules(brain, ids) {
  if (!brain.session || !ids.length) return;
  const st = brain.loadState();
  st.rules_seen ||= {};
  for (const id of ids) st.rules_seen[id] = Date.now();
  brain.saveState(st);
}

const ASKS = 6, KEEP = 400;
// After an answer: what it listed, for the next one and for the edit that may follow.
export function recordAsk(brain, q, places, rules = []) {
  if (!brain.session) return;
  const st = brain.loadState();
  if (remembers(st)) for (const id of rules) (st.rules_seen ||= {})[id] = Date.now();
  st.seen ||= {};
  for (const s of places) st.seen[keyOf(s)] = Date.now();
  if (q.length) st.asks = [...(st.asks || []), { q, places: places.map(placeOf), at: Date.now(), edits: [], searched: 0 }].slice(-ASKS);
  brain.saveState(st);
}

const trailFile = (brain) => path.join(brain.stateDir, 'trail.json');
let memo = null;
export function loadTrail(brain) {
  const f = trailFile(brain);
  if (memo?.f === f) return memo.t;
  let t = null;
  try { t = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { /* none yet */ }
  if (!t || !Array.isArray(t.links)) t = { edits: 0, named: 0, searches: 0, links: [] };
  memo = { f, t };
  return t;
}
const saveTrail = (brain, t) => { try { fs.mkdirSync(brain.stateDir, { recursive: true }); fs.writeFileSync(trailFile(brain), JSON.stringify(t)); } catch { /* bookkeeping only */ } };

// Code was edited: tie it to the questions this request asked. A sweep over many definitions says
// nothing about any one of them, so it isn't tied.
export function followEdit(brain, syms, since = 0) {
  const st = brain.loadState();
  const asks = (st.asks || []).filter((a) => a.at >= since);
  const real = syms.filter((s) => s.kind !== 'file');
  if (!asks.length || !real.length || real.length > 6) return;
  const t = loadTrail(brain);
  let dirty = false;
  for (const s of real) {
    const p = placeOf(s);
    if (asks.some((a) => a.edits.includes(p))) continue;
    t.edits += 1;
    if (asks.some((a) => a.places.includes(p))) t.named += 1;
    for (const a of asks) {
      a.edits.push(p);
      const old = t.links.find((l) => l.p === p && l.q.length === a.q.length && l.q.every((w) => a.q.includes(w)));
      if (old) { old.n += 1; old.at = Date.now(); } else t.links.push({ q: a.q, p, n: 1, at: Date.now() });
    }
    dirty = true;
  }
  if (!dirty) return;
  t.links = t.links.sort((a, b) => b.at - a.at).slice(0, KEEP);
  saveTrail(brain, t);
  brain.saveState(st);
}
// A search right after an answer: the answer wasn't enough. Counted once per question.
export function followSearch(brain, since = 0) {
  const st = brain.loadState(), a = (st.asks || []).filter((x) => x.at >= since).pop();
  if (!a || a.searched || a.edits.length) return;
  a.searched = 1;
  brain.saveState(st);
  const t = loadTrail(brain);
  t.searches += 1;
  saveTrail(brain, t);
}

// Code that earlier questions in much the same words ended in: Map of "file:name" to 0..1.
export function followed(brain, q) {
  const out = new Map();
  if (q.length < 2) return out;
  const set = new Set(q);
  for (const l of loadTrail(brain).links) {
    let k = 0;
    for (const w of l.q) if (set.has(w)) k++;
    const same = k / (set.size + l.q.length - k);
    if (k >= 2 && same >= 0.5) out.set(l.p, Math.max(out.get(l.p) || 0, same * Math.min(1, 0.7 + 0.1 * l.n)));
  }
  return out;
}

export function trailStats(brain) {
  const t = loadTrail(brain);
  if (!t.edits && !t.searches) return 'No edits have followed an answer on this machine yet.';
  return `After answers on this machine: ${t.edits} definition(s) edited, ${t.named} of them named by the answer (${t.edits ? Math.round(100 * t.named / t.edits) : 0}%). A search followed ${t.searches} answer(s) before any edit. ${t.links.length} question-to-code link(s) learned.`;
}
