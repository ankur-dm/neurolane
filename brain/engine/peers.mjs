// Parallel lanes: what other sessions are changing right now, and how it relates to this one.
// Sources: open lanes on other branches (local and pushed refs, read with git, cached by
// commit) and a registry in the git common dir that every lane save writes to, so other
// worktrees on this machine are seen before they commit. Only lanes that relate to this
// change are reported; unrelated ones are dropped so they cost no context.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseYaml, parseFrontmatter } from './yaml.mjs';
import { hash } from './store.mjs';
import { receptorIndex, loadIndex, tokens, stem } from './graph.mjs';

const STOP = new Set(['that', 'this', 'with', 'from', 'into', 'make', 'when', 'what', 'which', 'their', 'there', 'they', 'them',
  'have', 'should', 'would', 'could', 'also', 'only', 'more', 'some', 'each', 'other', 'than', 'then', 'about', 'like', 'want',
  'need', 'needs', 'change', 'changes', 'add', 'adds', 'please', 'can', 'will', 'just', 'so', 'and', 'the', 'for', 'new']);
import { ignite, matchSeeds } from './ignite.mjs';

// ---------- what a lane publishes ----------
// A compact, self-contained view of a lane: its asks, the neurons it adds (with receptors,
// so another checkout can match them), what it updates, links, retires and touches.
export function snapshotLane(brain, lane, getNode = (id) => brain.get(id)) {
  const nodes = (lane.nodes || []).map((id) => {
    const n = getNode(id);
    return n ? { id, kind: n.kind, parent: n.parent, title: n.title, summary: n.summary, receptors: n.receptors } : { id };
  });
  return {
    name: lane.name, branch: lane.branch, status: lane.status, opened: lane.opened,
    ask: lane.ask, asks: lane.asks || [],
    fired: (lane.validation?.fired || []).map((f) => f.id),
    nodes, updates: lane.updates || [], links: lane.links || [],
    removals: (lane.removals || []).map((r) => {
      const n = getNode(r.id);
      return { id: r.id, reason: r.reason || n?.deprecation_reason || '', superseded_by: n?.superseded_by || [] };
    }),
    files: [...new Set([...(lane.files || []), ...(lane.created || [])])],
    connections: lane.connections || [], edges: lane.edges || [],
  };
}

// The registry lives in the git common dir, shared by every worktree of this clone.
export function registryDir(brain) {
  if (brain._registry !== undefined) return brain._registry;
  const common = brain.git(['rev-parse', '--git-common-dir']);
  brain._registry = common ? path.join(path.resolve(brain.root, common), 'neurolane', 'lanes') : null;
  return brain._registry;
}

export function publishLane(brain, lane) {
  const dir = registryDir(brain);
  if (!dir) return;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const snap = { ...snapshotLane(brain, lane), worktree: brain.root, updated: new Date().toISOString() };
    fs.writeFileSync(path.join(dir, `${lane.name}.json`), JSON.stringify(snap, null, 1));
  } catch { /* the registry is best effort */ }
}

// ---------- gathering peers ----------
const staleMs = (brain) => (brain.schema.lanes.stale_after_days || 30) * 864e5;

function fromRegistry(brain) {
  const dir = registryDir(brain);
  if (!dir || !fs.existsSync(dir)) return [];
  const out = [];
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    try {
      const s = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (Date.now() - Date.parse(s.updated) > staleMs(brain)) continue;
      if (s.worktree && !fs.existsSync(s.worktree)) continue;
      out.push({ ...s, source: 'worktree' });
    } catch { /* skip unreadable */ }
  }
  return out;
}

// Read many blobs in one git process: specs are "<sha>:<path>"; missing ones come back null.
function catFiles(brain, specs) {
  if (!specs.length) return [];
  let buf;
  try { buf = execFileSync('git', ['cat-file', '--batch'], { cwd: brain.root, input: `${specs.join('\n')}\n`, maxBuffer: 64 << 20, stdio: ['pipe', 'pipe', 'ignore'] }); }
  catch { return specs.map(() => null); }
  const out = [];
  let i = 0;
  for (let k = 0; k < specs.length; k++) {
    const nl = buf.indexOf(10, i);
    const head = buf.toString('utf8', i, nl).split(' ');
    i = nl + 1;
    if (head[1] !== 'blob') { out.push(null); continue; }
    const size = Number(head[2]);
    out.push(buf.toString('utf8', i, i + size));
    i += size + 1;
  }
  return out;
}

// Each branch is the authority for its own lane: only brain/lanes/<its lane>.yaml on that ref counts.
function fromRefs(brain) {
  const raw = brain.git(['for-each-ref', '--format=%(refname)%09%(objectname)%09%(committerdate:unix)', 'refs/heads', 'refs/remotes']);
  if (!raw) return { peers: [], branches: new Set() };
  const rel = path.relative(brain.root, brain.dir).replace(/\\/g, '/');
  const cacheFile = path.join(brain.stateDir, 'peers-cache.json');
  let cache = {};
  try { cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch { /* fresh */ }
  const refs = [];
  for (const line of raw.split('\n')) {
    const [ref, sha, when] = line.split('\t');
    if (!ref || ref.endsWith('/HEAD')) continue;
    if (Date.now() - Number(when) * 1000 > staleMs(brain)) continue;
    const branch = ref.startsWith('refs/heads/') ? ref.slice(11) : ref.split('/').slice(3).join('/');
    refs.push({ ref, sha, branch, source: ref.startsWith('refs/heads/') ? 'branch' : 'pushed' });
  }
  const todo = refs.filter((r) => !(r.sha in cache));
  const lanes = catFiles(brain, todo.map((r) => `${r.sha}:${rel}/lanes/${brain.laneName(r.branch)}.yaml`));
  const nodeSpecs = [];
  todo.forEach((r, k) => {
    const lane = lanes[k] ? parseYaml(lanes[k]) : null;
    r.lane = lane && lane.status === 'open' && lane.branch === r.branch ? lane : null;
    for (const id of r.lane?.nodes || []) nodeSpecs.push([r, id, `${r.sha}:${rel}/nodes/${id}.md`]);
  });
  const blobs = catFiles(brain, nodeSpecs.map((x) => x[2]));
  const nodesBy = new Map();
  nodeSpecs.forEach(([r, id], k) => {
    if (!blobs[k]) return;
    const { data } = parseFrontmatter(blobs[k]);
    (nodesBy.get(r) || nodesBy.set(r, new Map()).get(r)).set(id, { ...data, id });
  });
  for (const r of todo) cache[r.sha] = r.lane ? snapshotLane(brain, r.lane, (id) => nodesBy.get(r)?.get(id)) : null;
  const live = new Set(refs.map((r) => r.sha));
  for (const k of Object.keys(cache)) if (!live.has(k)) delete cache[k];
  try { fs.mkdirSync(brain.stateDir, { recursive: true }); fs.writeFileSync(cacheFile, JSON.stringify(cache)); } catch { /* cache is optional */ }
  // A branch already contained in this checkout is read from the tree (fromTree), not twice.
  // One git call for all of them: a merge-base per branch cost ~0.7 s on a repo with many branches.
  const merged = refs.some((r) => cache[r.sha])
    ? new Set((brain.git(['for-each-ref', '--merged', 'HEAD', '--format=%(objectname)', 'refs/heads', 'refs/remotes']) || '').split('\n'))
    : new Set();
  const peers = refs.filter((r) => cache[r.sha] && !merged.has(r.sha))
    .map((r) => ({ ...cache[r.sha], source: r.source }));
  return { peers, branches: new Set(refs.map((r) => r.branch)) };
}

// Lanes that came into this checkout from a branch it was built on (stacked branches).
function fromTree(brain) {
  return brain.listLanes().filter((l) => l && l.status === 'open').map((l) => ({ ...snapshotLane(brain, l), source: 'stacked' }));
}

// Every open lane except this branch's own, one entry per lane (worktree > local branch > pushed > stacked).
export function collectPeers(brain) {
  const mine = brain.laneName();
  const rank = { worktree: 0, branch: 1, pushed: 2, stacked: 3 };
  const by = new Map();
  const refs = fromRefs(brain);
  // A worktree entry whose branch was deleted is gone; without git refs at all, trust the registry.
  const reg = fromRegistry(brain).filter((p) => !refs.branches.size || refs.branches.has(p.branch));
  for (const p of [...reg, ...refs.peers, ...fromTree(brain)]) {
    if (!p || p.name === mine || p.status !== 'open') continue;
    const prev = by.get(p.name);
    if (!prev || rank[p.source] < rank[prev.source]) by.set(p.name, p);
  }
  return [...by.values()];
}

// ---------- relating a peer to this change ----------
const linkEnds = (keys) => keys.flatMap((k) => { const [a, , b] = String(k).split('|'); return [a, b]; });

// What this session is about: its lane (if open), plus the current text and files.
export function mineContext(brain, { lane, text = '', files = [] } = {}) {
  const idx = loadIndex(brain);
  const words = [text, lane?.ask, ...(lane?.asks || [])].filter(Boolean).join('\n');
  const fired = words ? ignite(brain, { text: words, files, remember: false, idx }).fired.map((f) => f.id) : [];
  const snap = lane ? snapshotLane(brain, lane) : { nodes: [], updates: [], links: [], removals: [], files: [], fired: [], connections: [], edges: [] };
  const relies = new Set([...fired, ...snap.fired, ...snap.updates, ...linkEnds(snap.links), ...snap.nodes.map((n) => n.parent).filter(Boolean)]);
  const changes = new Set([...snap.updates, ...snap.nodes.map((n) => n.id)]);
  return { text: words, topic: text || words, files: [...new Set([...snap.files, ...files])], relies, changes, snap, idx };
}

// Match text/files against a lane's provisional neurons, which only exist in its own checkout.
function matchNew(brain, nodes, { text, files }) {
  const full = nodes.filter((n) => n.receptors || n.title);
  if (!full.length || (!text && !files.length)) return [];
  const idx = { nodes: Object.fromEntries(full.map((n) => [n.id, { ...n, lifecycle: 'provisional' }])), receptors: receptorIndex(full) };
  return [...matchSeeds(brain, idx, { text, files })].map(([id, s]) => ({ node: idx.nodes[id], charge: s.charge, why: s.why }));
}

const short = (s, n = 140) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

export function relate(brain, me, peer) {
  const f = [];
  const add = (kind, weight, text) => f.push({ kind, weight, text });
  const pNew = new Set(peer.nodes.map((n) => n.id));
  const pTouch = new Set([...peer.fired, ...peer.updates, ...linkEnds(peer.links), ...peer.nodes.map((n) => n.parent).filter(Boolean)]);
  const myRemovals = new Set(me.snap.removals.map((r) => r.id));

  for (const r of peer.removals) {
    if (me.relies.has(r.id) && !myRemovals.has(r.id)) {
      const by = r.superseded_by?.length ? `; replaced by ${r.superseded_by.join(', ')}` : '';
      add('conflict', 1, `they retire ${r.id}, which your change relies on${r.reason ? ` (${short(r.reason, 80)})` : ''}${by}`);
    }
  }
  for (const r of me.snap.removals) if (pTouch.has(r.id) || pNew.has(r.id)) add('conflict', 1, `you retire ${r.id}, which their change relies on`);
  for (const n of me.snap.nodes) if (pNew.has(n.id)) add('conflict', 1, `both lanes add a neuron called ${n.id}: one of you should build on the other's`);
  for (const id of peer.updates) if (me.changes.has(id)) add('overlap', 0.8, `both change ${id}: agree on its new facts before merging`);
  // Ecosystem: the same plug-to-socket connection, or another connection of the same socket.
  const myConns = me.snap.connections || [], theirConns = peer.connections || [];
  for (const c of theirConns) if (myConns.includes(c)) add('overlap', 0.85, `both change connection ${c}: agree on the contract before merging`);
  const socketOf = (c) => String(c).split(' -> ')[1];
  for (const c of theirConns) for (const m of myConns) if (c !== m && socketOf(c) === socketOf(m)) add('related', 0.6, `they change ${c}, another connection of socket ${socketOf(c)}: a contract change must fit both`);
  const sharedEdges = (peer.edges || []).filter((e) => (me.snap.edges || []).includes(e));
  if (sharedEdges.length) add('overlap', 0.75, `both change ecosystem entries ${sharedEdges.slice(0, 3).join(', ')}`);
  const shared = peer.files.filter((x) => me.files.includes(x));
  if (shared.length) add('overlap', 0.8, `both edit ${shared.slice(0, 4).join(', ')}${shared.length > 4 ? ` +${shared.length - 4} more` : ''}`);

  // They are adding something your change can build on.
  for (const m of matchNew(brain, peer.nodes, { text: me.text, files: me.files })) {
    if (m.charge >= 0.5) add('builds-on', 0.5 + m.charge / 2, `their new ${m.node.id} (${m.node.kind || 'neuron'}) ${m.why}: ${short(m.node.summary || m.node.title, 120)}`);
  }
  for (const n of peer.nodes) if (n.parent && me.changes.has(n.parent)) add('builds-on', 0.6, `their new ${n.id} sits under ${n.parent}, which you change`);
  // Stacked branches: their new neuron is already in this checkout and your change relies on it.
  for (const id of pNew) if (me.relies.has(id) && !me.changes.has(id)) add('builds-on', 0.65, `your change relies on their new ${id}, which isn't merged yet`);
  const linked = new Map();
  for (const k of peer.links) {
    const [a, , b] = String(k).split('|');
    const theirs = pNew.has(a) ? a : pNew.has(b) ? b : null;
    const other = theirs === a ? b : a;
    if (theirs && other !== theirs && (me.relies.has(other) || me.changes.has(other))) (linked.get(theirs) || linked.set(theirs, []).get(theirs)).push(other);
  }
  for (const [theirs, ours] of linked) add('builds-on', 0.6, `their new ${theirs} links to ${[...new Set(ours)].join(', ')}, which your change touches`);
  // Same topic in words, for lanes that haven't added neurons yet.
  const topic = (s) => new Set(tokens(s).filter((w) => w.length >= 4 && !STOP.has(w)).map(stem));
  const mineW = topic(me.topic);
  const theirW = topic([peer.ask, ...peer.asks].join(' '));
  const sharedW = [...mineW].filter((w) => theirW.has(w));
  const ratio = sharedW.length / Math.max(1, Math.min(mineW.size, theirW.size));
  if (sharedW.length >= 2 && ratio >= 0.3) add('related', Math.min(0.6, 0.25 + ratio / 2), `asks share the words ${sharedW.slice(0, 6).join(', ')}`);
  // You are adding something their ask needs: they build on you.
  const theirText = [peer.ask, ...peer.asks].filter(Boolean).join('\n');
  for (const m of matchNew(brain, me.snap.nodes, { text: theirText, files: peer.files })) {
    if (m.charge >= 0.5) add('built-on', 0.5 + m.charge / 2, `their ask needs your new ${m.node.id} (${m.why})`);
  }
  // Firing the same neurons is weak context: never enough on its own to report a lane.
  const common = peer.fired.filter((id) => me.relies.has(id));
  if (common.length) add('context', Math.min(0.4, 0.15 * common.length), `both validated against ${common.slice(0, 4).join(', ')}`);

  const seen = new Set();
  const findings = f.filter((x) => (seen.has(x.text) ? false : seen.add(x.text))).sort((a, b) => b.weight - a.weight);
  const top = findings[0]?.weight || 0;
  const score = Math.min(1, top + 0.05 * Math.max(0, findings.length - 1));
  const verdict = findings.some((x) => x.kind === 'conflict') ? 'CONFLICTS'
    : findings.some((x) => x.kind === 'overlap') ? 'OVERLAPS'
      : findings.some((x) => x.kind === 'builds-on') ? 'BUILDS ON'
        : findings.some((x) => x.kind === 'built-on') ? 'BUILT ON' : 'RELATED';
  return { peer, findings, score, verdict };
}

// Peers that relate to this change, most relevant first. `all` keeps unrelated ones (for `lane peers --all`).
export function relatedPeers(brain, opts = {}) {
  const peers = collectPeers(brain);
  if (!peers.length) return [];
  const me = mineContext(brain, opts);
  const th = brain.schema.lanes.peer_threshold ?? 0.5;
  return peers.map((p) => relate(brain, me, p)).filter((r) => opts.all || r.score >= th).sort((a, b) => b.score - a.score);
}

const SOURCE = { worktree: 'another worktree here', branch: 'local branch', pushed: 'pushed branch', stacked: 'your branch is built on it' };

export function formatPeers(rels, { header = true, max = 3, findings = 3 } = {}) {
  if (!rels.length) return '';
  const out = [];
  if (header) out.push('[brain] Parallel lanes related to this change (other sessions, not merged yet). Fit your change to them: build on what they add instead of redoing it, and don\'t retire or reshape what they rely on. If a CONFLICT is real, stop and tell the user before editing; mention OVERLAPS and BUILDS ON to the user in your reply.');
  for (const r of rels.slice(0, max)) {
    const p = r.peer;
    out.push(`- ${r.verdict} lane ${p.name} (${p.branch}, ${SOURCE[p.source] || p.source}): "${short(p.ask)}"`);
    for (const x of r.findings.slice(0, findings)) out.push(`    ${x.text}`);
  }
  if (rels.length > max) out.push(`  +${rels.length - max} more related lane(s): node brain/neurolane.mjs lane peers`);
  return out.join('\n');
}

// For hooks: only what wasn't shown before, so a long session isn't told the same thing every turn.
export function unseen(brain, rels) {
  const f = path.join(brain.stateDir, 'peers-seen.json');
  let seen = {};
  try { seen = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { /* fresh */ }
  const fresh = rels.filter((r) => seen[r.peer.name] !== hash(`${r.verdict}|${r.findings.map((x) => x.text).join('|')}`));
  for (const r of fresh) seen[r.peer.name] = hash(`${r.verdict}|${r.findings.map((x) => x.text).join('|')}`);
  if (fresh.length) { try { fs.mkdirSync(brain.stateDir, { recursive: true }); fs.writeFileSync(f, JSON.stringify(seen)); } catch { /* optional */ } }
  return fresh;
}
