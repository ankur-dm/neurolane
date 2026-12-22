// File-backed storage for the brain: neurons, synapses, schema, lanes, state.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { parseYaml, stringifyYaml, parseFrontmatter, stringifyFrontmatter } from './yaml.mjs';

export const today = () => new Date().toISOString().slice(0, 10);
export const hash = (s) => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 12);

// Locate the brain folder: $NEUROLANE_BRAIN, else walk up from cwd looking for brain/schema.yaml.
export function findBrain(start = process.cwd()) {
  if (process.env.NEUROLANE_BRAIN) return path.resolve(process.env.NEUROLANE_BRAIN);
  let dir = path.resolve(start);
  while (true) {
    const cand = path.join(dir, 'brain');
    if (fs.existsSync(path.join(cand, 'schema.yaml'))) return cand;
    const up = path.dirname(dir);
    if (up === dir) return path.join(path.resolve(start), 'brain');
    dir = up;
  }
}

// Values earlier versions wrote into schema.yaml by themselves.
export const OLD_TUNING = { top_k: 8, full_notes: 2, concept_slots: 2, content_weight: 1.5 };

export const DEFAULT_SCHEMA = {
  version: 1,
  kinds: ['vision', 'domain', 'epic', 'story', 'task', 'impl-fe', 'impl-be', 'impl-integration', 'impl-infra', 'facet', 'concept'],
  facets: ['git', 'cicd', 'code', 'data', 'api', 'ux', 'compliance', 'ops'],
  lifecycle: ['provisional', 'active', 'deprecated', 'obsolete', 'archived'],
  status: ['planned', 'in-progress', 'shipped', 'blocked'],
  synapse_types: {
    depends_on: { direction: 'both', weight: 0.8 },
    implements: { direction: 'both', weight: 0.9 },
    constrains: { direction: 'both', weight: 0.7 },
    shares_data: { direction: 'both', weight: 0.6 },
    risks: { direction: 'both', weight: 0.7 },
    informs: { direction: 'forward', weight: 0.4 },
    about: { direction: 'both', weight: 0.9 },
  },
  signals: ['product-change', 'code-change', 'risk', 'info'],
  ignition: {
    threshold: 0.3,
    decay_per_hop: 0.75,
    max_hops: 3,
    top_k: 3,
    token_budget: 1200,
    tree_weight: 0.45,
    tree_up_weight: 0.3,
    memory_decay: 0.5,
    refractory_turns: 2,
    full_notes: 1, // the best note comes in full, the rest (up to top_k) as one line each
    content_weight: 3, // how much a neuron's own text counts when ranking, next to its listed terms
    concept_slots: 3, // rule (concept) neurons get their own slots outside top_k
    concept_budget: 600, // and their own token budget
    rule_lines: 4, // the next best rules, one line each saying when they apply
    // Kinds of ask; a neuron with pin_on: [<name>] always fires for a matching ask.
    intents: {
      // "fixed" alone is usually an adjective (fixed price, fixed width), so it counts only as a verb.
      // The rest are ways people report a bug without the word: a symptom (throws a 500, is wrong,
      // does not load) or a repair verb. English only: a team that writes asks in another language,
      // or in its own shorthand, sets its own pattern under ignition.intents in schema.yaml.
      bugfix: '\\b(bugs?|bugfix|hotfix|broken|regression|crash(es|ed|ing)?|fix(es|ing)?|fixed(?= (it|this|that|these|the|an?|by|in)\\b)|GH-\\d+|BUG-\\w+|issue #?\\d+'
        + '|(throws?|throwing|returns?|returning|gives?|giving|gets?|getting|shows?|showing) (an? |the )?(5\\d\\d|errors?|exceptions?|wrong|incorrect|blank|nan|undefined)'
        + '|(is|are|was|were|looks?|comes? out|left the [\\w ]{1,30}) (wrong|incorrect|off|missing|stuck|blank|duplicated|doubled|corrupted|out of sync)'
        + '|(does|do|did|is|are|was|will|can)( not|n.t) (work|load|open|save|show|update|start|respond|send|submit|render|appear|match|refresh|sync|log|let|add up)(ing)?|won.t (work|load|open|save|start|respond|send|submit)|cannot (log|sign|open|save|load|submit|pay)|no longer works?|stopped working'
        + '|fails? (when|if|on|for|with|to|after|in)|failing|hangs|freezes|times? out|sort out|debug|troubleshoot|(correct|resolve) the)\\b',
    },
  },
  lanes: {
    required_for_code_edits: true,
    auto_open: true, // the first edit opens a lane from the request; false blocks until `lane open`
    exempt_paths: ['brain/**', '.claude/**', '.agents/**', '.gemini/**', '.github/skills/**', '**/*.md', '.gitignore'],
    stale_after_days: 30,
    peer_threshold: 0.5, // how related another session's lane must be before it is shown
  },
  ask: {
    // How far the best code line must beat the next file's before `ask` calls its answer confident.
    // Set from 70 questions on one app (1.05 let 15 wrong answers through there), so it is a
    // starting point: raise it where `ask` is sure and wrong, lower it where it hedges for nothing.
    confidence_margin: 1.15,
  },
  // Kinds a service can add to the built-in ones: { signature_kinds: [mqtt], auth_kinds: [saml] }.
  ecosystem: { signature_kinds: [], auth_kinds: [] },
  summary_words: { summary: 40, digest: 250, on_fire: 60 },
};

export class Brain {
  constructor(dir = findBrain()) {
    this.dir = dir;
    this.root = path.dirname(dir);
    this.nodesDir = path.join(dir, 'nodes');
    this.archiveDir = path.join(dir, '_archive');
    this.lanesDir = path.join(dir, 'lanes');
    this.stateDir = path.join(dir, '.state');
    this._nodes = null;
    this._syn = null;
    this._schema = null;
  }

  exists() { return fs.existsSync(path.join(this.dir, 'schema.yaml')); }

  get schema() {
    if (!this._schema) {
      const p = path.join(this.dir, 'schema.yaml');
      const user = fs.existsSync(p) ? parseYaml(fs.readFileSync(p, 'utf8')) || {} : {};
      // init used to copy the tuning values into schema.yaml, which froze them there: a repo kept the
      // old ones after every upgrade. A value that is still what init wrote is not a choice.
      for (const [k, v] of Object.entries(OLD_TUNING)) if (user.ignition?.[k] === v) delete user.ignition[k];
      this._schema = deepMerge(structuredClone(DEFAULT_SCHEMA), user);
    }
    return this._schema;
  }

  // The branches that count as the main line: lanes.main_branches, else main, master and whatever
  // the remote calls its default (develop, trunk).
  mainBranches() {
    const set = this.schema.lanes?.main_branches;
    if (Array.isArray(set) && set.length) return set.map(String);
    const head = (this.git(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']) || '').replace(/^origin\//, '').trim();
    return [...new Set([head, 'main', 'master'].filter(Boolean))];
  }
  // The same, as refs to look for a merge base with, the remote's copy first.
  mainRefs() { return [...new Set(['origin/HEAD', ...this.mainBranches().map((b) => `origin/${b}`), ...this.mainBranches()])]; }

  // ---------- nodes ----------
  nodeFile(id, archived = false) { return path.join(archived ? this.archiveDir : this.nodesDir, `${id}.md`); }

  loadNodes(includeArchived = true) {
    if (this._nodes) return this._nodes;
    const map = new Map();
    for (const [dir, archived] of [[this.nodesDir, false], [this.archiveDir, true]]) {
      if (!fs.existsSync(dir)) continue;
      if (archived && !includeArchived) continue;
      for (const f of fs.readdirSync(dir)) {
        if (!f.endsWith('.md')) continue;
        const { data, body } = parseFrontmatter(fs.readFileSync(path.join(dir, f), 'utf8'));
        const id = data.id || f.slice(0, -3);
        map.set(id, normalizeNode({ ...data, id }, body, archived));
      }
    }
    this._nodes = map;
    return map;
  }

  get(id) { return this.loadNodes().get(id); }
  require(id) {
    const n = this.get(id);
    if (!n) throw new UserError(`No neuron with id "${id}". Try: neurolane search <words>`);
    return n;
  }

  saveNode(node) {
    const { body, _archived, ...data } = node;
    const clean = Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined));
    const file = this.nodeFile(node.id, _archived);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, stringifyFrontmatter(orderNode(clean), body || ''));
    if (this._nodes) this._nodes.set(node.id, node);
  }

  deleteNodeFile(id) {
    for (const archived of [false, true]) {
      const f = this.nodeFile(id, archived);
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }
    if (this._nodes) this._nodes.delete(id);
  }

  archiveNode(id) {
    const n = this.require(id);
    const from = this.nodeFile(id, false);
    n.lifecycle = 'archived';
    n._archived = true;
    this.saveNode(n);
    if (fs.existsSync(from)) fs.unlinkSync(from);
  }

  children(id, { all = false } = {}) {
    return [...this.loadNodes().values()].filter((n) => n.parent === id && (all || isLive(n)));
  }

  // ---------- synapses ----------
  synFile() { return path.join(this.dir, 'synapses.yaml'); }
  loadSynapses() {
    if (this._syn) return this._syn;
    const f = this.synFile();
    const data = fs.existsSync(f) ? parseYaml(fs.readFileSync(f, 'utf8')) || {} : {};
    this._syn = (data.synapses || []).map((s) => ({ ...s }));
    return this._syn;
  }
  saveSynapses() {
    const header = '# Influence links between neurons. Managed by `node brain/neurolane.mjs link`; safe to edit by hand.\n';
    fs.writeFileSync(this.synFile(), header + stringifyYaml({ synapses: this.loadSynapses() }));
  }
  synKey(s) { return `${s.from}|${s.type}|${s.to}`; }

  // ---------- lanes ----------
  laneFile(name) { return path.join(this.lanesDir, `${name}.yaml`); }
  loadLane(name) {
    const f = this.laneFile(name);
    return fs.existsSync(f) ? parseYaml(fs.readFileSync(f, 'utf8')) : null;
  }
  saveLane(lane) {
    fs.mkdirSync(this.lanesDir, { recursive: true });
    fs.writeFileSync(this.laneFile(lane.name), stringifyYaml(lane));
    this.onSaveLane?.(lane); // the CLI publishes it to the shared registry (peers.mjs)
  }
  listLanes() {
    if (!fs.existsSync(this.lanesDir)) return [];
    return fs.readdirSync(this.lanesDir).filter((f) => f.endsWith('.yaml')).map((f) => this.loadLane(f.slice(0, -5)));
  }

  // ---------- state (short-term memory, not committed) ----------
  // What an agent has been shown belongs to its own session: a new session, or one running beside
  // it, has seen none of it. Commands run by hand share one file.
  get stateFile() { return path.join(this.stateDir, this.session ? `activation-${hash(this.session)}.json` : 'activation.json'); }
  loadState() {
    const f = this.stateFile;
    try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return { turn: 0, nodes: {} }; }
  }
  saveState(st) {
    fs.mkdirSync(this.stateDir, { recursive: true });
    if (!fs.existsSync(this.stateFile)) { // a new session: forget sessions that ended days ago
      for (const x of fs.readdirSync(this.stateDir)) { const p = path.join(this.stateDir, x); if (/^activation-/.test(x) && Date.now() - fs.statSync(p).mtimeMs > 3 * 864e5) fs.rmSync(p, { force: true }); }
    }
    fs.writeFileSync(this.stateFile, JSON.stringify(st, null, 1));
  }

  // ---------- git ----------
  git(args) {
    // Big repos list more than Node's 1 MiB default buffer (ls-files of 15k files): never cut them off.
    try { return execFileSync('git', args, { cwd: this.root, encoding: 'utf8', maxBuffer: 256 << 20, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
    catch { return null; }
  }
  branch() { return process.env.NEUROLANE_BRANCH || this.git(['symbolic-ref', '--short', 'HEAD']) || this.git(['rev-parse', '--abbrev-ref', 'HEAD']) || 'local'; }
  laneName(branch = this.branch()) { return branch.replace(/[^A-Za-z0-9._-]+/g, '-'); }
  invalidate() { this._nodes = null; this._syn = null; }
}

export class UserError extends Error {}

export const isLive = (n) => !['obsolete', 'archived'].includes(n.lifecycle);

function normalizeNode(data, body, archived) {
  const n = { ...data, body: body || '' };
  n.kind ??= 'task';
  n.lifecycle ??= 'active';
  n.version ??= 1;
  n.summary ??= '';
  n.receptors = { terms: [], symbols: [], paths: [], ...(n.receptors || {}) };
  for (const k of ['terms', 'symbols', 'paths']) if (!Array.isArray(n.receptors[k])) n.receptors[k] = n.receptors[k] ? [n.receptors[k]] : [];
  n.facets ??= [];
  n.refs ??= [];
  n.tags ??= [];
  if (archived) n._archived = true;
  return n;
}

const ORDER = ['id', 'kind', 'title', 'parent', 'lifecycle', 'status', 'lane', 'provisional', 'pending_removal', 'version',
  'created', 'updated', 'summary', 'on_fire', 'facts', 'receptors', 'fires_on', 'pin_on', 'must_change', 'threshold', 'facets', 'refs', 'tags', 'owner',
  'metrics', 'superseded_by', 'replaces', 'deprecation_reason', 'children_hash', 'changelog'];
function orderNode(d) {
  const out = {};
  for (const k of ORDER) if (k in d) out[k] = d[k];
  for (const k of Object.keys(d)) if (!(k in out)) out[k] = d[k];
  return out;
}

function deepMerge(a, b) {
  for (const [k, v] of Object.entries(b || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && a[k] && typeof a[k] === 'object' && !Array.isArray(a[k])) deepMerge(a[k], v);
    else a[k] = v;
  }
  return a;
}

// Section of a node body: "## Digest" etc.
export function section(body, name) {
  const re = new RegExp(`^##\\s+${name}\\s*$`, 'im');
  const m = body.match(re);
  if (!m) return '';
  const rest = body.slice(m.index + m[0].length);
  const next = rest.search(/^##\s+/m);
  return (next === -1 ? rest : rest.slice(0, next)).trim();
}

// Glob matcher supporting **, *, ? (path separators normalised to /).
// Compiled once per glob: hooks match every file against every neuron's paths, and compiling the
// same pattern thousands of times made a prompt on a big repo take seconds.
const GLOB_CACHE = new Map();
export function globToRegex(glob) {
  let hit = GLOB_CACHE.get(glob);
  if (!hit) { hit = compileGlob(glob); if (GLOB_CACHE.size > 5000) GLOB_CACHE.clear(); GLOB_CACHE.set(glob, hit); }
  return hit;
}
function compileGlob(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') { re += glob[i + 2] === '/' ? '(?:.*/)?' : '.*'; i += glob[i + 2] === '/' ? 2 : 1; }
      else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}
export const globMatch = (glob, p) => globToRegex(glob).test(p.replace(/\\/g, '/'));

export const approxTokens = (s) => Math.ceil(String(s).length / 4);
