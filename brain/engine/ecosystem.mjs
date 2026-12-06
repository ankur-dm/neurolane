// The ecosystem: a service's edges, kept apart from the neurons so it never adds to
// normal context. Sockets are inbound integration points, plugs are outbound ones.
// Each carries a signature ("http POST /v1/orders"), so cards from two services can be
// joined: a plug snaps into the socket with the same normalised signature, then the
// contract is checked prong by prong. Format: neurolane-eco/v1 (brain/setup/ecosystem/SPEC.md).
import fs from 'node:fs';
import path from 'node:path';
import { parseYaml, stringifyYaml } from './yaml.mjs';
import { UserError, today, hash, globMatch } from './store.mjs';

export const ECO_FORMAT = 'neurolane-eco/v1';
export const SIG_KINDS = ['http', 'grpc', 'event', 'queue', 'webhook', 'db', 'cache', 'cron', 'saas', 'graphql', 'ws', 'file'];
const AUTH_KINDS = ['mtls', 'oauth', 'jwt', 'api-key', 'hmac', 'basic', 'iam', 'session', 'none'];
const OPS_FILES = ['devops', 'config', 'security', 'limits'];

export const ecoDir = (brain) => path.join(brain.dir, 'ecosystem');
const readYaml = (f) => (fs.existsSync(f) ? parseYaml(fs.readFileSync(f, 'utf8')) || {} : null);
const writeYaml = (f, o, note) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, `${note ? `# ${note}\n` : ''}${stringifyYaml(o)}`);
};
const asList = (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : String(v).split(',').map((s) => s.trim()).filter(Boolean));

// ---------- signatures ----------

// Canonical form, so both sides of a connection compare equal however they were written.
export function normSig(sig) {
  const parts = String(sig || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '';
  const kind = parts[0].toLowerCase();
  if (kind === 'http' || kind === 'webhook' && /^[A-Z]+$/.test(parts[1] || '')) {
    const method = (parts[1] || 'GET').toUpperCase();
    return `${kind} ${method} ${normPath(parts.slice(2).join(''))}`;
  }
  if (kind === 'grpc') return `grpc ${(parts[1] || '').replace(/^\//, '')}`;
  return [kind, ...parts.slice(1, -1).map((p) => p.toLowerCase()), parts.length > 1 ? parts.at(-1) : ''].filter(Boolean).join(' ');
}

function normPath(p) {
  const clean = (p || '/').split('?')[0].replace(/\/+$/, '') || '/';
  return clean.split('/').map((seg) => (/^(\{[^}]*\}|:[^/]+|<[^>]+>|\*)$/.test(seg) ? '{}' : seg)).join('/');
}

export const sigKind = (sig) => normSig(sig).split(' ')[0];

// ---------- loading ----------

// A card is one service's whole ecosystem as one object: what `eco export` writes to card.json,
// and what we build in memory from the folder. Loads from a repo root, a brain/, an ecosystem/
// folder or a card.json file.
export function loadCard(location) {
  const loc = path.resolve(location);
  if (!fs.existsSync(loc)) throw new UserError(`No ecosystem at ${location}.`);
  if (fs.statSync(loc).isFile()) {
    const card = JSON.parse(fs.readFileSync(loc, 'utf8'));
    if (card.format !== ECO_FORMAT) throw new UserError(`${location} is not a ${ECO_FORMAT} card.`);
    return { ...card, source: loc };
  }
  for (const cand of [loc, path.join(loc, 'ecosystem'), path.join(loc, 'brain', 'ecosystem')]) {
    if (fs.existsSync(path.join(cand, 'service.yaml'))) return readFolder(cand);
  }
  const card = [path.join(loc, 'card.json'), path.join(loc, 'brain', 'ecosystem', 'card.json')].find((f) => fs.existsSync(f));
  if (card) return loadCard(card);
  throw new UserError(`No ecosystem at ${location}: expected service.yaml or card.json.`);
}

function readFolder(dir) {
  const service = readYaml(path.join(dir, 'service.yaml')) || {};
  const items = (sub, direction) => {
    const d = path.join(dir, sub);
    if (!fs.existsSync(d)) return [];
    return fs.readdirSync(d).filter((f) => /\.ya?ml$/.test(f)).sort().map((f) => {
      const o = readYaml(path.join(d, f));
      return { ...o, id: o.id || f.replace(/\.ya?ml$/, ''), direction: o.direction || direction, file: `${sub}/${f}` };
    });
  };
  const ops = {};
  for (const k of OPS_FILES) { const o = readYaml(path.join(dir, 'ops', `${k}.yaml`)); if (o) { delete o.format; ops[k] = o; } }
  const peersFile = readYaml(path.join(dir, 'peers.yaml'));
  return {
    format: ECO_FORMAT, service: service.service, summary: service.summary, owner: service.owner, repo: service.repo,
    runtime: service.runtime, environments: service.environments,
    sockets: items('sockets', 'socket'), plugs: items('plugs', 'plug'), ops,
    peers: peersFile?.peers || {}, source: dir,
  };
}

export function loadOwn(brain) {
  const dir = ecoDir(brain);
  if (!fs.existsSync(path.join(dir, 'service.yaml'))) throw new UserError('No ecosystem yet. Run: neurolane eco init --service <name>');
  return readFolder(dir);
}

export const hasEco = (brain) => fs.existsSync(path.join(ecoDir(brain), 'service.yaml'));

// ---------- contract helpers ----------

// Field maps: { name: "string!" }. "!" marks required.
function fields(map) {
  const out = {};
  for (const [k, v] of Object.entries(map || {})) {
    const t = String(v ?? 'any').trim();
    out[k] = { type: t.replace(/!$/, '').toLowerCase(), required: t.endsWith('!') };
  }
  return out;
}

export function parseFieldList(s) {
  if (!s || s === true) return undefined;
  const out = {};
  for (const part of String(s).split(',').map((x) => x.trim()).filter(Boolean)) {
    const [k, t] = part.split(':').map((x) => x.trim());
    out[k] = t || 'any';
  }
  return out;
}

const shapeOf = (item) => hash(JSON.stringify([normSig(item.signature), item.contract?.request || {}, item.contract?.response || {}, item.sends || {}, item.reads || {}]));

// The fingerprint changes whenever any socket's signature, version or shape changes.
export function fingerprint(card) {
  const parts = (card.sockets || []).map((s) => `${normSig(s.signature)}@${s.contract?.version || ''}#${shapeOf(s)}`).sort();
  return hash(parts.join('\n'));
}

// Semver range check: exact, x/*, ^, ~, >=, <=, >, <, and space-separated ANDs.
const ver = (v) => String(v).replace(/^v/, '').split('.').map((n) => (n === 'x' || n === '*' ? NaN : Number(n) || 0));
const cmp = (a, b) => { for (let i = 0; i < 3; i++) { const d = (a[i] || 0) - (b[i] || 0); if (d) return Math.sign(d); } return 0; };
export function satisfies(version, range) {
  if (!range || !version) return true;
  const v = ver(version);
  return String(range).trim().split(/\s+/).every((r) => {
    if (r === '*' || r === 'x') return true;
    const m = r.match(/^(\^|~|>=|<=|>|<|=)?(.+)$/);
    const op = m[1] || '', base = ver(m[2]);
    const [M, mi, p] = base;
    if (Number.isNaN(mi)) return v[0] === M;
    if (Number.isNaN(p) && !op) return v[0] === M && v[1] === mi;
    const c = cmp(v, base.map((x) => (Number.isNaN(x) ? 0 : x)));
    if (op === '^') return c >= 0 && (M > 0 ? v[0] === M : mi > 0 ? v[0] === 0 && v[1] === mi : v[0] === 0 && v[1] === 0 && v[2] === p);
    if (op === '~') return c >= 0 && v[0] === M && v[1] === (mi || 0);
    if (op === '>=') return c >= 0;
    if (op === '<=') return c <= 0;
    if (op === '>') return c > 0;
    if (op === '<') return c < 0;
    return c === 0;
  });
}

// Auth is compared by kind, since every service names its own schemes.
export function authKind(card, id) {
  if (!id) return null;
  const def = card.ops?.security?.auth?.[id];
  const raw = String((def && typeof def === 'object' ? def.kind : def) || id).toLowerCase();
  return AUTH_KINDS.find((k) => raw === k || raw.startsWith(`${k}-`) || raw.endsWith(`-${k}`) || raw.includes(k)) || raw;
}

// ---------- joining ----------

// Pair every plug of every card with sockets of the other cards, and judge each pair.
export function join(cards) {
  const pairs = [], dangling = [], used = new Set();
  for (const from of cards) {
    for (const plug of from.plugs || []) {
      const sig = normSig(plug.signature);
      const hits = [];
      for (const to of cards) {
        if (to === from) continue;
        if (plug.target && to.service !== plug.target) continue;
        for (const socket of to.sockets || []) if (normSig(socket.signature) === sig) hits.push({ to, socket });
      }
      if (!hits.length) { dangling.push({ from, plug, sig }); continue; }
      for (const { to, socket } of hits) {
        used.add(`${to.service}/${socket.id}`);
        pairs.push({ id: connId(from, plug, to, socket), from, plug, to, socket, sig, ...judge(from, plug, to, socket) });
      }
    }
  }
  const open = [];
  for (const c of cards) for (const s of c.sockets || []) if (!used.has(`${c.service}/${s.id}`)) open.push({ card: c, socket: s });
  return { pairs, dangling, open };
}

// A connection is one plug snapped into one socket: its own unit of work and of judgement.
export const connId = (from, plug, to, socket) => `${from.service}/${plug.id} -> ${to.service}/${socket.id}`;

const VERDICT_ORDER = ['version-gap', 'drift', 'auth-mismatch'];
export function judge(from, plug, to, socket) {
  const problems = [];
  const version = socket.contract?.version;
  if (plug.expects && version && !satisfies(version, plug.expects)) problems.push({ kind: 'version-gap', text: `plug expects ${plug.expects}, socket is at ${version}` });
  const req = fields(socket.contract?.request), res = fields(socket.contract?.response);
  const sends = fields(plug.sends), reads = fields(plug.reads);
  if (socket.contract?.request) {
    for (const [k, f] of Object.entries(req)) if (f.required && !sends[k] && plug.sends) problems.push({ kind: 'drift', text: `socket requires ${k}, plug omits it` });
    for (const k of Object.keys(sends)) if (!req[k]) problems.push({ kind: 'drift', text: `plug sends ${k}, socket does not accept it` });
  }
  if (socket.contract?.response) for (const k of Object.keys(reads)) if (!res[k]) problems.push({ kind: 'drift', text: `plug reads ${k}, socket does not return it` });
  for (const [k, f] of Object.entries(sends)) if (req[k] && !compatible(f.type, req[k].type)) problems.push({ kind: 'drift', text: `${k}: plug sends ${f.type}, socket takes ${req[k].type}` });
  for (const [k, f] of Object.entries(reads)) if (res[k] && !compatible(res[k].type, f.type)) problems.push({ kind: 'drift', text: `${k}: socket returns ${res[k].type}, plug reads ${f.type}` });
  const a = authKind(from, plug.auth), b = authKind(to, socket.auth);
  if (a && b && a !== b) problems.push({ kind: 'auth-mismatch', text: `plug uses ${a}, socket requires ${b}` });
  if (socket.known_clients && !asList(socket.known_clients).includes(from.service)) problems.push({ kind: 'note', text: `${from.service} is not in the socket's known_clients` });
  const worst = VERDICT_ORDER.find((k) => problems.some((p) => p.kind === k));
  return { verdict: worst || 'fits', problems };
}

function compatible(have, want) {
  if (!have || !want || have === 'any' || want === 'any' || have === want) return true;
  if (want === 'number' && have === 'int') return true;
  if (have.startsWith('enum(') && want === 'string') return true;
  if (want.startsWith('enum(') && have.startsWith('enum(')) {
    const opts = (t) => t.slice(5, -1).split(/[,|]/).map((x) => x.trim());
    const w = opts(want);
    return opts(have).every((o) => w.includes(o));
  }
  return false;
}

// Peers from peers.yaml (name -> path, relative to the repo root) plus any extra locations.
export function loadPeers(brain, own, names = []) {
  const known = own.peers || {};
  const want = names.length ? names : Object.keys(known);
  return want.map((n) => {
    const loc = known[n] || n;
    const card = loadCard(path.isAbsolute(loc) ? loc : path.resolve(brain.root, loc));
    if (!card.fingerprint) card.fingerprint = fingerprint(card);
    return card;
  });
}

const svc = (c) => c.service || '(unnamed)';
const pad = (s, n) => String(s).padEnd(n);

export function formatJoin(cards, j, { budget = 2000 } = {}) {
  const w = Math.max(...cards.map((c) => svc(c).length), 8);
  const sw = Math.max(...[...j.pairs.map((p) => p.sig), ...j.dangling.map((d) => d.sig)].map((s) => s.length), 10);
  const out = [`[eco] ${cards.length} services joined: ${cards.map(svc).join(', ')}`];
  for (const p of j.pairs) {
    const why = p.problems.filter((x) => x.kind !== 'note').map((x) => x.text);
    const notes = p.problems.filter((x) => x.kind === 'note').map((x) => x.text);
    out.push(`  ${pad(svc(p.from), w)} -> ${pad(svc(p.to), w)}  ${pad(p.sig, sw)}  ${p.verdict}${why.length ? `: ${why.join('; ')}` : ''}${notes.length ? ` (${notes.join('; ')})` : ''}`);
  }
  for (const d of j.dangling) out.push(`  ${pad(svc(d.from), w)} -> ${pad(d.plug.target ? `${d.plug.target}?` : '(none loaded)', w)}  ${pad(d.sig, sw)}  dangling plug`);
  const byCard = new Map();
  for (const o of j.open) byCard.set(svc(o.card), [...(byCard.get(svc(o.card)) || []), normSig(o.socket.signature)]);
  for (const [s, sigs] of byCard) out.push(`  ${s} open sockets: ${sigs.join(', ')}`);
  const stale = cards.filter((c) => c.fingerprint && c.sockets?.length && fingerprint(c) !== c.fingerprint);
  for (const c of stale) out.push(`  ${svc(c)}: card.json is stale (fingerprint changed). Run eco export there.`);
  const deps = formatInterdeps(interdeps(cards, j), { max: 8 });
  if (deps) out.push(...deps.split('\n').map((l) => `  ${l}`));
  const counts = ['fits', 'drift', 'version-gap', 'auth-mismatch'].map((v) => [v, j.pairs.filter((p) => p.verdict === v).length]).filter(([, n]) => n);
  out.push(`  summary: ${[...counts.map(([v, n]) => `${n} ${v}`), `${j.dangling.length} dangling`, `${j.open.length} open`].join(', ')}`);
  return clip(out, budget);
}

function clip(lines, budget) {
  const max = budget * 4;
  let total = 0, i = 0;
  for (; i < lines.length; i++) { total += lines[i].length + 1; if (total > max) break; }
  return i < lines.length ? [...lines.slice(0, i), `  ... ${lines.length - i} more lines (raise --budget)`].join('\n') : lines.join('\n');
}

// ---------- views ----------

const oneLine = (it, card) => {
  const bits = [normSig(it.signature)];
  if (it.contract?.version) bits.push(`v${it.contract.version}`);
  if (it.expects) bits.push(`expects ${it.expects}`);
  if (it.target) bits.push(`to ${it.target}`);
  if (it.auth) bits.push(`auth ${authKind(card, it.auth)}`);
  if (asList(it.limits).length) bits.push(`limits ${asList(it.limits).join('/')}`);
  if (asList(it.known_clients).length) bits.push(`clients ${asList(it.known_clients).join(', ')}`);
  if (it.lifecycle === 'provisional') bits.push('provisional');
  return `  - ${it.id}: ${bits.join(' | ')}${it.summary ? `\n      ${it.summary}` : ''}`;
};

export function overviewEco(card) {
  const out = [`[eco] ${svc(card)}${card.summary ? `: ${card.summary}` : ''}`];
  if (card.runtime || card.environments) out.push(`  runtime: ${[card.runtime, asList(card.environments).length ? `envs ${asList(card.environments).join(', ')}` : ''].filter(Boolean).join(' | ')}`);
  out.push(`Sockets (inbound, ${card.sockets.length}):`, ...card.sockets.map((s) => oneLine(s, card)));
  out.push(`Plugs (outbound, ${card.plugs.length}):`, ...card.plugs.map((p) => oneLine(p, card)));
  const ops = Object.entries(card.ops || {}).map(([k, v]) => `${k} (${Object.keys(v).join(', ') || 'empty'})`);
  if (ops.length) out.push(`Ops: ${ops.join('; ')}. Read with: eco show ops/<name>`);
  const peers = Object.keys(card.peers || {});
  out.push(peers.length ? `Peers: ${peers.join(', ')}. Combined view: eco join` : 'Peers: none. Add with: eco peer add <name> <path>');
  return out.join('\n');
}

export function showEco(card, id) {
  if (id?.startsWith('ops/')) {
    const k = id.slice(4);
    if (!card.ops?.[k]) throw new UserError(`No ops/${k}.yaml. Known: ${Object.keys(card.ops || {}).join(', ') || 'none'}.`);
    return `ops/${k}:\n${stringifyYaml(card.ops[k])}`;
  }
  const it = [...card.sockets, ...card.plugs].find((x) => x.id === id);
  if (!it) throw new UserError(`No socket or plug "${id}". Run: neurolane eco overview`);
  const { file, ...rest } = it;
  const refs = [];
  const sec = card.ops?.security?.auth?.[it.auth];
  if (sec) refs.push(`auth ${it.auth}: ${JSON.stringify(sec)}`);
  for (const l of asList(it.limits)) { const d = card.ops?.limits?.limits?.[l]; if (d) refs.push(`limit ${l}: ${JSON.stringify(d)}`); }
  for (const k of asList(it.config)) { const d = card.ops?.config?.keys?.[k]; if (d) refs.push(`config ${k}: ${JSON.stringify(d)}`); }
  return `${it.direction} ${it.id} (${file || 'card'})\n${stringifyYaml(rest)}${refs.length ? `Resolved:\n${refs.map((r) => `  ${r}`).join('\n')}\n` : ''}`;
}

// What would a change to this socket break? Known clients, every loaded connection into it,
// and every connection downstream of its handler, with the lanes already changing them.
export function impactEco(own, peers, id, lanesByConn = new Map()) {
  const socket = own.sockets.find((s) => s.id === id);
  if (!socket) throw new UserError(`No socket "${id}". Impact is for sockets; for a plug run: eco show ${id}`);
  const cards = [own, ...peers];
  const j = join(cards);
  const { up, down } = reach(cards, j, own, socket);
  const lanes = (cid) => (lanesByConn.get(cid)?.length ? ` [lane ${lanesByConn.get(cid).join(', ')}]` : '');
  const out = [`Impact of changing socket ${id} (${normSig(socket.signature)}${socket.contract?.version ? ` v${socket.contract.version}` : ''}):`];
  const clients = asList(socket.known_clients);
  out.push(`  known clients: ${clients.join(', ') || 'none listed'}`);
  out.push(`  upstream (${up.length} connection(s) into it):`);
  if (up.length) for (const p of up) out.push(`    ${p.id}${p.plug.expects ? ` (expects ${p.plug.expects})` : ''}: ${p.verdict}${p.problems.length ? ` - ${p.problems.map((x) => x.text).join('; ')}` : ''}${lanes(p.id)}`);
  else out.push(`    none loaded${peers.length ? '' : ' (no peers: eco peer add <name> <path>)'}`);
  const unseen = clients.filter((c) => !up.some((p) => svc(p.from) === c));
  if (unseen.length) out.push(`    not loaded, check by hand: ${unseen.join(', ')}`);
  if (down.length) {
    out.push(`  downstream (its handler's calls, hop by hop):`);
    for (const d of down) out.push(d.dangling ? `    ${'  '.repeat(d.hop - 1)}${svc(d.card)}/${d.plug.id} -> ${d.plug.target || normSig(d.plug.signature)} (not loaded)` : `    ${'  '.repeat(d.hop - 1)}${d.pair.id}: ${d.pair.verdict}${lanes(d.pair.id)}`);
  }
  const ids = new Set([...up, ...down.filter((d) => d.pair).map((d) => d.pair)].map((p) => p.id));
  const deps = interdeps(cards, j).filter((d) => d.conns.some((c) => ids.has(c)));
  if (deps.length) out.push(formatInterdeps(deps).replace(/^/gm, '  '));
  out.push('  A contract change bumps contract.version (major for removals or new required fields), then eco export.');
  return out.join('\n');
}

// ---------- writing ----------

export function initEco(brain, { service, summary, owner, repo, runtime }) {
  if (!service || service === true) throw new UserError('Usage: neurolane eco init --service <name> [--summary "..."]');
  const dir = ecoDir(brain);
  if (fs.existsSync(path.join(dir, 'service.yaml'))) throw new UserError(`An ecosystem already exists at ${path.relative(brain.root, dir)}.`);
  writeYaml(path.join(dir, 'service.yaml'), { format: ECO_FORMAT, service, summary, owner, repo, runtime, environments: [] }, 'The service card. Spec: brain/setup/ecosystem/SPEC.md');
  fs.mkdirSync(path.join(dir, 'sockets'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'plugs'), { recursive: true });
  const ops = {
    devops: { format: ECO_FORMAT, build: null, deploy: null, environments: {}, scaling: null, oncall: null },
    config: { format: ECO_FORMAT, sources: [], keys: {} },
    security: { format: ECO_FORMAT, auth: {}, secrets: [], network: null, data_classes: [] },
    limits: { format: ECO_FORMAT, limits: {} },
  };
  for (const [k, v] of Object.entries(ops)) writeYaml(path.join(dir, 'ops', `${k}.yaml`), v);
  writeYaml(path.join(dir, 'peers.yaml'), { format: ECO_FORMAT, peers: {} }, 'Other services: name -> repo path, ecosystem folder or card.json');
  return dir;
}

export function addEco(brain, direction, id, f, lane) {
  if (!['socket', 'plug'].includes(direction) || !id) throw new UserError('Usage: neurolane eco add socket|plug <id> --sig "http POST /v1/orders" [--summary ...]');
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(id)) throw new UserError(`Ids are lowercase letters, digits, ".", "_" and "-": got "${id}".`);
  const own = loadOwn(brain);
  if ([...own.sockets, ...own.plugs].some((x) => x.id === id)) throw new UserError(`${id} already exists. Edit brain/ecosystem/${direction}s/${id}.yaml.`);
  const sig = f.sig || f.signature;
  if (!sig || sig === true) throw new UserError('A socket or plug needs --sig, e.g. "http POST /v1/orders" or "event kafka orders.created".');
  if (!SIG_KINDS.includes(sigKind(sig))) throw new UserError(`Unknown signature kind "${sigKind(sig)}". Known: ${SIG_KINDS.join(', ')}.`);
  const str = (v) => (v === undefined || v === true ? undefined : String(v));
  const lst = (v) => (v === undefined || v === true ? undefined : asList(v));
  const item = { format: ECO_FORMAT, id, direction, signature: sig, summary: str(f.summary) };
  if (direction === 'socket') {
    const contract = { version: str(f.version) || '1.0.0', request: parseFieldList(f.fields), response: parseFieldList(f.returns), spec: str(f.spec) };
    item.contract = Object.fromEntries(Object.entries(contract).filter(([, v]) => v !== undefined));
    item.known_clients = lst(f.clients) || [];
    item.calls = lst(f.calls);
  } else {
    Object.assign(item, { target: str(f.target), expects: str(f.expects), sends: parseFieldList(f.fields), reads: parseFieldList(f.returns),
      timeout_ms: f['timeout-ms'] !== undefined ? Number(f['timeout-ms']) : undefined,
      retries: f.retries !== undefined && f.retries !== true ? { max: Number(f.retries) } : undefined, fallback: str(f.fallback), via: lst(f.via) });
  }
  Object.assign(item, { auth: str(f.auth), limits: lst(f.limits), config: lst(f.config), paths: lst(f.paths) || [], owner: str(f.owner), source: str(f.source) });
  if (lane) Object.assign(item, { lifecycle: 'provisional', lane: lane.name, added: today() });
  const clean = Object.fromEntries(Object.entries(item).filter(([, v]) => v !== undefined));
  writeYaml(path.join(ecoDir(brain), `${direction}s`, `${id}.yaml`), clean);
  return clean;
}

export function addPeer(brain, name, location) {
  if (!name || !location) throw new UserError('Usage: neurolane eco peer add <name> <repo path | ecosystem folder | card.json>');
  if (/^[a-z]+:\/\//.test(location) || location.startsWith('git@')) throw new UserError('The alpha reads peers from local paths only: clone the repo next to this one, or vendor its card.json, and point at that.');
  const card = loadCard(path.resolve(brain.root, location));
  const f = path.join(ecoDir(brain), 'peers.yaml');
  const doc = readYaml(f) || { format: ECO_FORMAT, peers: {} };
  doc.peers = { ...(doc.peers || {}), [name]: path.relative(brain.root, path.resolve(brain.root, location)) || '.' };
  writeYaml(f, doc, 'Other services: name -> repo path, ecosystem folder or card.json');
  return card;
}

export function exportCard(brain) {
  const card = loadOwn(brain);
  const { source, peers, ...rest } = card;
  const strip = (x) => { const { file, lane, ...o } = x; return o; };
  const out = { ...rest, sockets: rest.sockets.map(strip), plugs: rest.plugs.map(strip), fingerprint: fingerprint(card), generated: today() };
  const f = path.join(ecoDir(brain), 'card.json');
  fs.writeFileSync(f, `${JSON.stringify(out, null, 2)}\n`);
  return { file: f, card: out };
}

// ---------- checking ----------

export function checkEco(brain, files) {
  const errors = [], warnings = [];
  const card = loadOwn(brain);
  if (!card.service) errors.push('service.yaml has no service name.');
  const seen = new Map();
  for (const it of [...card.sockets, ...card.plugs]) {
    const where = `${it.file}`;
    if (it.format !== ECO_FORMAT) warnings.push(`${where}: format should be ${ECO_FORMAT}.`);
    if (!it.signature) { errors.push(`${where}: no signature.`); continue; }
    if (!SIG_KINDS.includes(sigKind(it.signature))) errors.push(`${where}: unknown signature kind "${sigKind(it.signature)}".`);
    if (!it.file.startsWith(`${it.direction}s/`)) errors.push(`${where}: direction "${it.direction}" does not match its folder.`);
    if (it.direction === 'socket') {
      const key = normSig(it.signature);
      if (seen.has(key)) errors.push(`${where}: same signature as ${seen.get(key)} (${key}).`);
      seen.set(key, it.id);
      if (!it.contract?.version) warnings.push(`${where}: no contract.version; plugs cannot check compatibility.`);
    }
    if (it.auth && card.ops.security && !card.ops.security.auth?.[it.auth] && !AUTH_KINDS.includes(String(it.auth))) warnings.push(`${where}: auth "${it.auth}" is not defined in ops/security.yaml.`);
    for (const l of asList(it.limits)) if (!card.ops.limits?.limits?.[l]) warnings.push(`${where}: limit "${l}" is not defined in ops/limits.yaml.`);
    for (const k of asList(it.config)) if (card.ops.config && !card.ops.config.keys?.[k]) warnings.push(`${where}: config key "${k}" is not listed in ops/config.yaml.`);
    if (!asList(it.paths).length) warnings.push(`${where}: no paths; edits to its code will not mention it.`);
    else if (files) for (const g of asList(it.paths)) if (!files.some((f) => globMatch(g, f))) warnings.push(`${where}: path ${g} matches no file.`);
  }
  // A shape change without a version bump breaks peers silently.
  const cardFile = path.join(ecoDir(brain), 'card.json');
  if (fs.existsSync(cardFile)) {
    const old = JSON.parse(fs.readFileSync(cardFile, 'utf8'));
    for (const s of card.sockets) {
      const prev = (old.sockets || []).find((x) => x.id === s.id);
      if (prev && shapeOf(prev) !== shapeOf(s) && prev.contract?.version === s.contract?.version) warnings.push(`sockets/${s.id}: contract changed but contract.version is still ${s.contract?.version}. Bump it.`);
    }
    if (old.fingerprint !== fingerprint(card)) warnings.push('card.json is stale: run neurolane eco export.');
  } else if (card.sockets.length) warnings.push('No card.json yet: run neurolane eco export so peers can read this service.');
  return { errors, warnings };
}

// ---------- hooks and lanes ----------

// One line per socket or plug whose code an edit touched.
export function ecoNudge(brain, rel) {
  if (!hasEco(brain)) return '';
  const card = loadOwn(brain);
  const hits = [...card.sockets, ...card.plugs].filter((it) => asList(it.paths).some((g) => globMatch(g, rel)));
  return hits.map((it) => it.direction === 'socket'
    ? `[eco] ${rel} implements socket ${it.id} (${normSig(it.signature)}${it.contract?.version ? ` v${it.contract.version}` : ''}, ${asList(it.known_clients).length} known client(s)). Before changing its contract run: neurolane eco impact ${it.id}`
    : `[eco] ${rel} implements plug ${it.id} (${normSig(it.signature)}${it.target ? ` to ${it.target}` : ''}). Keep brain/ecosystem/plugs/${it.id}.yaml in step; check the other side with: neurolane eco join`).join('\n');
}

const BOUNDARY = /\b(client|clients|caller|callers|consumer|consumers|integrat\w*|webhook\w*|upstream|downstream|third[- ]party|rate[- ]?limit\w*|throttl\w*|quota\w*|deploy\w*|config\w*|env(ironment)? var\w*|secret\w*|auth\w*|api contract|endpoint\w*|event\w*|topic\w*|queue\w*|plug\w*|socket\w*|ecosystem|other service\w*|microservice\w*)\b/i;

export function ecoPointer(brain, prompt) {
  if (!hasEco(brain) || !BOUNDARY.test(prompt || '')) return '';
  const card = loadOwn(brain);
  return `[eco] This ask may cross ${card.service}'s edges (${card.sockets.length} socket(s), ${card.plugs.length} plug(s)). Run neurolane eco overview; for work spanning services run neurolane eco join.`;
}

function ecoItems(brain) {
  if (!hasEco(brain)) return [];
  const dir = ecoDir(brain);
  return ['sockets', 'plugs'].flatMap((sub) => {
    const d = path.join(dir, sub);
    return fs.existsSync(d) ? fs.readdirSync(d).filter((f) => /\.ya?ml$/.test(f)).map((f) => ({ file: path.join(d, f), data: readYaml(path.join(d, f)) })) : [];
  });
}

export function promoteEco(brain, laneName) {
  let n = 0;
  for (const { file, data } of ecoItems(brain)) {
    if (data.lane !== laneName) continue;
    delete data.lane; delete data.added;
    data.lifecycle = 'active';
    writeYaml(file, data); n++;
  }
  return n;
}

export function dropEco(brain, laneName) {
  let n = 0;
  for (const { file, data } of ecoItems(brain)) if (data.lane === laneName && data.lifecycle === 'provisional') { fs.rmSync(file); n++; }
  return n;
}

// ---------- connections and their interdependencies ----------

const overlaps = (a, b) => asList(a).some((x) => asList(b).some((y) => x === y || globMatch(x, y) || globMatch(y, x)));

// Inside one service, a socket's handler calls a plug when the plug says so (via), the socket
// says so (calls), or their code paths overlap.
export function chained(socket, plug) {
  return asList(plug.via).includes(socket.id) || asList(socket.calls).includes(plug.id) || overlaps(socket.paths, plug.paths);
}

const budgetOf = (plug) => (Number(plug.timeout_ms) || 0) * ((Number(plug.retries?.max) || 0) + 1);

export function interdeps(cards, j) {
  const out = [];
  const group = (key, item) => { const g = groups.get(key) || []; g.push(item); groups.set(key, g); };
  let groups = new Map();
  for (const p of j.pairs) group(`${svc(p.to)}/${p.socket.id}`, p);
  for (const [key, ps] of groups) if (ps.length >= 2) out.push({ kind: 'shared-contract', conns: ps.map((p) => p.id), text: `${key} serves ${ps.length} connections (${ps.map((p) => svc(p.from)).join(', ')}): a contract or version change must still fit each one` });

  groups = new Map();
  for (const p of j.pairs) for (const l of asList(p.socket.limits)) group(`${svc(p.to)}|${l}`, p);
  for (const [key, ps] of groups) {
    const froms = [...new Set(ps.map((p) => svc(p.from)))];
    if (froms.length < 2) continue;
    const [service, l] = key.split('|');
    const def = ps[0].to.ops?.limits?.limits?.[l];
    out.push({ kind: 'shared-limit', conns: ps.map((p) => p.id), text: `${service} limit ${l}${def?.rate ? ` (${def.rate})` : ''} is shared by ${froms.join(', ')}: one client's burst can throttle the others` });
  }

  for (const c of cards) {
    for (const s of c.sockets || []) {
      const plugs = (c.plugs || []).filter((pl) => chained(s, pl));
      if (!plugs.length) continue;
      const ins = j.pairs.filter((p) => p.to === c && p.socket === s);
      const outsOf = (pl) => j.pairs.filter((p) => p.from === c && p.plug === pl);
      if (plugs.length >= 2) out.push({ kind: 'fan-out', conns: plugs.flatMap((pl) => outsOf(pl).map((p) => p.id)), text: `${svc(c)}/${s.id} fans out to ${plugs.map((pl) => pl.id).join(', ')}: a change to it can change load or payloads on each` });
      for (const pl of plugs) {
        const outs = outsOf(pl);
        const downs = outs.length ? outs.map((p) => svc(p.to)) : [`${pl.target || normSig(pl.signature)} (not loaded)`];
        const async = ['event', 'queue', 'cron'].includes(sigKind(pl.signature));
        for (const inn of ins) {
          const notes = [];
          if (async) { for (const d of downs) out.push({ kind: 'chain', conns: [inn.id, ...outs.map((p) => p.id)], text: `${svc(inn.from)} -> ${svc(c)}/${s.id} -> ${pl.id} -> ${d}: asynchronous, so a payload change reaches its consumers but their failures do not reach the caller` }); continue; }
          const tin = Number(inn.plug.timeout_ms) || 0, budget = budgetOf(pl);
          if (tin && budget && tin <= budget) notes.push(`caller timeout ${tin}ms is not above ${pl.id}'s budget ${budget}ms (timeout x tries)`);
          if (tin && !pl.timeout_ms) notes.push(`${pl.id} has no timeout_ms, so the caller's ${tin}ms is the only guard`);
          const rin = Number(inn.plug.retries?.max) || 0, rout = Number(pl.retries?.max) || 0;
          if (rin && rout) notes.push(`retries multiply: up to ${(rin + 1) * (rout + 1)} calls downstream per request`);
          if (s.sla?.p99_ms && budget > s.sla.p99_ms) notes.push(`${pl.id}'s budget ${budget}ms exceeds ${s.id}'s p99 target ${s.sla.p99_ms}ms`);
          for (const d of downs) out.push({ kind: 'chain', conns: [inn.id, ...outs.map((p) => p.id)], text: `${svc(inn.from)} -> ${svc(c)}/${s.id} -> ${pl.id} -> ${d}${notes.length ? `: ${notes.join('; ')}` : ': a failure downstream surfaces upstream'}` });
        }
      }
    }
    const inConn = (it) => j.pairs.some((p) => (p.to === c && p.socket === it) || (p.from === c && p.plug === it));
    const items = [...(c.sockets || []), ...(c.plugs || [])];
    for (const [what, keysOf] of [['auth', (it) => (it.auth && authKind(c, it.auth) !== 'none' ? [it.auth] : [])], ['config key', (it) => asList(it.config)]]) {
      const by = new Map();
      for (const it of items) for (const k of keysOf(it)) by.set(k, [...(by.get(k) || []), it]);
      for (const [k, its] of by) if (its.length >= 2 && its.some(inConn)) out.push({ kind: what === 'auth' ? 'shared-auth' : 'shared-config', conns: j.pairs.filter((p) => its.includes(p.socket) || its.includes(p.plug)).map((p) => p.id), text: `${svc(c)} ${what} ${k} is used by ${its.map((it) => it.id).join(', ')}: changing or rotating it touches each` });
    }
  }
  return out;
}

export function formatInterdeps(list, { max = 12 } = {}) {
  if (!list.length) return '';
  const lines = ['Interdependencies:', ...list.slice(0, max).map((d) => `  ${d.kind}: ${d.text}`)];
  if (list.length > max) lines.push(`  +${list.length - max} more (eco connections --all)`);
  return lines.join('\n');
}

export function findConnection(j, id) {
  const q = String(id || '').replace(/\s+/g, ' ').trim();
  const exact = j.pairs.find((p) => p.id === q);
  if (exact) return exact;
  const hits = j.pairs.filter((p) => p.id.includes(q));
  if (hits.length === 1) return hits[0];
  if (!hits.length) throw new UserError(`No connection matches "${id}". List them: neurolane eco connections`);
  throw new UserError(`"${id}" matches ${hits.length} connections: ${hits.map((p) => p.id).join(' | ')}`);
}

export function formatConnections(j, lanesByConn = new Map()) {
  if (!j.pairs.length) return 'No connections: no plug in the loaded services matches a socket.';
  return j.pairs.map((p) => `- ${p.id}  [${p.sig}]  ${p.verdict}${lanesByConn.get(p.id)?.length ? `  (lane ${lanesByConn.get(p.id).join(', ')})` : ''}`).join('\n');
}

export function showConnection(cards, j, p, lanesByConn = new Map()) {
  const side = (card, it, keys) => {
    const o = Object.fromEntries(keys.filter((k) => it[k] !== undefined).map((k) => [k, it[k]]));
    return stringifyYaml(o).trimEnd().split('\n').map((l) => `    ${l}`).join('\n');
  };
  const deps = interdeps(cards, j).filter((d) => d.conns.includes(p.id));
  const lanes = lanesByConn.get(p.id) || [];
  return [
    `Connection ${p.id}`,
    `  signature: ${p.sig}`,
    `  verdict: ${p.verdict}${p.problems.length ? `\n${p.problems.map((x) => `    - ${x.text}`).join('\n')}` : ''}`,
    `  plug ${p.plug.id} in ${svc(p.from)}:`, side(p.from, p.plug, ['expects', 'sends', 'reads', 'timeout_ms', 'retries', 'fallback', 'auth', 'via', 'paths']),
    `  socket ${p.socket.id} in ${svc(p.to)}:`, side(p.to, p.socket, ['contract', 'auth', 'limits', 'sla', 'known_clients', 'paths']),
    deps.length ? formatInterdeps(deps) : 'Interdependencies: none found among the loaded services.',
    lanes.length ? `Lanes changing it: ${lanes.join(', ')}` : 'No open lane is changing it.',
    `Work on it alone: neurolane lane open --ask "..." --connection "${p.id}"`,
  ].join('\n');
}

// Every connection a change to this socket reaches: who plugs in (upstream, fan-in) and,
// through the plugs its handler calls, everything downstream, hop by hop across services.
export function reach(cards, j, card, socket) {
  const up = j.pairs.filter((p) => p.to === card && p.socket === socket);
  const down = [];
  const seen = new Set();
  const queue = [[card, socket, 1]];
  while (queue.length) {
    const [c, s, hop] = queue.shift();
    const key = `${svc(c)}/${s.id}`;
    if (seen.has(key) || hop > 6) continue;
    seen.add(key);
    for (const pl of (c.plugs || []).filter((x) => chained(s, x))) {
      const outs = j.pairs.filter((p) => p.from === c && p.plug === pl);
      if (!outs.length) down.push({ hop, plug: pl, card: c, dangling: true });
      for (const p of outs) { down.push({ hop, pair: p }); queue.push([p.to, p.socket, hop + 1]); }
    }
  }
  return { up, down };
}

// ---------- the brain side: neurons and lanes that touch an edge ----------

export const edgeRef = (it) => `eco:${it.direction}/${it.id}`;

export function edgesOfNode(card, n) {
  const refs = new Set(n.refs || []);
  return [...card.sockets, ...card.plugs].filter((it) => refs.has(edgeRef(it)) || overlaps(n.receptors?.paths, it.paths));
}

export function edgeLine(card, n, pad = '\n    ') {
  const es = edgesOfNode(card, n);
  if (!es.length) return '';
  return `${pad}edges: ${es.slice(0, 4).map((it) => `${it.direction} ${it.id}${it.direction === 'socket' && asList(it.known_clients).length ? ` (${asList(it.known_clients).length} client(s))` : ''}`).join(', ')}${es.length > 4 ? ` +${es.length - 4} more` : ''}`;
}

function changedEcoIds(brain) {
  const mains = brain.schema.lanes?.main_branches || ['main', 'master'];
  const base = mains.map((m) => brain.git(['merge-base', 'HEAD', m])).find(Boolean);
  const names = [
    ...(base ? (brain.git(['diff', '--name-only', base, '--', 'brain/ecosystem']) || '').split('\n') : []),
    ...(brain.git(['ls-files', '--others', '--exclude-standard', '--', 'brain/ecosystem']) || '').split('\n'),
  ];
  return new Set(names.map((f) => f.match(/brain\/ecosystem\/(socket|plug)s\/(.+)\.ya?ml$/)).filter(Boolean).map((m) => `${m[1]}/${m[2]}`));
}

// Sockets and plugs this lane's neuron updates or code edits may have changed, and that the
// lane has not yet changed, re-versioned or marked unchanged (eco ok).
export function reviewNeeded(brain, lane) {
  if (!lane || !hasEco(brain)) return [];
  const card = loadOwn(brain);
  const done = new Set([...(lane.edges || []), ...changedEcoIds(brain)]);
  const out = new Map();
  for (const id of [...(lane.updates || []), ...(lane.nodes || []), ...(lane.removals || []).map((r) => r.id)]) {
    const n = brain.get(id);
    if (n) for (const it of edgesOfNode(card, n)) if (!out.has(edgeRef(it))) out.set(edgeRef(it), { it, why: `neuron ${id} changed` });
  }
  for (const f of [...(lane.files || []), ...(lane.created || [])]) {
    for (const it of [...card.sockets, ...card.plugs]) if (asList(it.paths).some((g) => globMatch(g, f)) && !out.has(edgeRef(it))) out.set(edgeRef(it), { it, why: `${f} edited` });
  }
  return [...out.values()].filter(({ it }) => !done.has(`${it.direction}/${it.id}`));
}

export function formatReview(items) {
  if (!items.length) return '';
  return `Ecosystem entries to review (${items.length}): ${items.map(({ it, why }) => `${it.direction} ${it.id} (${why})`).join('; ')}. Update the YAML (bump contract.version if a socket's shape changed) or confirm it is unchanged: neurolane eco ok <id>`;
}

export function markOk(brain, lane, id, note) {
  if (!lane) throw new UserError('eco ok records a review in the open lane: neurolane lane open --ask "..." first.');
  const card = loadOwn(brain);
  const it = [...card.sockets, ...card.plugs].find((x) => x.id === id);
  if (!it) throw new UserError(`No socket or plug "${id}".`);
  const key = `${it.direction}/${it.id}`;
  lane.edges = [...new Set([...(lane.edges || []), key])];
  if (note) lane.edge_notes = [...(lane.edge_notes || []), `${key}: ${note}`];
  brain.saveLane(lane);
  return it;
}

// ---------- discovery (opt-in: the agent asks the person which sources to use) ----------

const SPEC_FILE = /^(openapi|swagger|asyncapi)[^/]*\.(ya?ml|json)$|\.proto$|^schema\.graphql$/i;
const SKIP_DIR = new Set(['node_modules', '.git', 'dist', 'build', 'vendor', '.venv', 'venv', 'target', '.next', '__pycache__']);

export function discoverLocal(brain, folders, { depth = 4 } = {}) {
  if (!folders.length) throw new UserError('Name the folders to scan: neurolane eco discover --local ~/code/a,~/code/b. Ask the person first.');
  const brains = [], specs = [];
  const own = path.resolve(brain.root);
  const walk = (dir, d) => {
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    const eco = path.join(dir, 'brain', 'ecosystem');
    if (path.resolve(dir) !== own) {
      if (fs.existsSync(path.join(eco, 'service.yaml'))) brains.push({ dir, card: safeCard(eco) });
      else if (fs.existsSync(path.join(eco, 'card.json'))) brains.push({ dir, card: safeCard(path.join(eco, 'card.json')) });
    }
    for (const e of ents) {
      if (e.isFile() && SPEC_FILE.test(e.name)) specs.push(path.join(dir, e.name));
      else if (e.isDirectory() && d < depth && !SKIP_DIR.has(e.name) && !e.name.startsWith('.')) walk(path.join(dir, e.name), d + 1);
    }
  };
  for (const f of folders) walk(path.resolve(f.replace(/^~(?=$|\/)/, process.env.HOME || '~')), 0);
  return { brains, specs };
}

function safeCard(loc) { try { return loadCard(loc); } catch { return null; } }

export function recordDiscovery(brain, source, detail) {
  const f = path.join(ecoDir(brain), 'service.yaml');
  const doc = readYaml(f) || {};
  doc.discovery = { ...(doc.discovery || {}), [source]: { ...detail, last_run: today() } };
  writeYaml(f, doc, 'The service card. Spec: brain/setup/ecosystem/SPEC.md');
}
