// What a product keeps says what it should obviously do. A table with a required, unique email means:
// a record can be made, read, changed and removed; one without an email or with a taken one is refused;
// what points at a removed record is taken care of. Nobody writes that down, so nobody checks it.
// This module puts side by side, per table, what its declaration promises and every place that makes,
// reads, changes or removes its records, so an agent can derive the checks instead of searching.
// The checks themselves are ordinary tests in the project's own tools: `checks` runs them on the code
// as it is and on an older version. Failing on both is a bug nobody knew, failing only now a regression.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { UserError } from './store.mjs';
import { loadCodeIndex, bracketed } from './codeindex.mjs';
import { TESTY, resolveBase } from './review.mjs';
import { SKIP } from './habits.mjs';

const PAGE = 28_000;
// The usual ways to declare a stored column. A class with one of these is a table, and so is what
// inherits from it; a form or a serializer names its fields alike but stores nothing.
const PY_COL = /^\s+\w+\s*(?::[^=]+)?=\s*(?:(?:\w+\.)*models\.\w*(?:Field|Key)|(?:(?:db|sa|sqlalchemy|orm|sql)\.)?(?:Column|mapped_column))\(/;
const DECORATED = /^\s*@(?:Column|PrimaryGeneratedColumn|PrimaryColumn|ManyToOne|OneToMany|OneToOne|ManyToMany|Entity|Table|Id)\b/;
const TAGGED = /`[^`]*\b(?:gorm|xorm|db|bun|sql):"/;
const PY_BODY = /^\s+(\w+)\s*(?::[^=]+)?=\s*[\w.]*[A-Z]\w*\(/;
const CALL = /\b(?:\w*[tT]able|create_table|define)\s*\(\s*(['"`])(\w+)\1/;
const SQL = /\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?["'`[]?(?:\w+["'`\]]?\.["'`[]?)?(\w+)/i;
const PRISMA = /^\s*model\s+(\w+)\s*\{/;
const RULE = /unique|index|constraint|check|foreign/i;
const esc = (s) => s.replace(/[$.]/g, '\\$&');
const comment = (l) => /^\s*(#|\/\/|\*|\/\*|--)/.test(l);

// The part of a statement up to its closing bracket, as line numbers.
function block(lines, i, open = '(') {
  const text = lines.slice(i, i + 400).join('\n'), at = text.indexOf(open);
  if (at < 0) return i + 1;
  const body = open === '(' ? bracketed(text, at) : null;
  if (typeof body === 'string') return i + 1 + (text.slice(0, at + body.length + 1).match(/\n/g) || []).length;
  let d = 0; for (let k = at; k < text.length; k++) { if (text[k] === open) d++; else if (text[k] === (open === '{' ? '}' : ')') && !--d) return i + 1 + (text.slice(0, k).match(/\n/g) || []).length; }
  return i + 1;
}

function source(brain) {
  const code = loadCodeIndex(brain), files = new Map();
  for (const f of Object.keys(code.files)) {
    if (TESTY(f) || SKIP.test(f)) continue;
    try { files.set(f, fs.readFileSync(path.join(brain.root, f), 'utf8').split('\n')); } catch { /* gone */ }
  }
  return { code, files };
}

export function readTables(brain) {
  if (brain._tables) return brain._tables;
  const { code, files } = source(brain), found = [], classes = [];
  for (const [file, lines] of files) {
    const syms = (code.files[file].syms || []).filter((s) => s.kind !== 'file');
    for (const s of syms) {
      if (!/^\s*(?:export\s+|public\s+|abstract\s+|final\s+|data\s+|@\w+\s+)*(?:class|type|struct)\b/.test(lines[s.line - 1] || '')) continue;
      let end = s.end; while (end > s.line && !(lines[end - 1] || '').trim()) end--;
      const head = lines.slice(s.line - 1, Math.min(end, s.line + 6)).join(' ').match(/^[^({]*[({]?([^:{]*)/)?.[1] || '';
      const c = { name: s.name, file, line: s.line, end, bases: [...head.matchAll(/\b([A-Z]\w+)\b/g)].map((m) => m[1]), inner: syms.filter((x) => x !== s && x.line > s.line && x.end <= s.end && x.kind !== 'class') };
      if (syms.some((x) => x !== s && x.line < s.line && x.end >= s.end)) continue; // options inside a class, not a class of its own
      const depth = (l) => l.search(/\S/), own = Math.min(...lines.slice(s.line, end).filter((l) => l.trim() && !comment(l) && depth(l) > depth(lines[s.line - 1]) && /^\s+[\w@]+/.test(l)).map(depth), 99); // the head of a class can go on over several lines, indented deeper
      c.table = lines.slice(s.line, end).some((l) => (PY_COL.test(l) && depth(l) === own) || TAGGED.test(l)) || lines.slice(Math.max(0, s.line - 4), end).some((l) => DECORATED.test(l));
      classes.push(c);
    }
    lines.forEach((l, i) => {
      const m = l.match(SQL) || (PRISMA.test(l) && /\.prisma$/.test(file) ? l.match(PRISMA) : null), t = m ? null : `${l}\n${lines[i + 1] || ''}`.match(CALL);
      if (comment(l)) return;
      if (m) found.push({ name: m[1], file, line: i + 1, end: block(lines, i, PRISMA.test(l) ? '{' : '('), inner: [], bases: [] });
      else if (t && l.includes('(') && CALL.test(`${l}\n${lines[i + 1] || ''}`) && l.search(/[tT]able\s*\(|create_table|define\s*\(/) >= 0) {
        const end = /\bdo\b/.test(l) ? i + 1 + lines.slice(i + 1).findIndex((x) => /^\s*end\b/.test(x)) + 1 : block(lines, i);
        if (end - i > 2) found.push({ name: t[2], alias: l.match(/(\w+)\s*(?::[^=]+)?=\s*[\w.]*[tT]able\s*\(/)?.[1] || '', file, line: i + 1, end, inner: [], bases: [] });
      }
    });
  }
  // What inherits from a table is stored too. Two classes can share a name (a model and a form mixin):
  // the one meant is in this file, or where the import says, or nearest.
  const named = new Map(); for (const c of classes) (named.get(c.name) || named.set(c.name, []).get(c.name)).push(c);
  const base = (c, b) => {
    const xs = (named.get(b) || []).filter((x) => x !== c); if (xs.length < 2) return xs[0];
    const from = (files.get(c.file).join('\n').match(new RegExp(`(?:from\\s+([\\w.]+)\\s+import\\s+(?:\\([^)]*|[^\\n]*)|import[^;\\n]*from\\s+['"]([^'"]+)['"][^\\n]*)\\b${b}\\b`)) || []).slice(1).find(Boolean) || '';
    const near = (x) => { const p = x.file.split('/'), q = c.file.split('/'); let k = 0; while (k < p.length && p[k] === q[k]) k++; return (x.file === c.file ? 1000 : 0) + k + 10 * from.split(/[./]+/).filter((w) => w && x.file.replace(/\.\w+$/, '').split('/').includes(w)).length; };
    return xs.sort((x, y) => near(y) - near(x))[0];
  };
  for (const c of classes) c.from = c.bases.map((b) => base(c, b)).filter(Boolean);
  for (let more = true; more;) { more = false; for (const c of classes) if (!c.table && c.from.some((b) => b.table)) { c.table = true; more = true; } }
  const out = [...classes.filter((c) => c.table), ...found];
  for (const t of out) t.lines = files.get(t.file);
  brain._tables = { tables: out, files, code };
  return brain._tables;
}

// The declaration without its methods, comments and prose: columns, rules, options.
export function declared(t) {
  const hidden = new Set(); for (const s of t.inner) for (let i = s.line; i <= s.end; i++) hidden.add(i);
  const out = []; let doc = null;
  for (let i = t.line; i <= t.end; i++) {
    const l = t.lines[i - 1]; if (hidden.has(i)) continue;
    const q = l.match(/^\s*[rf]?("""|''')/); if (doc) { if (l.includes(doc)) doc = null; continue; } if (q) { if (l.split(q[1]).length < 3) doc = q[1]; continue; }
    if (!l.trim() || comment(l) || /^\s*@(?:property|classmethod|staticmethod|\w+\.setter)\b/.test(l)) continue;
    out.push(l.replace(/\s+$/, ''));
  }
  return out;
}
const columns = (t) => declared(t).filter((l) => PY_BODY.test(l) || /\bColumn\(/.test(l) || TAGGED.test(l) || DECORATED.test(l) || (!/\.py$/.test(t.file) && /^\s+["'`]?\w+["'`]?\s+\w+/.test(l))).length;

const DO = {
  removed: 'delete remove destroy purge prune truncate drop deleted'.split(' '),
  made: 'insert create upsert register enroll import add new clone copy'.split(' '),
  changed: 'update set save patch modify edit rename replace change'.split(' '),
};
const wordsIn = (n) => n.replace(/([a-z\d])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z\d]+/);
const does = (words) => Object.keys(DO).find((k) => words.some((w) => DO[k].includes(w)));
// What a line does, by the names it calls: `tbl.delete()`, `bulk_create(`, `DELETE FROM`.
function verb(l) {
  if (/\bdelete\s+from\b/i.test(l)) return 'removed';
  if (/\binsert\s+into\b/i.test(l)) return 'made';
  if (/\bupdate\s+\S+\s+set\b/i.test(l)) return 'changed';
  return does([...l.matchAll(/([A-Za-z_]\w*)\s*\(/g)].flatMap((m) => wordsIn(m[1])));
}

// Every function that touches a table, with what it does to its records; and the classes that expose
// it as a whole (an API resource, a form, an admin page), where one line opens all of it.
export function usesOf(brain, t) {
  const { files, code, tables } = readTables(brain), name = t.alias || t.name, big = /^[A-Z]/.test(t.name), n0 = esc(name);
  const word = big ? new RegExp(`(^|[^\\w$])${esc(t.name)}($|[^\\w$])`) : new RegExp(`\\b(?:models?|schema|tables?)\\.${n0}\\b|\\b(?:from|into|update|join|table)\\s+["'\`]?${esc(t.name)}\\b|(?<!\\.)\\b${n0}\\.c\\.|key\\w*\\(\\s*["']${esc(t.name)}\\.`, 'i');
  const bare = big ? null : new RegExp(`(^|[^\\w$.'"])${n0}($|[^\\w$'"=(])`), stem = path.basename(t.file).replace(/\.\w+$/, '');
  const made = big && !/\.go$/.test(t.file) ? new RegExp(`(^|[^\\w$.])(?:new\\s+)?${esc(t.name)}\\s*\\(`) : null;
  const out = { made: [], read: [], changed: [], removed: [], opened: [], rules: [], pointed: [] };
  for (const [file, lines] of files) {
    const at = [], imported = bare && file !== t.file && lines.some((l) => /\b(import|require)\b/.test(l) && bare.test(l) && l.includes(stem));
    lines.forEach((raw, i) => { const l = big ? raw.replace(/(['"])[^'"\s]*\s[^'"]*\1/g, '""') : raw; if ((word.test(l) || (imported && bare.test(l))) && !comment(l) && !/^\s*(import|from\s+\S+\s+import)\b/.test(l) && !(file === t.file && i + 1 >= t.line && i + 1 <= t.end)) at.push(i + 1); });
    if (!at.length) continue;
    const syms = (code.files[file].syms || []).filter((s) => s.kind !== 'file'), fns = new Map();
    for (const n of at) {
      const l = lines[n - 1], around = syms.filter((s) => s.line <= n && s.end >= n).sort((a, b) => (a.end - a.line) - (b.end - b.line));
      const host = tables.find((x) => x !== t && x.file === file && x.line <= n && x.end >= n);
      const fn = around.findLast((s) => !/^\s*(?:export\s+|public\s+|abstract\s+)*(?:class|type|struct|interface)\b/.test(lines[s.line - 1]));
      if (!fn) {
        const cls = around[around.length - 1];
        if (host) { if (!out.pointed.some((p) => p.t === host && p.line === n)) out.pointed.push({ t: host, line: n, text: l.trim() }); }
        else if (file === t.file && RULE.test(l)) out.rules.push({ file, line: n, text: l.trim() });
        else if (file === t.file && cls && cls.line < t.line && cls.end >= t.end) continue;
        else if (cls) { if (!out.opened.some((o) => o.file === file && o.name === cls.name)) out.opened.push({ file, line: cls.line, name: cls.name }); }
        else if (RULE.test(l)) out.rules.push({ file, line: n, text: l.trim() });
        continue;
      }
      const f = fns.get(fn) || { file, line: fn.line, name: fn.name, does: new Set() }; fns.set(fn, f);
      const alias = l.match(/^\s*(?:for\s+)?(\w+)\s*(?::?=|\bin\b)/)?.[1];
      const near = [l, ...(alias ? lines.slice(n, fn.end).filter((x) => new RegExp(`\\b${esc(alias)}\\b`).test(x)) : [])];
      for (const x of near) { const v = verb(x.replace(/^\s*(?:async\s+)?(?:def|function|func)\s+\w+/, '')); if (v) f.does.add(v); }
      if (made?.test(l) && !/\b(?:isinstance|except|raise)\b/.test(l)) f.does.add('made');
    }
    for (const f of fns.values()) {
      if (!f.does.size) f.does.add(does(wordsIn(f.name)) || 'read');
      for (const d of f.does) out[d].push(f);
    }
  }
  return out;
}

const list = (xs, n, f) => `${xs.slice(0, n).map(f).join(', ')}${xs.length > n ? ` and ${xs.length - n} more` : ''}`;
function places(xs, n = 14) {
  const by = new Map(); for (const x of xs) (by.get(x.file) || by.set(x.file, []).get(x.file)).push(x);
  let left = n; const out = [];
  for (const [f, ys] of [...by].sort((a, b) => b[1].length - a[1].length)) { if (left <= 0) break; const some = ys.slice(0, left); left -= some.length; out.push(`${f}: ${some.map((y) => `${y.name}:${y.line}`).join(', ')}`); }
  return out.join('; ') + (xs.length > n ? `; ${xs.length - n} more` : '');
}

export function tableList(brain, dir = '') {
  const { tables } = readTables(brain), xs = tables.filter((t) => t.file.startsWith(dir));
  if (!xs.length) return 'No table declarations found here (SQL, or the usual ways an ORM declares columns).';
  const by = new Map(); for (const t of xs) (by.get(t.file) || by.set(t.file, []).get(t.file)).push(t);
  return [`${xs.length} tables. Per table: columns; places that make / change / remove its records. \`tables <name> ...\` shows what it promises and those places.`,
    ...[...by].map(([f, ts]) => `${f}\n${ts.map((t) => { const u = usesOf(brain, t); return `  ${t.name} (${columns(t)}): ${u.made.length} / ${u.changed.length} / ${u.removed.length}${u.opened.length ? `, opened by ${list(u.opened, 3, (o) => o.name)}` : ''}`; }).join('\n')}`)].join('\n');
}

const TASK = `-- From each declaration derive what must obviously hold through a record's life, before you read how the code does it: made (required, type, length, allowed values, unique, defaults), read (the right records, to whom), changed (same rules as made; nothing else lost), removed (what points at it, totals, access), and values worked out from it. Hold that against the places listed, open those that may break it, and write the doubtful ones as small checks, many in one test file. \`checks run "<test command>" --base <older ref>\` runs them on both versions.`;

export function tablePage(brain, names, { chars = PAGE } = {}) {
  const { tables } = readTables(brain), out = []; let z = TASK.length, cut = [];
  for (const q of names) {
    const [file, only] = q.includes(':') ? q.split(':') : ['', q], ts = tables.filter((t) => (t.name === only || t.alias === only) && t.file.includes(file));
    if (!ts.length) { const near = tables.filter((t) => t.name.toLowerCase().includes(only.toLowerCase())).slice(0, 5); out.push(`${q}: no such table.${near.length ? ` Close: ${near.map((t) => t.name).join(', ')}.` : ''}`); continue; }
    for (const t of ts) {
      const u = usesOf(brain, t), bases = (t.from || []).filter((b) => b.table).map((b) => `${b.name} ${b.file}:${b.line}`), line = (k, xs) => (xs.length ? `  ${k}: ${places(xs)}` : k === 'read by' ? '' : `  ${k}: no direct place found${u.opened.length ? ', see what opens it' : ''}`);
      const text = [`== ${t.name} ${t.file}:${t.line}${bases.length ? ` (also has what ${bases.join(', ')} declares)` : ''}`, ...declared(t),
        t.inner.length ? `  its own functions: ${list(t.inner, 25, (s) => `${s.name}:${s.line}`)}` : '',
        ...u.rules.slice(0, 8).map((r) => `  rule: ${r.file}:${r.line} ${r.text.slice(0, 160)}`),
        ...(u.pointed.length ? [`  pointed at by: ${list(u.pointed, 12, (p) => `${p.t.name} (${p.text.slice(0, 90)})`)}`] : []),
        u.opened.length ? `  opened by: ${places(u.opened, 16)}` : '',
        line('made by', u.made), line('changed by', u.changed), line('removed by', u.removed), line('read by', u.read)].filter(Boolean).join('\n');
      if (z + text.length > chars && out.length) { cut.push(q); continue; }
      out.push(text.slice(0, chars)); z += text.length;
    }
  }
  return [...out, TASK, ...(cut.length ? [`-- no room for: ${[...new Set(cut)].join(' ')}. Ask for them next.`] : [])].join('\n');
}

// ---------- checks: the derived tests, run on this code and on an older version of it
const checksFile = (brain) => path.join(brain.dir, 'checks.json');
export const readChecks = (brain) => { try { return JSON.parse(fs.readFileSync(checksFile(brain), 'utf8')); } catch { return []; } };
const FAILED = [/^\s*(?:FAILED|ERROR)\s+(\S+)/, /^\s*not ok \d+\s*-?\s*(.+)/, /^\s*--- FAIL:\s+(\S+)/, /^\s*[✕✗×✖]\s+(.+?)(?:\s+\(\d.*)?$/, /^(?:FAIL|ERROR):\s+(.+)/, /^(.+?)\s+\.\.\.\s+(?:FAIL|ERROR|FAILED)\s*$/];
const failing = (text, dir) => new Set(text.split('\n').map((l) => { for (const r of FAILED) { const m = l.match(r); if (m) return m[1].replaceAll(`${dir}/`, '').replace(/^.*\/(?=[^/]+::)/, '').trim(); } return null; }).filter(Boolean));

function runIn(dir, cmd) {
  const r = spawnSync(cmd.replaceAll('{dir}', dir), { cwd: dir, shell: true, encoding: 'utf8', timeout: 600_000, maxBuffer: 1 << 26, env: { ...process.env, CHECK_DIR: dir } });
  const text = `${r.stdout || ''}${r.stderr || ''}`;
  return { ok: r.status === 0, text, bad: failing(text, dir) };
}

export function runChecks(brain, { cmd, base, files = [], keep = true } = {}) {
  const all = readChecks(brain), todo = cmd ? [{ cmd, files }] : all;
  if (!todo.length) throw new UserError('No checks kept yet. Usage: checks run "<test command>" [--with <test files>] [--base <ref>]. {dir} in the command stands for the version being tested.');
  let old = null, sha = null; const out = [];
  try {
    if (base) {
      sha = resolveBase(brain, base).sha; old = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'checks-')), 'base');
      if (brain.git(['worktree', 'add', '--detach', '-f', old, sha]) == null) throw new UserError(`Could not lay out ${base} beside this checkout.`);
    }
    for (const c of todo) {
      const now = runIn(brain.root, c.cmd); let was = null;
      if (old) { for (const f of c.files || []) { const to = path.join(old, f); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(path.join(brain.root, f), to); } was = runIn(old, c.cmd); }
      const both = was ? [...now.bad].filter((x) => was.bad.has(x)) : [], only = was ? [...now.bad].filter((x) => !was.bad.has(x)) : [...now.bad], gone = was ? [...was.bad].filter((x) => !now.bad.has(x)) : [];
      out.push(`$ ${c.cmd}`, now.ok ? 'now: all pass' : now.bad.size ? '' : `now: failed without naming a test:\n${now.text.trim().split('\n').slice(-12).join('\n')}`,
        was && !was.ok && !was.bad.size ? `before (${base}): failed without naming a test, so nothing is compared:\n${was.text.trim().split('\n').slice(-12).join('\n')}` : '',
        only.length ? `${was ? `fail only now, passed on ${base} (regressions)` : 'fail now'}: ${only.join(', ')}` : '', both.length ? `fail on both (bugs that were there already, or a wrong check): ${both.join(', ')}` : '',
        gone.length ? `failed on ${base}, pass now: ${gone.join(', ')}` : '',
        ...[...now.text.matchAll(/^E\s{2,}\S.*$/gm)].slice(0, 30).map((m) => m[0].slice(0, 200)));
    }
    if (cmd && keep) fs.writeFileSync(checksFile(brain), `${JSON.stringify([...all.filter((c) => c.cmd !== cmd), { cmd, files }], null, 1)}\n`);
  } finally { if (old) { brain.git(['worktree', 'remove', '--force', old]); fs.rmSync(path.dirname(old), { recursive: true, force: true }); } }
  out.push('-- A failing check is a finding once the code shows the product is wrong, not the check. Checks are kept: `checks run` alone runs them all again.');
  return out.filter(Boolean).join('\n');
}
