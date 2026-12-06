// The ecosystem registry: one shared folder where every service publishes its card, so
// thousands of services can find each other by signature without copying each other's
// contracts. Each fact has one owner: a socket's contract lives only in its provider's
// card; a plug keeps its signature, the version range it accepts and only the fields it
// uses. The registry stores one card per service plus an index that points at them.
//
//   <registry>/
//     index.json                       services (link, commit, fingerprint, tier, signatures) + signature -> owners
//     links/<service>.json             a phonebook entry: repo, ref, commit, fingerprint. No contract.
//     cards/<service>.json             a stored card, only for a service with no reachable repo
//     inflight/<service>__<lane>.json  a link (or card) from an open lane, not merged yet
//     notices/<service>.jsonl          changes that reached this service's plugs, appended
//
// A link is resolved on demand (links.mjs): the card is read from the service's own repo at
// that commit and cached by commit, so the registry never holds a second copy of it.
// Alpha: the registry is a local folder (a shared git repo checkout or a mounted drive).
import fs from 'node:fs';
import path from 'node:path';
import { UserError, today } from './store.mjs';
import { resolveLink } from './links.mjs';
import {
  ECO_FORMAT, loadOwn, loadCard, exportCard, fingerprint, join, svc, plugSig, socketSig, sigKind, normSig,
  chained, bumpHint, isExternal,
} from './ecosystem.mjs';

const asList = (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : String(v).split(',').map((s) => s.trim()).filter(Boolean));
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, o) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, `${JSON.stringify(o, null, 2)}\n`); };
const safeName = (s) => String(s).replace(/[^\w.-]+/g, '_');

// --registry flag, then NEUROLANE_REGISTRY, then service.yaml's registry: (relative to the repo root).
export function registryDir(brain, flag, { need = true } = {}) {
  let loc = flag && flag !== true ? flag : process.env.NEUROLANE_REGISTRY;
  if (!loc) { try { loc = loadOwn(brain).registry; } catch { /* no ecosystem */ } }
  if (!loc) {
    if (need) throw new UserError('No registry: pass --registry <folder>, set NEUROLANE_REGISTRY, or add registry: <folder> to brain/ecosystem/service.yaml.');
    return null;
  }
  return path.resolve(brain.root, loc);
}

export const readIndex = (reg) => readJson(path.join(reg, 'index.json'), { format: ECO_FORMAT, services: {}, signatures: {} });
const cardFile = (reg, name) => path.join(reg, 'cards', `${safeName(name)}.json`);
const linkFile = (reg, name) => path.join(reg, 'links', `${safeName(name)}.json`);

// A link entry becomes a card by reading the service's repo at the linked commit (cached).
function cardOfLink(e) {
  const r = resolveLink({ repo: e.repo, pin: e.commit });
  if (!r.dir) return null;
  const c = loadCard(r.dir);
  return { ...c, fingerprint: c.fingerprint || fingerprint(c), link: e.repo, commit: r.commit, inferred: r.status === 'inferred' || c.inferred || undefined };
}

export function registryCard(reg, name) {
  if (fs.existsSync(linkFile(reg, name))) return cardOfLink(readJson(linkFile(reg, name), {}));
  return fs.existsSync(cardFile(reg, name)) ? loadCard(cardFile(reg, name)) : null;
}

export function registryNames(reg) {
  const names = new Set();
  for (const sub of ['links', 'cards']) {
    const d = path.join(reg, sub);
    if (fs.existsSync(d)) for (const f of fs.readdirSync(d).filter((x) => x.endsWith('.json'))) names.add(readJson(path.join(d, f), {}).service || f.replace(/\.json$/, ''));
  }
  return [...names].sort();
}

export const registryCards = (reg) => registryNames(reg).map((n) => registryCard(reg, n)).filter(Boolean);

export function inflightCards(reg) {
  const d = path.join(reg, 'inflight');
  if (!fs.existsSync(d)) return [];
  return fs.readdirSync(d).filter((f) => f.endsWith('.json')).sort().map((f) => {
    const x = { file: path.join(d, f), ...readJson(path.join(d, f), {}) };
    if (!x.card && x.repo && x.commit) x.card = cardOfLink(x);
    return x;
  }).filter((x) => x.card);
}

// This service's link, when its ecosystem is committed and pushed: then the registry stores
// where to read it, not what it says.
function ownLink(brain, own) {
  const repo = (own.repo && /^(https?:|git@|ssh:|file:|github\.com|gitlab\.com|bitbucket\.org)/.test(own.repo) ? own.repo : null) || brain.git(['remote', 'get-url', 'origin']);
  if (!repo) return { why: 'no repo: in service.yaml and no origin remote' };
  const dirty = brain.git(['status', '--porcelain', '--', path.relative(brain.root, ecoDir_(brain))]).split('\n').filter((l) => l && !l.endsWith('card.json'));
  if (dirty.length) return { why: 'brain/ecosystem has uncommitted changes' };
  if (!brain.git(['branch', '-r', '--contains', 'HEAD'])) return { why: 'this commit is not pushed' };
  return { repo, commit: brain.git(['rev-parse', 'HEAD']), ref: brain.branch() };
}
const ecoDir_ = (brain) => process.env.NEUROLANE_ECO_DIR || path.join(brain.dir, 'ecosystem');

// The index points at cards and never copies a contract: per service its signatures, per
// signature who offers (sockets) and who uses (plugs) it. Rebuilt from the cards each publish.
export function buildRegistryIndex(reg) {
  const idx = { format: ECO_FORMAT, generated: today(), services: {}, signatures: {} };
  const at = (sig) => idx.signatures[sig] || (idx.signatures[sig] = { sockets: [], plugs: [] });
  for (const c of registryCards(reg)) {
    const socks = (c.sockets || []).map((s) => socketSig(c, s));
    const plugs = (c.plugs || []).filter((p) => !isExternal(p)).map((p) => plugSig(c, p));
    idx.services[svc(c)] = { link: c.link, commit: c.commit, stored: c.link ? 'link' : 'copy', fingerprint: c.fingerprint, tier: c.tier, sockets: socks, plugs };
    (c.sockets || []).forEach((s, i) => at(socks[i]).sockets.push(`${svc(c)}/${s.id}${s.contract?.version ? `@${s.contract.version}` : ''}`));
    (c.plugs || []).filter((p) => !isExternal(p)).forEach((p, i) => at(plugs[i]).plugs.push(`${svc(c)}/${p.id}${p.expects ? ` ${p.expects}` : ''}`));
  }
  writeJson(path.join(reg, 'index.json'), idx);
  return idx;
}

// Publish this service. When its ecosystem is committed and pushed, the registry stores only
// a link (repo, commit); otherwise a copy of the card, and says why. From an open lane the
// entry goes to inflight/ (others see what is coming without it replacing what runs). An
// unchanged fingerprint writes nothing. Clients whose connection changes get a notice.
export function publish(brain, reg, { lane, copy = false } = {}) {
  const { card } = exportCard(brain);
  const name = svc(card);
  if (!card.service) throw new UserError('service.yaml has no service name.');
  const link = copy ? { why: '--copy' } : ownLink(brain, card);
  const entry = link.repo ? { service: name, repo: link.repo, ref: link.ref, commit: link.commit, fingerprint: card.fingerprint, tier: card.tier, published: today() } : null;
  if (lane) {
    const f = path.join(reg, 'inflight', `${safeName(name)}__${safeName(lane.name)}.json`);
    const prev = readJson(f, null);
    if ((prev?.fingerprint || prev?.card?.fingerprint) === card.fingerprint) return { mode: 'inflight', unchanged: true, file: f, notices: [] };
    const head = { service: name, lane: lane.name, branch: lane.branch, asks: (lane.asks || []).slice(-3), updated: today() };
    writeJson(f, entry ? { ...head, repo: entry.repo, commit: entry.commit, fingerprint: card.fingerprint } : { ...head, card });
    return { mode: 'inflight', file: f, notices: [], stored: entry ? 'link' : 'copy', why: link.why };
  }
  const prev = registryCard(reg, name);
  // Lanes that closed since their in-flight entry was written are gone: prune them.
  const open = new Set(brain.listLanes().filter((l) => l && l.status === 'open').map((l) => safeName(l.name)));
  const pruned = [];
  const d = path.join(reg, 'inflight');
  if (fs.existsSync(d)) for (const fn of fs.readdirSync(d)) { const x = readJson(path.join(d, fn), {}); if (x.service === name && !open.has(safeName(x.lane))) { fs.rmSync(path.join(d, fn)); pruned.push(x.lane); } }
  const f = entry ? linkFile(reg, name) : cardFile(reg, name);
  if (prev?.fingerprint === card.fingerprint && fs.existsSync(f)) return { mode: entry ? 'link' : 'card', unchanged: true, file: f, notices: [], pruned };
  if (entry) { writeJson(f, entry); fs.rmSync(cardFile(reg, name), { force: true }); } else { writeJson(f, card); fs.rmSync(linkFile(reg, name), { force: true }); }
  buildRegistryIndex(reg);
  const next = registryCard(reg, name) || card;
  const notices = prev ? noticesFor(reg, prev, next) : [];
  fs.mkdirSync(path.join(reg, 'notices'), { recursive: true });
  for (const n of notices) fs.appendFileSync(path.join(reg, 'notices', `${safeName(n.to)}.jsonl`), `${JSON.stringify(n)}\n`);
  return { mode: entry ? 'link' : 'card', file: f, notices, pruned, why: link.why };
}

// Who must hear about a change: only services with a plug into a socket that changed.
// They get a notice when their connection's verdict changes, when it disappears, or when
// the socket's version moves (so they can widen their range on purpose).
export function noticesFor(reg, prev, next) {
  const idx = readIndex(reg);
  const sigs = new Set([...(prev.sockets || []).map((s) => socketSig(prev, s)), ...(next.sockets || []).map((s) => socketSig(next, s))]);
  const clients = new Set();
  for (const s of sigs) for (const p of idx.signatures[s]?.plugs || []) clients.add(p.split('/')[0]);
  clients.delete(svc(next));
  const others = [...clients].map((n) => registryCard(reg, n)).filter(Boolean);
  const before = new Map(join([prev, ...others]).pairs.filter((p) => p.to === prev || svc(p.to) === svc(prev)).map((p) => [p.id, p]));
  const after = new Map(join([next, ...others]).pairs.filter((p) => svc(p.to) === svc(next)).map((p) => [p.id, p]));
  const out = [];
  const base = { at: today(), from: svc(next), commit: next.commit };
  for (const [id, a] of after) {
    const b = before.get(id);
    const pv = b?.socket.contract?.version, nv = a.socket.contract?.version;
    if (b && b.verdict === a.verdict && pv === nv) continue;
    const why = a.problems.filter((x) => x.kind !== 'note').map((x) => x.text);
    out.push({ ...base, to: svc(a.from), conn: id, socket: a.socket.id, before: b?.verdict || 'none', after: a.verdict, version: pv !== nv ? `${pv || '?'} -> ${nv || '?'}` : undefined,
      hint: b && pv !== nv ? bumpHint(b.socket, a.socket) : undefined, text: why.join('; ') || undefined });
  }
  for (const [id, b] of before) if (!after.has(id)) out.push({ ...base, to: svc(b.from), conn: id, socket: b.socket.id, before: b.verdict, after: 'dangling', text: `socket ${b.socket.id} (${b.sig}) is gone or changed signature` });
  return out;
}

// Unseen notices for this service, plus in-flight lanes elsewhere that would change one of
// its connections. --seen marks the notices read (state lives in brain/.state).
export function changes(brain, reg, { markSeen = false, own = loadOwn(brain) } = {}) {
  const f = path.join(reg, 'notices', `${safeName(svc(own))}.jsonl`);
  const lines = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean) : [];
  const stateFile = path.join(brain.stateDir, 'eco-notices.json');
  const seen = readJson(stateFile, {})[reg] || 0;
  const fresh = lines.slice(seen).map((l) => JSON.parse(l));
  if (markSeen) { const st = readJson(stateFile, {}); st[reg] = lines.length; writeJson(stateFile, st); }
  const inflight = [];
  const mine = new Set((own.plugs || []).map((p) => plugSig(own, p)));
  for (const x of inflightCards(reg)) {
    if (x.service === svc(own)) continue;
    if (!(x.card.sockets || []).some((s) => mine.has(socketSig(x.card, s)))) continue;
    const pub = registryCard(reg, x.service);
    const now = new Map((pub ? join([own, pub]).pairs : []).filter((p) => p.from === own).map((p) => [p.id, p.verdict]));
    for (const p of join([own, x.card]).pairs.filter((q) => q.from === own)) {
      const was = now.get(p.id) || 'none';
      const pv = pub?.sockets?.find((s) => s.id === p.socket.id)?.contract?.version, nv = p.socket.contract?.version;
      if (was !== p.verdict || pv !== nv) inflight.push({ conn: p.id, lane: x.lane, branch: x.branch, before: was, after: p.verdict, version: pv !== nv ? `${pv || '?'} -> ${nv || '?'}` : undefined, text: p.problems.filter((q) => q.kind !== 'note').map((q) => q.text).join('; ') });
    }
  }
  return { notices: fresh, inflight, total: lines.length };
}

export function formatChanges(c) {
  const out = [];
  if (c.notices.length) {
    out.push(`Published upstream changes (${c.notices.length} new):`);
    for (const n of c.notices) out.push(`  - ${n.conn}: ${n.before} -> ${n.after}${n.version ? `, version ${n.version}` : ''}${n.text ? `: ${n.text}` : ''}${n.hint ? ` (${n.hint})` : ''}`);
  }
  if (c.inflight.length) {
    out.push(`In flight (open lanes, not merged yet):`);
    for (const n of c.inflight) out.push(`  - ${n.conn}: lane ${n.lane}${n.branch ? ` (${n.branch})` : ''} would make it ${n.after} (now ${n.before})${n.version ? `, version ${n.version}` : ''}${n.text ? `: ${n.text}` : ''}`);
  }
  if (!out.length) return 'No upstream changes reach this service.';
  if (c.notices.length) out.push('Mark them read: neurolane eco changes --seen');
  return out.join('\n');
}

// One line for the prompt hook, only when something new arrived. Costs nothing otherwise.
export function changesPointer(brain) {
  const reg = registryDir(brain, undefined, { need: false });
  if (!reg || !fs.existsSync(reg)) return '';
  const own = loadOwn(brain);
  const f = path.join(reg, 'notices', `${safeName(svc(own))}.jsonl`);
  if (!fs.existsSync(f)) return '';
  const n = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).length - (readJson(path.join(brain.stateDir, 'eco-notices.json'), {})[reg] || 0);
  return n > 0 ? `[eco] ${n} upstream change(s) reached this service's plugs since you last looked: neurolane eco changes` : '';
}

// ---------- neighbourhood: load only what is k hops away ----------

// Breadth-first over the index (no card is read until it is in range): a service's
// neighbours are the owners of sockets its plugs match and the users of its sockets.
export function neighbourhood(reg, own, hops = 1) {
  const idx = readIndex(reg);
  const sigsOf = (name) => (name === svc(own)
    ? { sockets: (own.sockets || []).map((s) => socketSig(own, s)), plugs: (own.plugs || []).filter((p) => !isExternal(p)).map((p) => plugSig(own, p)) }
    : idx.services[name] || { sockets: [], plugs: [] });
  const dist = new Map([[svc(own), 0]]);
  let frontier = [svc(own)];
  for (let h = 1; h <= hops && frontier.length; h++) {
    const next = [];
    for (const name of frontier) {
      const s = sigsOf(name);
      const owners = [...s.plugs.flatMap((sig) => idx.signatures[sig]?.sockets || []), ...s.sockets.flatMap((sig) => idx.signatures[sig]?.plugs || [])].map((x) => x.split('/')[0]);
      for (const o of owners) if (!dist.has(o)) { dist.set(o, h); next.push(o); }
    }
    frontier = next;
  }
  return dist;
}

// The cards for a join: this service live from its folder, the rest from the registry,
// limited to the neighbourhood when hops is given.
export function registryCardsFor(reg, own, hops) {
  const names = hops === undefined ? null : neighbourhood(reg, own, hops);
  const rest = (names ? [...names.keys()].map((n) => (n === svc(own) ? null : registryCard(reg, n))) : registryCards(reg)).filter((c) => c && svc(c) !== svc(own));
  return [own, ...rest];
}

export function formatNeighbourhood(reg, own, hops, budget = 2000) {
  const dist = neighbourhood(reg, own, hops);
  const idx = readIndex(reg);
  const byHop = new Map();
  for (const [n, h] of dist) if (h) byHop.set(h, [...(byHop.get(h) || []), n]);
  const out = [`[eco] ${svc(own)}: ${dist.size - 1} service(s) within ${hops} hop(s) of ${Object.keys(idx.services).length} in the registry`];
  let used = out[0].length;
  for (const [h, names] of [...byHop].sort((a, b) => a[0] - b[0])) {
    const line = `  hop ${h}: ${names.sort().map((n) => `${n}${idx.services[n]?.tier ? ` (${idx.services[n].tier})` : ''}`).join(', ')}`;
    if (used + line.length > budget * 4) { out.push(`  hop ${h}+: ${names.length} more (raise --budget or lower --hops)`); break; }
    out.push(line); used += line.length;
  }
  out.push(`Join them: neurolane eco join --registry ${path.relative(process.cwd(), reg) || '.'} --hops ${hops}`);
  return out.join('\n');
}

// ---------- cascade: how far a change travels upstream ----------

// A change to one socket reaches its clients at full charge. It travels further only through
// a client's own sockets whose handler calls that plug: at full charge when the plug passes
// the data through (passthrough: true) and at `decay` otherwise. For kind "latency" every
// synchronous hop carries it (failures and slowness surface upstream) and async hops stop it.
// Charge is the strongest route (max-product, like a shortest path); routes counts how many
// affected callers reach a node (diamonds); cycles are reported, never followed twice.
export function cascade(cards, service, socketId, { kind = 'contract', decay = 0.5, threshold = 0.2, hops = 8 } = {}) {
  const j = join(cards);
  const card = cards.find((c) => svc(c) === service);
  if (!card) throw new UserError(`${service} is not loaded.`);
  const socket = (card.sockets || []).find((s) => s.id === socketId);
  if (!socket) throw new UserError(`${service} has no socket ${socketId}.`);
  const key = (c, s) => (s ? `${svc(c)}/${s.id}` : svc(c));
  const into = (c, s) => j.pairs.filter((p) => p.to === c && p.socket === s);
  const nodes = new Map([[key(card, socket), { card, socket, charge: 1, hop: 0, via: [], routes: 0 }]]);
  const edges = [];
  const queue = [key(card, socket)];
  while (queue.length) {
    queue.sort((a, b) => nodes.get(b).charge - nodes.get(a).charge);
    const k = queue.shift();
    const n = nodes.get(k);
    if (n.done || !n.socket || n.hop >= hops) { n.done = true; continue; }
    n.done = true;
    for (const p of into(n.card, n.socket)) {
      const async = ['event', 'queue', 'cron', 'webhook'].includes(sigKind(p.plug.signature));
      if (kind === 'latency' && async) continue;
      const callers = (p.from.sockets || []).filter((s) => chained(s, p.plug));
      const targets = callers.length ? callers.map((s) => [p.from, s, kind === 'contract' && (p.plug.passthrough === true || s.passthrough === true) ? 1 : decay]) : [[p.from, null, 1]];
      for (const [c, s, factor] of targets) {
        // The client itself takes the change at the charge that reached the socket; the
        // factor applies to the callers of the client's own sockets.
        const charge = n.charge * (s ? factor : 1);
        const t = key(c, s);
        edges.push([k, t]);
        if (charge < threshold) continue;
        const m = nodes.get(t);
        if (!m) { nodes.set(t, { card: c, socket: s, charge, hop: n.hop + 1, via: [p.id], routes: 1 }); queue.push(t); continue; }
        m.routes++;
        m.via.push(p.id);
        if (!m.done && charge > m.charge) { m.charge = charge; m.hop = n.hop + 1; }
      }
    }
  }
  // Cycles: strongly connected components of the explored graph (Tarjan).
  const adj = new Map();
  for (const [a, b] of edges) adj.set(a, [...(adj.get(a) || []), b]);
  const cycles = scc([...new Set(edges.flat())], adj).filter((g) => g.length > 1 || (adj.get(g[0]) || []).includes(g[0]));
  const affected = [...nodes.entries()].filter(([k]) => k !== key(card, socket)).map(([k, n]) => ({ key: k, service: svc(n.card), tier: n.card.tier, charge: n.charge, hop: n.hop, routes: n.routes, entry: !n.socket }));
  return { from: key(card, socket), kind, decay, threshold, affected, cycles };
}

function scc(vertices, adj) {
  let i = 0; const idx = new Map(), low = new Map(), on = new Set(), stack = [], out = [];
  const visit = (v) => {
    idx.set(v, i); low.set(v, i); i++; stack.push(v); on.add(v);
    for (const w of adj.get(v) || []) {
      if (!idx.has(w)) { visit(w); low.set(v, Math.min(low.get(v), low.get(w))); } else if (on.has(w)) low.set(v, Math.min(low.get(v), idx.get(w)));
    }
    if (low.get(v) === idx.get(v)) { const g = []; let w; do { w = stack.pop(); on.delete(w); g.push(w); } while (w !== v); out.push(g); }
  };
  for (const v of vertices) if (!idx.has(v)) visit(v);
  return out;
}

export function formatCascade(r, { hub = 10 } = {}) {
  const out = [`Cascade from ${r.from} (${r.kind} change, decay ${r.decay}, threshold ${r.threshold}): ${new Set(r.affected.map((a) => a.service)).size} service(s) reached`];
  if (!r.affected.length) out.push('  No loaded service plugs into it.');
  const tiered = r.affected.some((a) => a.tier);
  const groups = new Map();
  for (const a of r.affected) { const g = tiered ? `tier ${a.tier || '(none)'}` : `hop ${a.hop}`; groups.set(g, [...(groups.get(g) || []), a]); }
  const order = [...groups.keys()].sort((a, b) => Math.min(...groups.get(a).map((x) => x.hop)) - Math.min(...groups.get(b).map((x) => x.hop)));
  for (const g of order) {
    const items = groups.get(g).sort((a, b) => b.charge - a.charge || a.key.localeCompare(b.key));
    const show = items.length > hub ? items.slice(0, 5) : items;
    const fmt = (a) => `${a.key}${a.entry ? ' (client)' : ''} ${a.charge.toFixed(2)}${tiered ? ` hop ${a.hop}` : ''}${a.routes > 1 ? ` via ${a.routes} routes` : ''}`;
    out.push(`  ${g}: ${show.map(fmt).join(', ')}${items.length > show.length ? `, +${items.length - show.length} more (hub: summarised)` : ''}`);
  }
  const diamonds = r.affected.filter((a) => a.routes > 1);
  if (diamonds.length) out.push(`Diamonds: ${diamonds.map((a) => `${a.key} (${a.routes} routes)`).join(', ')}: one change arrives more than once, so test it once per route.`);
  for (const c of r.cycles) out.push(`Cycle: ${c.join(' <-> ')}: a change can come back around; break it or version both ends together.`);
  return out.join('\n');
}

// ---------- observed vs declared ----------

// Traffic data (gateway logs, OTel service graph, a mesh export) checked against the cards.
// Lines: "client server METHOD /path [count]", or a JSON array of {client, server, method, path, count}.
export function readObserved(file) {
  const text = fs.readFileSync(file, 'utf8');
  if (/^\s*\[/.test(text)) return JSON.parse(text).map((o) => ({ client: o.client, server: o.server, method: o.method, path: o.path, count: Number(o.count) || 1 }));
  return text.split('\n').map((l) => l.replace(/#.*/, '').trim()).filter(Boolean).map((l) => {
    const [client, server, method, p, count] = l.split(/\s+/);
    return { client, server, method, path: p, count: Number(count) || 1 };
  });
}

const segMatch = (tpl, concrete) => {
  const a = tpl.split(' '), b = concrete.split(' ');
  if (a.length !== b.length || a[0] !== b[0] || a[1] !== b[1]) return false;
  const pa = a[2].split('/'), pb = b[2].split('/');
  return pa.length === pb.length && pa.every((s, i) => s === '{}' || s === pb[i]);
};

export function observed(cards, obs) {
  const by = new Map(cards.map((c) => [svc(c), c]));
  const seenUndeclared = [], unknown = [], seenConn = new Set();
  for (const o of obs) {
    const sig = normSig(`http ${o.method} ${o.path}`);
    const server = by.get(o.server), client = by.get(o.client);
    if (!server) { unknown.push({ ...o, why: `${o.server} has no card` }); continue; }
    const socket = (server.sockets || []).find((s) => segMatch(socketSig(server, s), sig));
    if (!socket) { seenUndeclared.push({ ...o, why: `${o.server} declares no socket for ${o.method} ${o.path}` }); continue; }
    if (!client) { unknown.push({ ...o, why: `caller ${o.client} has no card (socket ${socket.id})` }); continue; }
    const plug = (client.plugs || []).find((p) => plugSig(client, p) === socketSig(server, socket) || segMatch(plugSig(client, p), sig));
    if (!plug) { seenUndeclared.push({ ...o, why: `${o.client} calls ${o.server}/${socket.id} but declares no plug for it` }); continue; }
    seenConn.add(`${o.client}/${plug.id} -> ${o.server}/${socket.id}`);
  }
  const servers = new Set(obs.map((o) => o.server));
  const declaredUnseen = join(cards).pairs.filter((p) => servers.has(svc(p.to)) && sigKind(p.sig) === 'http' && !seenConn.has(p.id)).map((p) => p.id);
  return { seenUndeclared, declaredUnseen, unknown, matched: seenConn.size };
}

export function formatObserved(r) {
  const out = [`Observed traffic matched ${r.matched} declared connection(s).`];
  if (r.seenUndeclared.length) out.push(`Seen but not declared (${r.seenUndeclared.length}): add the socket or plug, or find who calls it:`, ...r.seenUndeclared.map((o) => `  - ${o.why} (${o.count} call(s))`));
  if (r.declaredUnseen.length) out.push(`Declared but not seen (${r.declaredUnseen.length}): dead code, a rare path, or traffic the sample missed:`, ...r.declaredUnseen.map((id) => `  - ${id}`));
  if (r.unknown.length) out.push(`Unknown services (${r.unknown.length}): no card to check against:`, ...r.unknown.map((o) => `  - ${o.why} (${o.client} -> ${o.server} ${o.method} ${o.path})`));
  return out.join('\n');
}

// ---------- dependents: who calls this service ----------

// A repo knows what it calls, not who calls it. The reverse comes from what is shared: the
// registry's index (every published plug is a subscription), loaded peers, and traffic. Each
// socket's known_clients is checked against them. For callers none of these know, it gives
// search terms to look for in other repos' code (with the person's connectors).
export function dependents(own, { reg, peers = [], obs = [], socketId } = {}) {
  const sockets = (own.sockets || []).filter((s) => !socketId || s.id === socketId);
  if (socketId && !sockets.length) throw new UserError(`No socket ${socketId}.`);
  const idx = reg ? readIndex(reg) : null;
  const clients = new Map(peers.filter((c) => svc(c) !== svc(own)).map((c) => [svc(c), c]));
  if (idx) for (const s of sockets) for (const p of idx.signatures[socketSig(own, s)]?.plugs || []) {
    const n = p.split('/')[0];
    if (n !== svc(own) && !clients.has(n)) { const c = registryCard(reg, n); if (c) clients.set(n, c); }
  }
  const j = join([own, ...clients.values()]);
  return sockets.map((s) => {
    const sig = socketSig(own, s);
    const conns = j.pairs.filter((p) => p.to === own && p.socket === s);
    const declared = new Set(conns.map((p) => svc(p.from)));
    const seen = obs.filter((o) => o.server === svc(own) && segMatch(sig, normSig(`http ${o.method} ${o.path}`)));
    const observedBy = [...new Set(seen.map((o) => o.client))];
    const confirmed = new Set([...declared, ...observedBy]);
    const listed = asList(s.known_clients);
    return {
      socket: s, sig, conns, observedOnly: observedBy.filter((c) => !declared.has(c)),
      stale: confirmed.size || idx || obs.length ? listed.filter((c) => !confirmed.has(c)) : [],
      missing: [...confirmed].filter((c) => !listed.includes(c)), search: searchTerms(sig),
    };
  });
}

// What a client's code would contain: the static part of a path, a topic, an RPC method.
export function searchTerms(sig) {
  const [kind, ...rest] = sig.split(' ');
  if (kind === 'http') {
    const segs = rest[1].split('/').filter(Boolean);
    const stat = segs.slice(0, segs.indexOf('{}') < 0 ? segs.length : segs.indexOf('{}'));
    return [`"/${stat.join('/')}"`].filter((t) => t !== '"/"');
  }
  if (kind === 'grpc') return [rest[0].split('/').pop(), rest[0].split('/')[0]];
  return [rest[rest.length - 1]];
}

export function formatDependents(list) {
  const out = [];
  for (const d of list) {
    out.push(`${d.socket.id} [${d.sig}]: ${d.conns.length + d.observedOnly.length} known dependent(s)`);
    for (const p of d.conns) out.push(`  - ${svc(p.from)}/${p.plug.id}${p.from.inferred ? ' (inferred map)' : ''}${p.from.link ? ` <${p.from.link}>` : ''}: ${p.verdict}`);
    for (const c of d.observedOnly) out.push(`  - ${c}: seen in traffic, declares no plug (map it or ask its owner)`);
    if (d.missing.length) out.push(`  known_clients is missing: ${d.missing.join(', ')}`);
    if (d.stale.length) out.push(`  known_clients not confirmed by the registry, peers or traffic: ${d.stale.join(', ')} (stale, or a client without a published map)`);
    out.push(`  unregistered callers: search other repos' code for ${d.search.join(' or ')} (ask the person which connector or org to search), then add what you confirm with eco peer add <name> <git url>`);
  }
  return out.join('\n') || 'This service has no sockets.';
}
