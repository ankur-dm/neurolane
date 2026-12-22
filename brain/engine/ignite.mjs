// Self-ignition: signals (prompt text, edited files) fire neurons whose receptors
// match, charge spreads along synapses, and the agent gets a compact notice.
import path from 'node:path';
import { hasEco, loadOwn, edgeLine } from './ecosystem.mjs';
import { isLive, globMatch, approxTokens } from './store.mjs';
import { loadIndex, spread, stemmedLine, lightLine, lightStem, tokens, codeLine, codeOf } from './graph.mjs';
import { loadCodeIndex, hasCodeIndex, buildCodeIndexInBackground } from './codeindex.mjs';
import { codeHits } from './ask.mjs';

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// How telling a receptor is: a term or symbol few neurons share counts for more than one
// many do ("chargeback" beats "order"). Inverse document frequency over the live neurons.
const idf = (n, df) => Math.log(1 + n / Math.max(1, df));

// Asks of a kind (a bug fix, ...) the schema names in ignition.intents: {name: regex}.
export function askIntents(cfg, text) {
  const out = [];
  for (const [name, re] of Object.entries(cfg?.intents || {})) {
    try { if (new RegExp(re, 'i').test(text)) out.push(name); } catch { /* a bad pattern never breaks ignition */ }
  }
  return out;
}

// Words too common in any ask to say what it is about.
const STOP = new Set('a an and any are as at be been but by can could did do does each every for from get give had has have he her him his how i if in into is it its just like make may me more most must my need new no not now of on one only or other our out over per put say she should so some than that the their them then there these they this those to up us use used was way we were what when where which while who why will with would you your'.split(' ').map(lightStem));

// What each live neuron's own text says (title, summary, on_fire, terms), as light stems.
function contentIndex(idx) {
  if (idx.content) return idx.content;
  const docs = new Map(), df = new Map();
  let len = 0;
  for (const n of Object.values(idx.nodes)) {
    if (!isLive(n)) continue;
    const tf = new Map();
    const words = tokens(`${n.title} ${n.title} ${n.summary} ${n.on_fire} ${(n.receptors?.terms || []).join(' ')}`.replace(/([a-z])([A-Z])/g, '$1 $2')).map(lightStem);
    for (const w of words) tf.set(w, (tf.get(w) || 0) + 1);
    for (const w of tf.keys()) df.set(w, (df.get(w) || 0) + 1);
    docs.set(n.id, { tf, len: words.length });
    len += words.length;
  }
  const c = { docs, df, n: docs.size || 1, avg: len / (docs.size || 1) };
  Object.defineProperty(idx, 'content', { value: c, enumerable: false }); // never written to index.json
  return c;
}

// BM25 over the neurons' text: finds the note that talks about what was asked even when the
// ask doesn't use one of its listed terms. Scores are relative to the best note (0..1).
export function contentScores(idx, text) {
  const c = contentIndex(idx), q = new Map(), out = new Map();
  for (const w of tokens(text.replace(/([a-z])([A-Z])/g, '$1 $2')).map(lightStem)) if (w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w)) q.set(w, (q.get(w) || 0) + 1);
  for (const [id, d] of c.docs) {
    let s = 0;
    for (const [w, qf] of q) {
      const tf = d.tf.get(w);
      if (tf) s += Math.log(1 + (c.n - c.df.get(w) + 0.5) / (c.df.get(w) + 0.5)) * (1 + Math.log(qf)) * (tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * d.len / c.avg));
    }
    if (s) out.set(id, s);
  }
  const max = Math.max(0, ...out.values());
  for (const [id, s] of out) out.set(id, s / max);
  return out;
}

// How many different words of the ask a note's text holds.
function sharedWords(idx, text, id) {
  const tf = contentIndex(idx).docs.get(id)?.tf;
  if (!tf) return 0;
  return new Set(tokens(text.replace(/([a-z])([A-Z])/g, '$1 $2')).map(lightStem).filter((w) => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w) && tf.has(w))).size;
}

export function matchSeeds(brain, idx, { text = '', files = [], code = '', signal }) {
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
    const line = stemmedLine(text), light = lightLine(text), content = contentIndex(idx);
    for (const [key, list] of Object.entries(idx.receptors.terms)) {
      if (!line.includes(` ${key} `)) continue;
      for (const [id, w, orig] of list) {
        // Rarity is how many neurons talk about the term, not how many list it as a trigger.
        const key1 = lightLine(orig || key), words = key1.trim().split(' ');
        const rare = idf(total, Math.min(...words.map((x) => content.df.get(x) || 1)));
        const exact = light.includes(key1);
        bump(id, exact ? w : w * 0.4, `matched "${orig || key}"`, (exact ? w : w * 0.2) * rare);
      }
    }
    for (const [sym, list] of Object.entries(idx.receptors.symbols)) {
      if (!new RegExp(`(^|[^A-Za-z0-9_])${escapeRe(sym)}([^A-Za-z0-9_]|$)`).test(text)) continue;
      const rare = idf(total, list.length);
      for (const [id, w] of list) bump(id, w, `mentions symbol ${sym}`, w * rare);
    }
    // The notes whose text fits the ask best fire even when no listed term matched.
    // The score is relative to the best note, so an ask with nothing to go by ("work through the
    // list") still has a best one: a single word in common is no fit.
    for (const [id, s] of [...contentScores(idx, text)].sort((x, y) => y[1] - x[1]).slice(0, 5)) if (!seeds.has(id) && s >= 0.6 && sharedWords(idx, text, id) >= 2) bump(id, 0.5, 'its text fits the ask', 0);
    // A neuron pinned to an ask's intent (e.g. the bug-fix rule on every bug ask) always fires.
    const intents = askIntents(brain.schema.ignition, text);
    if (intents.length) {
      for (const [id, n] of Object.entries(idx.nodes)) {
        const hit = (n.pin_on || []).find((x) => intents.includes(x));
        if (hit) { bump(id, 1, `pinned to ${hit} asks`, idf(total, 1)); if (seeds.has(id)) seeds.get(id).pinned = true; }
      }
    }
  }
  // Code being written fires the rules that name what it uses: "let people save drafts" never
  // says "new table", but the CREATE TABLE or entity class the agent writes does. Rules only: every note's symbols
  // would fire on almost any edit.
  if (code) {
    for (const [sym, list] of Object.entries(idx.receptors.symbols)) {
      const rules = list.filter(([id]) => idx.nodes[id]?.kind === 'concept');
      if (!rules.length || !new RegExp(`(^|[^A-Za-z0-9_])${escapeRe(sym)}([^A-Za-z0-9_]|$)`).test(code)) continue;
      for (const [id, w] of rules) bump(id, w, `the new code uses ${sym}`, w * idf(total, list.length));
    }
  }
  for (const f of files) {
    const rel = path.isAbsolute(f) ? path.relative(brain.root, f) : f;
    for (const [glob, id, w] of idx.receptors.paths) if (globMatch(glob, rel)) bump(id, w, `file ${rel} matches ${glob}`, w * idf(total, 1));
  }
  return seeds;
}

// brief: the agent is already in the code. Rules still come in full, other notes as two lines.
export function ignite(brain, { text = '', files = [], code = '', signal, remember = true, brief = false, idx } = {}) {
  idx ||= loadIndex(brain);
  const cfg = brain.schema.ignition;
  signal ||= files.length && !text ? 'code-change' : 'product-change';
  const seeds = matchSeeds(brain, idx, { text, files, code, signal });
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
  // What the neuron's own text says about the ask counts as much as its listed triggers.
  const own = [...seeds.values()].filter((s) => !s.pinned).map((s) => s.score || 0);
  const maxScore = Math.max(0, ...own) || 1;
  const about = text ? contentScores(idx, text) : new Map();
  for (const c of cands) {
    const s = seeds.get(c.id);
    c.rank = c.charge + Math.min(1, (s?.score || 0) / maxScore) + (cfg.content_weight ?? 3) * (about.get(c.id) || 0) + (s?.pinned ? 10 : 0);
  }
  cands.sort((a, b) => b.rank - a.rank || b.charge - a.charge || (b.seed - a.seed));

  const fired = [];
  const still = [];
  let card;
  try { card = hasEco(brain) ? loadOwn(brain) : null; } catch { card = null; }
  // For a question or request, the exact lines in each full note's code that fit it best, so the
  // agent opens the function instead of grepping the folder. Never breaks ignition.
  let codeIdx = null, atShown = 0;
  const lineOf = new Map();
  const at = (c) => {
    // The best note only: more lines cost context on every prompt for little gain.
    if (!text || brief || !(cfg.code_lines ?? 2) || atShown >= (cfg.code_notes ?? 1)) return '';
    try {
      // The first build of a big repo's index takes seconds: never in a prompt's path. It is built
      // in the background, and the lines appear from the next prompt on.
      if (!codeIdx && !hasCodeIndex(brain)) { buildCodeIndexInBackground(brain); return ''; }
      codeIdx ||= loadCodeIndex(brain, { quick: true });
      const hits = codeHits(brain, idx, codeIdx, text, c.id, cfg.code_lines ?? 2);
      if (hits.length) atShown += 1;
      const line = hits.length ? `\n    at: ${hits.map((s) => `${s.file}:${s.line} ${s.name}`).join(', ')}` : '';
      lineOf.set(c.id, line);
      return line;
    } catch { return ''; }
  };
  const take = (c) => {
    const mem = st.nodes[c.id];
    const recent = mem && mem.injected != null && st.turn - mem.injected <= cfg.refractory_turns && c.charge <= (mem.peak ?? 0) + 0.1;
    if (recent) { still.push(c.id); return null; }
    return fmt(c, card, at);
  };
  // Rules (concept neurons) get their own slots and budget, so notes about screens and code
  // never crowd them out.
  const slots = cfg.concept_slots ?? 3;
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
  // The next best rules as one line each: what they apply to, for the agent to judge. A line is not
  // the rule, so it doesn't count as shown.
  const lines = [];
  if (!brief) for (const c of cands) {
    if (lines.length >= (cfg.rule_lines ?? 4)) break;
    if (c.n.kind !== 'concept' || picked.has(c.id)) continue;
    picked.add(c.id);
    lines.push({ ...c, line: true, text: fmtLine(c) });
  }
  let used = 0, rest = 0, full = 0;
  for (const c of cands) {
    if (rest >= (brief ? cfg.brief_notes ?? 2 : cfg.top_k)) break;
    if (picked.has(c.id) || !brief && c.n.kind === 'concept') continue;
    let t = take(c);
    if (!t) continue;
    // The best note that has more to say than its one line comes in full, the rest as that line.
    if (brief || full >= (cfg.full_notes ?? 1) || !c.n.on_fire) t = `${fmtShort(c)}${brief ? '' : lineOf.get(c.id) || ''}${card && !brief ? edgeLine(card, c.n) : ''}`; else full += 1;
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
  // Which notes the agent has seen, and when: the finish check stays quiet about those.
  if (remember) {
    st.shown ||= {};
    for (const f of fired) st.shown[f.id] = Date.now();
    brain.saveState(st);
  }
  return { signal, fired: [...fired, ...lines], still, seeds: seeds.size };
}

function fmt(c, card, at = () => '') {
  const n = c.n;
  const flight = n.lifecycle === 'provisional' ? `\n    IN FLIGHT on lane ${n.lane} (not live yet)` : '';
  const dep = n.lifecycle === 'deprecated' ? `\n    DEPRECATED${n.pending_removal ? `, removal pending in lane ${n.pending_removal}` : ''}: plan migration` : '';
  const code = codeLine(n, '\n    ');
  const edges = card ? edgeLine(card, n) : '';
  return `- ${n.id} (${n.kind}) ${c.charge.toFixed(2)} ${c.why}${n.kind === 'concept' && n.on_fire ? '' : `\n    ${n.summary || n.title}`}${n.on_fire ? `\n    now: ${n.on_fire}` : ''}${code}${at(c)}${edges}${flight}${dep}`;
}

// A rule that may apply: its id and when it does, cut to what fits one line.
function fmtLine(c) {
  const sum = String(c.n.summary || c.n.title).replace(/^applies (?:when|to|whenever|if)\s+/i, '');
  return `- ${c.id}: ${sum.length > 100 ? `${sum.slice(0, 97)}...` : sum}`;
}

// One line: what it is and where its code starts.
export function fmtShort(c) {
  const n = c.n, sum = String(n.summary || n.title).split(/(?<=[.;])\s/)[0];
  const code = codeOf(n, 2).filter((x) => !/^\+\d+ more$/.test(x));
  return `- ${n.id} (${n.kind}): ${sum.length > 170 ? `${sum.slice(0, 167)}...` : sum}${code.length ? ` [${code.join(', ')}]` : ''}${n.lifecycle === 'provisional' ? ` IN FLIGHT on lane ${n.lane}` : ''}${n.lifecycle === 'deprecated' ? ` DEPRECATED${n.pending_removal ? `, removal pending in lane ${n.pending_removal}` : ''}` : ''}`;
}

export function formatIgnition(res, { header = true } = {}) {
  if (!res.fired.length && !res.still.length) return '';
  const out = [];
  if (header) out.push(`[brain] Neurons fired (signal: ${res.signal}). Open their \`code:\` files before you search. For a change, follow the notes marked (concept) and extend the files under \`code:\` instead of adding new ones.`);
  for (const f of res.fired) if (!f.line) out.push(f.text);
  const lines = res.fired.filter((f) => f.line);
  if (lines.length) out.push(`Other rules, and when they apply (\`read <id>\` if one does):`, ...lines.map((f) => f.text));
  if (res.still.length) out.push(`Still active from earlier turns: ${res.still.join(', ')}`);
  return out.join('\n');
}
