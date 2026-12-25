// Peers as links: a peer is a repo URL and a ref, never a copy of its ecosystem. When a join
// needs it, only the peer's brain/ecosystem/ folder is fetched (sparse, shallow) into a cache
// outside this repo, keyed by commit, so the same commit is never fetched twice and joins work
// offline from the last fetch. Pinned to a commit by default; `eco peers update` moves the pin.
//
// A repo with no ecosystem is "unmapped". An agent may map it from its code into the cache
// (`eco peer map`): that map is "inferred", never written into the other team's repo, and the
// repo's own ecosystem replaces it as soon as one is published.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { hash } from './store.mjs';

const HOSTS = /^(github\.com|gitlab\.com|bitbucket\.org)\//;
export const isLink = (loc) => typeof loc === 'string' && (/^(https?:\/\/|git@|ssh:\/\/|file:\/\/)/.test(loc) || HOSTS.test(loc));
export const gitUrl = (repo) => (HOSTS.test(repo) ? `https://${repo.replace(/\.git$/, '')}.git` : repo);
export function parseLink(s) {
  const i = String(s).lastIndexOf('#');
  return i > 0 ? { repo: s.slice(0, i), ref: s.slice(i + 1) } : { repo: String(s) };
}

export const cacheRoot = () => process.env.NEUROLANE_CACHE || path.join(os.homedir(), '.cache', 'neurolane', 'peers');
export const linkDir = (repo) => path.join(cacheRoot(), hash(gitUrl(repo)));
export const inferredDir = (repo) => path.join(linkDir(repo), 'inferred');
const SHA = /^[0-9a-f]{7,40}$/;

const git = (args, cwd) => execFileSync('git', args, {
  cwd, encoding: 'utf8', timeout: 120000, maxBuffer: 256 << 20, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1' },
}).trim();

// The commit a ref points at now, from the remote (no clone).
export function remoteHead(repo, ref) {
  if (ref && SHA.test(ref) && ref.length === 40) return ref;
  const out = git(['ls-remote', gitUrl(repo), ref || 'HEAD']);
  const lines = out.split('\n').filter(Boolean);
  const line = lines.find((l) => l.endsWith(`refs/heads/${ref}`)) || lines.find((l) => l.endsWith(`refs/tags/${ref}`)) || lines[0];
  if (!line) throw new Error(`${ref || 'HEAD'} not found in ${repo}`);
  return line.split(/\s+/)[0];
}

// Fetch brain/ecosystem/ at one commit into the cache. Returns the folder, or null when the
// repo has none at that commit (the result is cached too).
export function fetchEco(repo, commit) {
  const dir = path.join(linkDir(repo), commit);
  const meta = path.join(dir, 'meta.json');
  if (fs.existsSync(meta)) return JSON.parse(fs.readFileSync(meta, 'utf8')).mapped ? path.join(dir, 'ecosystem') : null;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'neurolane-peer-'));
  try {
    git(['init', '-q'], tmp);
    git(['remote', 'add', 'origin', gitUrl(repo)], tmp);
    git(['sparse-checkout', 'set', '--no-cone', '/brain/ecosystem/'], tmp);
    git(['-c', 'protocol.version=2', 'fetch', '-q', '--depth', '1', '--filter=blob:none', 'origin', commit], tmp);
    git(['checkout', '-q', 'FETCH_HEAD'], tmp);
    const src = path.join(tmp, 'brain', 'ecosystem');
    const mapped = fs.existsSync(path.join(src, 'service.yaml')) || fs.existsSync(path.join(src, 'card.json'));
    fs.mkdirSync(dir, { recursive: true });
    if (mapped) fs.cpSync(src, path.join(dir, 'ecosystem'), { recursive: true });
    fs.writeFileSync(meta, JSON.stringify({ repo, commit, mapped, fetched: new Date().toISOString() }));
    return mapped ? path.join(dir, 'ecosystem') : null;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// The whole code of a repo at one commit, for questions about a repo that isn't cloned (`ask --repo`).
// Only the newest commit asked about is kept. The code is read, never run: links in it are checked out as plain files,
// so none can point outside the copy, and no hook or submodule comes along.
export function fetchRepo(repo, ref) {
  if (/^-/.test(repo) || ref && !/^[\w][\w./-]*$/.test(ref)) throw new Error('not a repo link or ref');
  const base = path.join(linkDir(repo), 'code');
  let commit, note = '';
  try { commit = remoteHead(repo, ref); } catch (e) {
    let last = null;
    try { last = JSON.parse(fs.readFileSync(path.join(base, 'last.json'), 'utf8')); } catch { /* never fetched */ }
    if (!last || !fs.existsSync(path.join(base, last.commit)) || (last.ref || '') !== (ref || '')) throw new Error(`cannot read ${repo}: ${firstLine(e)}`);
    return { dir: path.join(base, last.commit), commit: last.commit, note: 'offline: the copy fetched earlier' };
  }
  const dir = path.join(base, commit);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(base, { recursive: true });
    const tmp = fs.mkdtempSync(path.join(base, 'tmp-'));
    try {
      git(['init', '-q', '--template='], tmp);
      git(['config', 'core.symlinks', 'false'], tmp);
      git(['config', 'core.hooksPath', '/dev/null'], tmp);
      git(['remote', 'add', 'origin', gitUrl(repo)], tmp);
      git(['fetch', '-q', '--depth', '1', '--no-tags', '--no-recurse-submodules', 'origin', commit], tmp);
      git(['checkout', '-q', 'FETCH_HEAD'], tmp);
      try { fs.renameSync(tmp, dir); } catch (e) { if (!fs.existsSync(dir)) throw e; } // another session fetched it meanwhile
    } catch (e) { throw new Error(`cannot fetch ${repo}: ${firstLine(e)}`); } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    for (const d of fs.readdirSync(base)) if (/^[0-9a-f]{40}$/.test(d) && d !== commit) fs.rmSync(path.join(base, d), { recursive: true, force: true });
    note = 'fetched now';
  }
  fs.writeFileSync(path.join(base, 'last.json'), JSON.stringify({ commit, ref: ref || '' }));
  return { dir, commit, note };
}

// The newest commit already in the cache, for working offline.
function lastCached(repo) {
  const d = linkDir(repo);
  if (!fs.existsSync(d)) return null;
  const metas = fs.readdirSync(d).map((c) => path.join(d, c, 'meta.json')).filter((f) => fs.existsSync(f)).map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
  return metas.sort((a, b) => String(b.fetched).localeCompare(String(a.fetched)))[0] || null;
}

// Resolve a link to an ecosystem folder. status: resolved | cached (offline) | inferred |
// unmapped | unresolved. A pin is used as is; without one the ref is read from the remote.
export function resolveLink(entry) {
  const { repo, ref, pin } = entry;
  let commit = pin, note;
  if (!commit) {
    try { commit = remoteHead(repo, ref); } catch (e) {
      const c = lastCached(repo);
      if (!c) return { status: 'unresolved', note: firstLine(e) };
      commit = c.commit; note = `offline: using cached ${commit.slice(0, 7)}`;
    }
  }
  let dir;
  try { dir = fetchEco(repo, commit); } catch (e) {
    const c = lastCached(repo);
    if (!c?.mapped) return inferredOr({ status: 'unresolved', commit, note: firstLine(e) }, repo);
    return { status: 'cached', commit: c.commit, dir: path.join(linkDir(repo), c.commit, 'ecosystem'), note: `cannot reach ${repo}: using cached ${c.commit.slice(0, 7)}` };
  }
  if (dir) return { status: note ? 'cached' : 'resolved', commit, dir, note };
  return inferredOr({ status: 'unmapped', commit, note: 'no brain/ecosystem in that repo' }, repo);
}

function inferredOr(r, repo) {
  const d = inferredDir(repo);
  if (fs.existsSync(path.join(d, 'service.yaml'))) return { ...r, status: 'inferred', dir: d, note: `${r.note}; using the map inferred from its code` };
  return r;
}

const firstLine = (e) => String(e.stderr || e.message || e).split('\n').find((l) => l.trim()) || 'failed';
