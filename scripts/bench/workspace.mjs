// Clean, throwaway copies of a target repo with one neurolane version installed (or none).
// A copy is a `git clone --shared` of the target's HEAD (and of each submodule at the
// commit the target records), so it costs seconds and never touches the target itself.
// Zero dependencies.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { parseFrontmatter } from '../../brain/engine/yaml.mjs';

export const NONE = 'none';
// Same knowledge as the brain, without neurolane: every neuron's summary, current state and
// code paths written into one always-loaded CLAUDE.md. Separates content from delivery.
export const FLAT = 'flat-docs';
// A neurolane version with its Claude hooks removed (CLI and protocol only): "v0.4.1+nohooks".
export const NOHOOKS = '+nohooks';
export const isRef = (v) => v !== NONE && v !== FLAT;
export const refOf = (v) => v.replace(NOHOOKS, '');
const ENGINE_PARTS = ['brain/neurolane.mjs', 'brain/engine', 'brain/setup', 'brain/git-hooks', 'brain/README.md'];
const BEGIN = '<!-- neurolane:begin';
const END = '<!-- neurolane:end -->';
const LEGACY_HEADING = '# Working in this repo: the brain comes first';
const ID = ['-c', 'user.name=neurolane-bench', '-c', 'user.email=bench@neurolane.invalid'];

export const git = (cwd, args, opts = {}) => execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', maxBuffer: 1 << 28, ...opts }).replace(/\s+$/, ''); // trimEnd only: porcelain lines start with a space
const tryGit = (cwd, args) => { try { return git(cwd, args); } catch { return null; } };

// Submodule paths the target declares, with the commit it records for each.
export function submodules(repo) {
  if (!fs.existsSync(path.join(repo, '.gitmodules'))) return [];
  const out = tryGit(repo, ['config', '-f', '.gitmodules', '--get-regexp', '^submodule\\..*\\.path$']) || '';
  return out.split('\n').filter(Boolean).map((l) => l.split(/\s+/).slice(1).join(' ')).map((p) => ({
    path: p,
    commit: tryGit(repo, ['rev-parse', `HEAD:${p}`]),
  }));
}

// Every git repo in a workspace: the top one ('') and each populated submodule.
export function repos(dir) {
  return ['', ...submodules(dir).map((s) => s.path).filter((p) => fs.existsSync(path.join(dir, p, '.git')))];
}

function populateSubmodules(source, dir) {
  for (const s of submodules(source)) {
    const src = path.join(source, s.path);
    if (!fs.existsSync(path.join(src, '.git'))) continue; // not checked out in the target either
    const dst = path.join(dir, s.path);
    fs.rmSync(dst, { recursive: true, force: true });
    git(dir, ['clone', '-q', '--shared', src, dst]);
    if (s.commit && tryGit(dst, ['cat-file', '-e', `${s.commit}^{commit}`]) !== null) git(dst, ['checkout', '-q', '--detach', s.commit]);
  }
}

// Remove every trace of neurolane: brain/, its instruction blocks, hooks, commands, skills.
export function stripNeurolane(dir) {
  fs.rmSync(path.join(dir, 'brain'), { recursive: true, force: true });
  stripInstructions(dir);
  for (const f of ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md']) {
    const p = path.join(dir, f);
    if (fs.existsSync(p) && !fs.readFileSync(p, 'utf8').trim()) fs.rmSync(p);
  }
  for (const rel of ['.claude/settings.json', '.codex/hooks.json', '.gemini/settings.json']) stripHooks(path.join(dir, rel));
  for (const d of ['.claude/commands', '.agents/skills', '.gemini/skills', '.github/skills']) {
    const p = path.join(dir, d);
    if (!fs.existsSync(p)) continue;
    for (const f of fs.readdirSync(p)) if (f.startsWith('brain-')) fs.rmSync(path.join(p, f), { recursive: true, force: true });
  }
}

// Take neurolane's hooks out of one agent hook config; keep the rest, or drop an emptied file.
function stripHooks(settings) {
  if (fs.existsSync(settings)) {
    const cur = JSON.parse(fs.readFileSync(settings, 'utf8'));
    for (const [ev, list] of Object.entries(cur.hooks || {})) {
      cur.hooks[ev] = list.filter((x) => !JSON.stringify(x).includes('neurolane.mjs'));
      if (!cur.hooks[ev].length) delete cur.hooks[ev];
    }
    if (cur.hooks && !Object.keys(cur.hooks).length) delete cur.hooks;
    if (Object.keys(cur).length) fs.writeFileSync(settings, `${JSON.stringify(cur, null, 2)}\n`); else fs.rmSync(settings);
  }
}

// Swap the engine in dir/brain for the one a neurolane git ref ships, keeping the
// target's own knowledge (nodes, synapses, schema, ecosystem), then rebuild and install.
export function installVersion(dir, neurolaneRepo, ref) {
  const brain = path.join(dir, 'brain');
  if (!fs.existsSync(path.join(brain, 'nodes'))) throw new Error(`${dir} has no brain/nodes: map the target with neurolane first (or bench only "${NONE}").`);
  for (const p of ENGINE_PARTS) fs.rmSync(path.join(dir, p), { recursive: true, force: true });
  for (const p of ['index.json', 'receptors.json', '.state', 'viewer.html']) fs.rmSync(path.join(brain, p), { recursive: true, force: true });
  const tar = path.join(os.tmpdir(), `neurolane-bench-${process.pid}-${Date.now()}.tar`);
  const have = ENGINE_PARTS.filter((p) => tryGit(neurolaneRepo, ['cat-file', '-e', `${ref}:${p}`]) !== null);
  git(neurolaneRepo, ['archive', '--format=tar', '-o', tar, ref, ...have]);
  execFileSync('tar', ['-xf', tar, '-C', dir]);
  fs.rmSync(tar, { force: true });
  stripInstructions(dir);
  const cli = (...a) => spawnSync('node', ['brain/neurolane.mjs', ...a], { cwd: dir, encoding: 'utf8' });
  const built = cli('build');
  if (built.status !== 0) throw new Error(`neurolane ${ref} could not build this brain:\n${built.stderr || built.stdout}`);
  const inst = cli('install', '--target', 'claude');
  if (inst.status !== 0) throw new Error(`neurolane ${ref} install failed:\n${inst.stderr || inst.stdout}`);
  return cli('version').stdout.trim();
}

// Drop the previous version's protocol block so `install` writes this version's.
function stripInstructions(dir) {
  for (const f of ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md']) {
    const p = path.join(dir, f);
    if (!fs.existsSync(p)) continue;
    let s = fs.readFileSync(p, 'utf8');
    const b = s.indexOf(BEGIN), e = s.indexOf(END);
    if (b >= 0 && e > b) s = s.slice(0, b) + s.slice(e + END.length);
    const l = s.indexOf(LEGACY_HEADING);
    if (l >= 0) {
      const next = s.slice(l + LEGACY_HEADING.length).search(/\n# (?!#)/);
      s = s.slice(0, l) + (next >= 0 ? s.slice(l + LEGACY_HEADING.length + next + 1) : '');
    }
    fs.writeFileSync(p, s.trim() ? `${s.trim()}\n` : '');
  }
}

// A clean copy of target at dir with `version` installed, committed on branch `branch`
// so the agent's own changes are exactly the working-tree diff.
// overlay: a folder whose files are copied over the workspace before install (extra or
// edited neurons, an ecosystem) for every arm that gets the brain's knowledge.
// Keep only the commit under test: a clone also brings the target's other and newer branches,
// where an agent can read decisions and fixes made after the snapshot.
export function onlyThisCommit(repo) {
  const cur = tryGit(repo, ['symbolic-ref', '-q', 'HEAD']);
  for (const r of (tryGit(repo, ['remote']) || '').split('\n').filter(Boolean)) git(repo, ['remote', 'remove', r]);
  for (const ref of git(repo, ['for-each-ref', '--format=%(refname)']).split('\n').filter((x) => x && x !== cur)) git(repo, ['update-ref', '-d', ref]);
  git(repo, ['reflog', 'expire', '--expire=now', '--all']);
  for (const f of ['FETCH_HEAD', 'ORIG_HEAD']) fs.rmSync(path.join(repo, '.git', f), { force: true });
}

export function prepare({ target, dir, version, neurolaneRepo, branch = 'bench/run', overlay }) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  git(path.dirname(dir), ['clone', '-q', '--shared', path.resolve(target), dir]);
  git(dir, ['checkout', '-q', '-B', branch]);
  populateSubmodules(target, dir);
  for (const r of repos(dir)) onlyThisCommit(path.join(dir, r));
  if (overlay && version !== NONE) copyTree(overlay, dir);
  let installed = NONE;
  if (version === NONE) stripNeurolane(dir);
  else if (version === FLAT) { installed = flattenBrain(dir); }
  else {
    installed = installVersion(dir, neurolaneRepo, refOf(version));
    if (version.endsWith(NOHOOKS)) { removeHooks(dir); installed += NOHOOKS; }
  }
  // Arms without neurolane get none anywhere: a submodule's own brain goes too.
  if (version === NONE || version === FLAT) for (const r of repos(dir).filter(Boolean)) if (fs.existsSync(path.join(dir, r, 'brain', 'neurolane.mjs'))) stripNeurolane(path.join(dir, r));
  ignoreState(dir);
  // Commit in each submodule first (overlay files or a stripped brain), then the top repo.
  for (const r of repos(dir).filter(Boolean)) {
    const cwd = path.join(dir, r);
    if (!tryGit(cwd, ['status', '--porcelain'])) continue;
    git(cwd, [...ID, 'add', '-A']);
    git(cwd, [...ID, 'commit', '-q', '--no-verify', '-m', `bench: neurolane ${version}`]);
  }
  git(dir, [...ID, 'add', '-A']);
  git(dir, [...ID, 'commit', '-q', '--allow-empty', '--no-verify', '-m', `bench: neurolane ${version}`]);
  return { dir, version, installed, branch };
}

// A second session on the same repo (for parallel scenarios): a git worktree, so each
// session can see the other's open lanes, with its own submodule copies.
export function addWorktree(base, dir, branch, target) {
  fs.rmSync(dir, { recursive: true, force: true });
  git(base, ['worktree', 'add', '-q', '-b', branch, dir]);
  populateSubmodules(target, dir);
  return { dir, branch };
}

function copyTree(from, to) {
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name), b = path.join(to, e.name);
    if (e.isDirectory()) { fs.mkdirSync(b, { recursive: true }); copyTree(a, b); } else fs.copyFileSync(a, b);
  }
}

function removeHooks(dir) {
  const settings = path.join(dir, '.claude', 'settings.json');
  if (!fs.existsSync(settings)) return;
  const cur = JSON.parse(fs.readFileSync(settings, 'utf8'));
  delete cur.hooks;
  fs.writeFileSync(settings, `${JSON.stringify(cur, null, 2)}\n`);
}

// The brain's knowledge as one flat document: live neurons, grouped by kind.
export function flatDoc(brainDir) {
  const nodes = path.join(brainDir, 'nodes');
  const rows = [];
  for (const f of fs.readdirSync(nodes).filter((x) => x.endsWith('.md')).sort()) {
    let data;
    try { ({ data } = parseFrontmatter(fs.readFileSync(path.join(nodes, f), 'utf8'))); } catch { continue; }
    if (!data?.id || ['obsolete', 'archived'].includes(data.lifecycle)) continue;
    rows.push(data);
  }
  const kinds = [...new Set(rows.map((r) => r.kind || 'other'))];
  const out = ['# Project knowledge', '', 'What this system is made of, the rules it follows and where each part lives. Read the entries that relate to your task before searching the code.', ''];
  for (const k of kinds) {
    out.push(`## ${k}`, '');
    for (const r of rows.filter((x) => (x.kind || 'other') === k)) {
      const paths = [...(r.receptors?.paths || []), ...(r.refs || []).filter((x) => typeof x === 'string')];
      out.push(`### ${r.id}: ${r.title || ''}`.trim(), '', String(r.summary || '').trim());
      if (r.on_fire) out.push('', `Now: ${String(r.on_fire).trim()}`);
      if (paths.length) out.push('', `Code: ${paths.join(', ')}`);
      out.push('');
    }
  }
  return { text: out.join('\n'), neurons: rows.length };
}

// FLAT arm: write the flat document into CLAUDE.md, then remove neurolane itself.
function flattenBrain(dir) {
  const brain = path.join(dir, 'brain');
  if (!fs.existsSync(path.join(brain, 'nodes'))) throw new Error(`${dir} has no brain/nodes to flatten for ${FLAT}`);
  const { text, neurons } = flatDoc(brain);
  stripNeurolane(dir);
  const p = path.join(dir, 'CLAUDE.md');
  const cur = fs.existsSync(p) ? fs.readFileSync(p, 'utf8').trim() : '';
  fs.writeFileSync(p, `${cur ? `${cur}\n\n` : ''}${text}\n`);
  return `${FLAT} (${neurons} neurons)`;
}

// The agent's changes in every repo of a workspace as patches (repo path -> patch text),
// to replay one session's work on top of another's. Skips neurolane's own state.
export function diffPatches(dir) {
  const out = {};
  for (const r of repos(dir)) {
    const cwd = path.join(dir, r);
    git(cwd, ['add', '-A', '--', '.', ':(exclude)brain', ':(exclude).claude', ':(exclude)CLAUDE.md']);
    const p = tryGit(cwd, ['diff', '--cached', '--binary', 'HEAD', '--', '.', ':(exclude)brain', ':(exclude).claude', ':(exclude)CLAUDE.md']);
    git(cwd, ['reset', '-q']);
    if (p) out[r] = `${p}\n`;
  }
  return out;
}

// Apply patches from diffPatches; false when any repo's patch doesn't apply (a textual conflict).
export function applyPatches(dir, patches) {
  let ok = true;
  for (const [r, p] of Object.entries(patches)) {
    // --3way works through the index: stage this workspace's own changes first, or every file
    // both sessions touched reads "does not match index" and the merge fails without trying.
    git(path.join(dir, r), ['add', '-A', '--', '.', ':(exclude)brain', ':(exclude).claude', ':(exclude)CLAUDE.md']);
    const res = spawnSync('git', ['apply', '--3way', '--whitespace=nowarn', '-'], { cwd: path.join(dir, r), input: p, encoding: 'utf8' });
    if (res.status !== 0) ok = false;
  }
  for (const r of repos(dir)) tryGit(path.join(dir, r), ['reset', '-q']);
  return ok;
}

// Commit everything in every repo (between chain steps), so each step starts clean.
export function commitAll(dir, message) {
  for (const r of [...repos(dir)].reverse()) {
    const cwd = path.join(dir, r);
    git(cwd, [...ID, 'add', '-A']);
    tryGit(cwd, [...ID, 'commit', '-q', '--allow-empty', '--no-verify', '-m', message]);
  }
}

// HEAD of every repo in a workspace, and a soft reset back to it: after a chain of
// committed steps the working-tree diff is again everything the agents changed.
export const heads = (dir) => Object.fromEntries(repos(dir).map((r) => [r, git(path.join(dir, r), ['rev-parse', 'HEAD'])]));
export function softReset(dir, base) {
  for (const [r, sha] of Object.entries(base)) if (fs.existsSync(path.join(dir, r, '.git'))) git(path.join(dir, r), ['reset', '-q', '--soft', sha]);
  for (const r of repos(dir)) tryGit(path.join(dir, r), ['reset', '-q']);
}

function ignoreState(dir) {
  const gi = path.join(dir, 'brain', '.gitignore');
  if (!fs.existsSync(path.dirname(gi))) return;
  const cur = fs.existsSync(gi) ? fs.readFileSync(gi, 'utf8') : '';
  if (!/^\.state\/?$/m.test(cur)) fs.writeFileSync(gi, `${cur}${cur && !cur.endsWith('\n') ? '\n' : ''}.state/\n`);
}

// Files the agent changed, across the top repo and every submodule, relative to the
// workspace root: { path, status } with status A (new), M, D or R.
export function changedFiles(dir) {
  const out = [];
  for (const r of repos(dir)) {
    const cwd = path.join(dir, r);
    const s = tryGit(cwd, ['status', '--porcelain=v1', '-uall', '--ignore-submodules=all']) || '';
    for (const line of s.split('\n').filter(Boolean)) {
      const code = line.slice(0, 2);
      let p = line.slice(3);
      if (p.includes(' -> ')) p = p.split(' -> ')[1];
      p = p.replace(/^"|"$/g, '');
      const status = code === '??' || code.includes('A') ? 'A' : code.includes('D') ? 'D' : code.includes('R') ? 'R' : 'M';
      out.push({ path: r ? `${r}/${p}` : p, status });
    }
  }
  return out;
}

// All tracked files of the workspace (top repo and submodules), relative to its root.
export function trackedFiles(dir) {
  const out = [];
  for (const r of repos(dir)) {
    const s = tryGit(path.join(dir, r), ['ls-files']) || '';
    for (const p of s.split('\n').filter(Boolean)) out.push(r ? `${r}/${p}` : p);
  }
  return out;
}

// The committed (pre-agent) content of a workspace file, or null if it was new.
export function baseContent(dir, rel) {
  for (const r of repos(dir).filter(Boolean).sort((a, b) => b.length - a.length)) {
    if (rel.startsWith(`${r}/`)) { const v = tryGit(path.join(dir, r), ['show', `HEAD:${rel.slice(r.length + 1)}`]); return v; }
  }
  return tryGit(dir, ['show', `HEAD:${rel}`]);
}

// Does an identifier occur anywhere in the workspace (tracked or new files)?
export function symbolExists(dir, sym) {
  for (const r of repos(dir)) {
    const res = spawnSync('git', ['grep', '-q', '--untracked', '-w', '-F', '-e', sym], { cwd: path.join(dir, r) });
    if (res.status === 0) return true;
  }
  return false;
}
