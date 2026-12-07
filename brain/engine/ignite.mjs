// Self-ignition: signals (prompt text, edited files) fire neurons whose receptors
// match, charge spreads along synapses, and the agent gets a compact notice.
import path from 'node:path';
import { hasEco, loadOwn, edgeLine } from './ecosystem.mjs';
import { isLive, globMatch, approxTokens } from './store.mjs';
import { loadIndex, spread, stemmedLine, codeLine } from './graph.mjs';

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// How telling a receptor is: a term or symbol few neurons share counts for more than one
// many do ("HUF" beats "income"). Inverse document frequency over the live neurons.
const idf = (n, df) => Math.log(1 + n / Math.max(1, df));

// Asks of a kind (a bug fix, ...) the schema names in ignition.intents: {name: regex}.
export function askIntents(cfg, text) {
  const out = [];
  for (const [name, re] of Object.entries(cfg?.intents || {})) {
    try { if (new RegExp(re, 'i').test(text)) out.push(name); } catch { /* a bad pattern never breaks ignition */ }
  }
  return out;
}

export function matchSeeds(brain, idx, { text = '', files = [], signal }) {
  const seeds = new Map();
  const total = Object.keys(idx.nodes).length || 1;
  // charge (0..1) drives threshold and spreading as before; score adds up every match,
  // weighted by how rare it is, and decides the order among neurons that fire.
  const bump = (id, w, why, score = w) => {
    const n = idx.nodes[id];
    if (!n || !isLive(n)) return;
    if (Array.isArray(n.fires_on) && n.fires_on.length && signal && !n.fires_on.includes(signal)) return;
    const prev = seeds.get(id);
    if (!prev) seeds.set(id, { charge: Math.min(1, w), why, hits: 1, score, best: score });
    else {
      prev.hits += 1;
      prev.score += score;
      if (score > prev.best) { prev.why = why; prev.best = score; }
      prev.charge = Math.min(1, Math.max(prev.charge, w) + 0.1);
    }
  };
  if (text) {
    const line = stemmedLine(text);
    for (const [key, list] of Object.entries(idx.receptors.terms)) {
      if (!line.includes(` ${key} `)) continue;
      const rare = idf(total, list.length);
      for (const [id, w, orig] of list) bump(id, w, `matched "${orig || key}"`, w * rare);
    }
    for (const [sym, list] of Object.entries(idx.receptors.symbols)) {
      if (!new RegExp(`(^|[^A-Za-z0-9_])${escapeRe(sym)}([^A-Za-z0-9_]|$)`).test(text)) continue;
      const rare = idf(total, list.length);
      for (const [id, w] of list) bump(id, w, `mentions symbol ${sym}`, w * rare);
    }
    // A neuron pinned to an ask's intent (e.g. the bug-fix rule on every bug ask) always fires.
    const intents = askIntents(brain.schema.ignition, text);
    if (intents.length) {
      for (const [id, n] of Object.entries(idx.nodes)) {
        const hit = (n.pin_on || []).find((x) => intents.includes(x));
        if (hit) bump(id, 1, `pinned to ${hit} asks`, idf(total, 1));
      }
    }
  }
  for (const f of files) {
    const rel = path.isAbsolute(f) ? path.relative(brain.root, f) : f;
    for (const [glob, id, w] of idx.receptors.paths) if (globMatch(glob, rel)) bump(id, w, `file ${rel} matches ${glob}`, w * idf(total, 1));
  }
  return seeds;
}

export function ignite(brain, { text = '', files = [], signal, remember = true, idx } = {}) {
  idx ||= loadIndex(brain);
  const cfg = brain.schema.ignition;
  signal ||= files.length && !text ? 'code-change' : 'product-change';
  const seeds = matchSeeds(brain, idx, { text, files, signal });
  const fresh = seeds.size ? spread(brain, idx, seeds, { signal }) : new Map();

  const st = remember ? brain.loadState() : { turn: 0, nodes: {} };
  st.turn += 1;
  // Residual charge from earlier turns boosts related follow-ups (short-term memory).
  for (const [id, m] of Object.entries(st.nodes)) {
    m.charge *= cfg.memory_decay;
    if (m.charge < 0.03 && st.turn - (m.injected ?? -99) > cfg.refractory_turns) delete st.nodes[id];
  }
  const cands = [];
  for (const [id, v] of fresh) {
    const n = idx.nodes[id];
    const residual = st.nodes[id]?.charge || 0;
    const charge = Math.min(1, v.charge + residual * 0.5);
    const th = n.threshold ?? cfg.threshold;
    if (charge >= th) cands.push({ id, n, charge, why: v.why, seed: seeds.has(id) });
  }
  // Order: charge plus the seed's relative match score, so a rare, specific match outranks
  // a common word that also reached full charge (ties used to fall back to index order).
  const maxScore = Math.max(0, ...[...seeds.values()].map((s) => s.score || 0)) || 1;
  for (const c of cands) c.rank = c.charge + (seeds.get(c.id)?.score || 0) / maxScore;
  cands.sort((a, b) => b.rank - a.rank || b.charge - a.charge || (b.seed - a.seed));

  const fired = [];
  const still = [];
  let card;
  try { card = hasEco(brain) ? loadOwn(brain) : null; } catch { card = null; }
  const take = (c) => {
    const mem = st.nodes[c.id];
    const recent = mem && mem.injected != null && st.turn - mem.injected <= cfg.refractory_turns && c.charge <= (mem.peak ?? 0) + 0.1;
    if (recent) { still.push(c.id); return null; }
    return fmt(c, card);
  };
  // Rules (concept neurons) get their own slots and budget, so notes about screens and code
  // never crowd them out.
  const slots = cfg.concept_slots ?? 2;
  const conceptBudget = cfg.concept_budget ?? 600;
  let usedC = 0;
  const picked = new Set();
  for (const c of cands) {
    if (picked.size >= slots) break;
    if (c.n.kind !== 'concept') continue;
    const t = take(c);
    picked.add(c.id);
    if (!t || usedC + approxTokens(t) > conceptBudget) continue;
    usedC += approxTokens(t);
    fired.push({ ...c, text: t });
  }
  let used = 0, rest = 0;
  for (const c of cands) {
    if (rest >= cfg.top_k) break;
    if (picked.has(c.id)) continue;
    const t = take(c);
    if (!t) continue;
    // A note that doesn't fit is skipped, not the end: a shorter one may still fit.
    if (used + approxTokens(t) > cfg.token_budget) continue;
    used += approxTokens(t);
    rest += 1;
    fired.push({ ...c, text: t });
  }
  for (const c of cands) {
    const m = (st.nodes[c.id] ||= { charge: 0 });
    m.charge = Math.max(m.charge, c.charge);
    if (fired.some((f) => f.id === c.id)) { m.injected = st.turn; m.peak = c.charge; }
  }
  if (remember) brain.saveState(st);
  return { signal, fired, still, seeds: seeds.size };
}

function fmt(c, card) {
  const n = c.n;
  const flight = n.lifecycle === 'provisional' ? `\n    IN FLIGHT on lane ${n.lane} (not live yet)` : '';
  const dep = n.lifecycle === 'deprecated' ? `\n    DEPRECATED${n.pending_removal ? `, removal pending in lane ${n.pending_removal}` : ''}: plan migration` : '';
  const code = codeLine(n, '\n    ');
  const edges = card ? edgeLine(card, n) : '';
  return `- ${n.id} (${n.kind}) ${c.charge.toFixed(2)} ${c.why}\n    ${n.summary || n.title}${n.on_fire ? `\n    now: ${n.on_fire}` : ''}${code}${edges}${flight}${dep}`;
}

export function formatIgnition(res, { header = true } = {}) {
  if (!res.fired.length && !res.still.length) return '';
  const out = [];
  if (header) out.push(`[brain] Neurons fired (signal: ${res.signal}). Look here before searching the codebase; deep dive with \`node brain/neurolane.mjs read <id> --tier digest|full\` or \`pack <id>\`. To change code, extend the files under \`code:\` and follow their layout and naming; create a new file only when none of them is a natural home.`);
  for (const f of res.fired) out.push(f.text);
  if (res.still.length) out.push(`Still active from earlier turns: ${res.still.join(', ')}`);
  return out.join('\n');
}
