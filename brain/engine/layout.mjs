// Repo layout: where code lives, how files are named and where tests go. `layout` records it
// as a facet neuron so agents follow the target repo's structure, and newFileAdvice() warns
// when an edit creates a file that no neuron covers, naming the existing files to extend.
import fs from 'node:fs';
import path from 'node:path';
import { isLive, globMatch, today } from './store.mjs';
import { parseWeighted } from './graph.mjs';

export const LAYOUT_ID = 'facet.layout';
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', 'out', 'coverage', 'vendor', 'target', '.next', '__pycache__', '.venv', 'venv']);
const TEST_RE = /(^|\/)(__tests__|tests?|spec|specs)\/|[._-](test|spec)\.[^./]+$|(^|\/)test_[^/]+\.py$|_test\.go$/;

// Checked-out git submodules of the repo, as paths from its root.
export function submodulePaths(brain) {
  if (!fs.existsSync(path.join(brain.root, '.gitmodules'))) return []; // no submodules: skip a git call
  return (brain.git(['config', '-f', '.gitmodules', '--get-regexp', '^submodule\\..*\\.path$']) || '')
    .split('\n').map((l) => l.split(/\s+/).slice(1).join(' '))
    .filter((d) => d && fs.existsSync(path.join(brain.root, d, '.git')));
}

// Files of the repo the user wrote: git-tracked plus untracked-but-not-ignored, without the brain
// itself and agent setup folders, including the files of checked-out submodules (the root repo
// lists a submodule only as one entry). Falls back to a filesystem walk outside git.
export function repoFiles(brain) {
  const exempt = (f) => f.startsWith('brain/') || /^\.(claude|agents|gemini)\//.test(f) || f.startsWith('.github/skills/');
  const list = (dir) => brain.git(['-C', path.join(brain.root, dir), 'ls-files', '--cached', '--others', '--exclude-standard']);
  // Without git (or when git fails for one submodule): the files on disk, minus build folders.
  const walk = (dir, rel, files) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return files; }
    for (const e of entries) {
      if (SKIP_DIRS.has(e.name)) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), r, files); else if (e.isFile()) files.push(r);
    }
    return files;
  };
  const out = list('');
  if (out == null) return walk(brain.root, '', []).filter((f) => !exempt(f));
  const subs = submodulePaths(brain);
  const files = out.split('\n').filter((f) => f && !subs.includes(f));
  for (const s of subs) {
    const sub = list(s);
    if (sub != null) files.push(...sub.split('\n').filter(Boolean).map((f) => `${s}/${f}`));
    else walk(path.join(brain.root, s), s, files); // never an empty submodule because git failed
  }
  return [...new Set(files)].filter((f) => !exempt(f));
}

const dirOf = (f) => (f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '.');
const baseOf = (f) => f.slice(f.lastIndexOf('/') + 1);
const extOf = (f) => { const b = baseOf(f); const i = b.lastIndexOf('.'); return i > 0 ? b.slice(i) : ''; };
const stemOf = (f) => baseOf(f).replace(/\.[^.]+$/, '').replace(/[._-](test|spec)$/, '').replace(/^test_/, '').replace(/_test$/, '');

export function namingStyle(name) {
  const s = stemOf(name).replace(/\..*$/, '');
  if (/^[a-z0-9]+(-[a-z0-9]+)+$/.test(s)) return 'kebab-case';
  if (/^[a-z0-9]+(_[a-z0-9]+)+$/.test(s)) return 'snake_case';
  if (/^[A-Z][a-zA-Z0-9]*$/.test(s) && /[a-z]/.test(s)) return 'PascalCase';
  if (/^[a-z][a-z0-9]*[A-Z][a-zA-Z0-9]*$/.test(s)) return 'camelCase';
  return null; // one lowercase word fits every style
}

const top = (counts, n = 1) => Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, n);
const tally = (list) => list.reduce((m, k) => (k ? ((m[k] = (m[k] || 0) + 1), m) : m), {});

export function dominantNaming(files) {
  const [best] = top(tally(files.map(namingStyle)));
  return best && best[1] >= 2 ? best[0] : null;
}

// Where tests sit relative to the code they test.
export function testPlacement(files) {
  const tests = files.filter((f) => TEST_RE.test(f));
  if (!tests.length) return null;
  const kinds = tally(tests.map((t) => {
    if (/(^|\/)__tests__\//.test(t)) return '__tests__ folders beside the code';
    const m = t.match(/^(.*?)(^|\/)(tests?|spec|specs)\//);
    if (m) return `a separate ${m[1] ? `${m[1]}/` : ''}${m[3]}/ tree`;
    return 'next to the code they test';
  }));
  const [[where]] = top(kinds);
  const suffix = top(tally(tests.map((t) => (t.match(/[._-](test|spec)\.[^./]+$/)?.[0]) || (/_test\.go$/.test(t) ? '_test.go' : /(^|\/)test_[^/]+\.py$/.test(t) ? 'test_*.py' : null))))[0]?.[0];
  return { where, suffix, example: tests.find((t) => !suffix || t.includes(suffix.replace('*', ''))) || tests[0], count: tests.length };
}

export function analyzeLayout(files) {
  const byTop = {};
  for (const f of files) (byTop[f.includes('/') ? f.split('/')[0] : '.'] ||= []).push(f);
  const folders = top(Object.fromEntries(Object.entries(byTop).map(([k, v]) => [k, v.length])), 8).map(([dir, count]) => {
    const fs_ = byTop[dir];
    const exts = top(tally(fs_.map(extOf)), 2).map(([e]) => e).filter(Boolean);
    const subdirs = top(tally(fs_.filter((f) => f.split('/').length > 2).map((f) => f.split('/')[1])), 4).map(([d]) => d);
    return { dir, count, exts, naming: dominantNaming(fs_), subdirs };
  });
  return { total: files.length, folders, naming: dominantNaming(files), tests: testPlacement(files) };
}

export function formatLayout(a) {
  const short = [];
  const fl = a.folders.filter((f) => f.dir !== '.').slice(0, 5).map((f) => `${f.dir}/ (${f.count}${f.exts.length ? ` ${f.exts.join(' ')}` : ''})`);
  if (fl.length) short.push(`Code lives in ${fl.join(', ')}.`);
  if (a.naming) short.push(`Files are ${a.naming}.`);
  if (a.tests) short.push(`Tests sit in ${a.tests.where}${a.tests.suffix ? ` as *${a.tests.suffix.replace('*', '')}` : ''} (e.g. ${a.tests.example}).`);
  short.push('Put new files beside their siblings and match them.');
  const detail = [`${a.total} files.`];
  for (const f of a.folders) {
    detail.push(`- ${f.dir === '.' ? '(root)' : `${f.dir}/`}: ${f.count} files${f.exts.length ? `, mostly ${f.exts.join(', ')}` : ''}${f.naming ? `, ${f.naming}` : ''}${f.subdirs.length ? `; subfolders ${f.subdirs.join(', ')}` : ''}`);
  }
  if (a.tests) detail.push(`- tests: ${a.tests.count} files, ${a.tests.where}${a.tests.suffix ? `, named *${a.tests.suffix.replace('*', '')}` : ''}`);
  return { onFire: short.join(' '), digest: detail.join('\n') };
}

// Create or refresh the layout facet. It describes the repo as it is, so it is never provisional.
export function writeLayout(brain, a) {
  const { onFire, digest } = formatLayout(a);
  const prev = brain.get(LAYOUT_ID);
  const root = [...brain.loadNodes().values()].find((n) => n.kind === 'vision');
  const n = prev || {
    id: LAYOUT_ID, kind: 'facet', title: 'Repo layout and conventions', parent: root?.id, lifecycle: 'active', version: 0, created: today(),
    summary: 'Where code lives in this repo, how files are named and where tests go. Follow it when a change needs a new file; refresh it with `neurolane layout --write`.',
    receptors: { terms: ['layout', 'repo structure', 'folder structure', 'conventions', 'naming', 'new file', 'where should'], symbols: [], paths: [] },
    refs: [], tags: [], facets: [], body: '',
  };
  n.on_fire = onFire;
  n.body = `## Digest\n\n${digest}\n\n## Body\n\nGenerated by \`neurolane layout --write\` from git ls-files. Edit the summary freely; the digest and on_fire are rewritten on refresh.\n`;
  n.version = (n.version || 0) + 1;
  n.updated = today();
  if (prev) n.changelog = [...(n.changelog || []), `${today()} v${n.version}: layout refreshed`];
  brain.saveNode(n);
  return n;
}

const pathGlobs = (n) => (n.receptors?.paths || []).map((p) => parseWeighted(p, 1).term);
const refPaths = (n) => (n.refs || []).map((r) => String(r).split('#')[0]).filter((r) => r && !/^[a-z]+:\/\//i.test(r));
export const covers = (n, rel) => pathGlobs(n).some((g) => globMatch(g, rel)) || refPaths(n).includes(rel);

// A file the agent is about to create, or just created. Empty when a neuron already covers it.
export function newFileAdvice(brain, rel, files = repoFiles(brain)) {
  const live = [...brain.loadNodes().values()].filter(isLive);
  const others = files.filter((f) => f !== rel);
  // Same name once copy markers, separators and case are stripped: userRoutes2 ~ user-routes.
  const core = (f) => stemOf(f).replace(/^([Nn]ew|[Oo]ld|[Cc]opy|[Tt]mp)([-_]|(?=[A-Z]))/, '').toLowerCase()
    .replace(/([_-](new|old|copy|tmp)|[_-]?v?\d+)$/, '').replace(/[-_.]/g, '');
  // Or a sibling whose whole name (two or more words) is inside the new one: OtpRateLimitFilter
  // beside RateLimitingFilter, SipDueReminderService beside ReminderService.
  const words = (f) => new Set(stemOf(f).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1).map((w) => w.replace(/(ing|ed|es|s)$/, '')));
  const mine = words(rel);
  // Tests are named after what they test (GoalServiceTest beside GoalService), so they're left out.
  const isTest = (f) => TEST_RE.test(f) || /(Test|Tests|Spec|IT)$/.test(stemOf(f));
  const inside = (f) => { const w = words(f); return w.size >= 2 && [...w].every((x) => mine.has(x)); };
  const look = others.filter((f) => extOf(f) === extOf(rel) && ((core(f) === core(rel) && core(rel).length > 2)
    || (dirOf(f) === dirOf(rel) && !isTest(rel) && !isTest(f) && inside(f)))).slice(0, 3);
  // A covered file is planned, unless it copies an existing one (foo2.ts, new_foo.ts, foo-v2.ts).
  if (live.some((n) => covers(n, rel)) && !look.length) return '';
  let dir = dirOf(rel);
  let siblings = others.filter((f) => dirOf(f) === dir);
  let near = dir;
  while (!siblings.length && near !== '.') { near = dirOf(near); siblings = others.filter((f) => near === '.' ? !f.includes('/') : f.startsWith(`${near}/`)); }
  const owners = near === '.' ? [] : live.filter((n) => n.kind !== 'facet' && siblings.some((s) => covers(n, s))).slice(0, 3);
  const style = namingStyle(rel);
  const sibStyle = dominantNaming(siblings);
  // At the repo root, the folders say more about structure than the loose root files.
  if (near === '.') siblings = [...new Set(others.filter((f) => f.includes('/') && !f.startsWith('.')).map((f) => `${f.split('/')[0]}/`))];
  const lines = [look.length && live.some((n) => covers(n, rel))
    ? `[brain] New file ${rel} looks like a copy of existing code.`
    : `[brain] New file ${rel} is not covered by any neuron. Before keeping it, check whether existing code should hold this instead.`];
  if (look.length) lines.push(`- Looks like an existing file: ${look.join(', ')}. Extend that one rather than adding a copy.`);
  if (owners.length) lines.push(`- Neurons owning this area: ${owners.map((n) => `${n.id} (code: ${pathGlobs(n).concat(refPaths(n)).slice(0, 3).join(', ')})`).join('; ')}.`);
  if (near !== dir) lines.push(`- ${dir}/ is a new folder. Nearest existing code is in ${near === '.' ? 'the repo root' : `${near}/`}: does it belong there?`);
  if (siblings.length) lines.push(`- ${near === '.' ? 'Existing top-level folders' : `Existing files ${near === dir ? 'beside it' : 'nearby'}`}: ${siblings.slice(0, 6).join(', ')}${siblings.length > 6 ? ` (+${siblings.length - 6} more)` : ''}.`);
  if (sibStyle && style && style !== sibStyle) lines.push(`- Naming: siblings are ${sibStyle}, this file is ${style}.`);
  const lay = brain.get(LAYOUT_ID);
  if (lay?.on_fire) lines.push(`- Repo layout: ${lay.on_fire}`);
  lines.push(`If a new file is right, add it to the owning neuron's --paths (neurolane update <id> --paths ...).`);
  return lines.join('\n');
}

// New files a lane created that still exist and that no live neuron covers.
export function uncoveredNewFiles(brain, lane) {
  const live = [...brain.loadNodes().values()].filter(isLive);
  return (lane.created || []).filter((f) => fs.existsSync(path.join(brain.root, f)) && !live.some((n) => covers(n, f)));
}
