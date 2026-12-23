// Hunting faults in a release or in a whole product the way a red team works through a target: many
// scouts read closely, one part each, and only file suspicions; one judge, who read none of it,
// proves or refutes each suspicion from the code. Scouting takes attention more than wisdom, so a small
// cheap model does it, more than once and with different questions. Judging takes wisdom but little reading,
// because every suspicion comes with the code it is about. Nothing passes from one to the other but
// what is written on disk: parts, suspicions, verdicts. So the judge's memory stays small, no part is
// forgotten, and whoever comes later sees what was already refuted and why.
import fs from 'node:fs';
import path from 'node:path';
import { UserError } from './store.mjs';
import { loadCodeIndex, allSymbols, indexDir } from './codeindex.mjs';
import { releaseUnits } from './release.mjs';
import { parts as codeParts, render } from './sweep.mjs';
import { readTables, usesOf, declared } from './tables.mjs';

const PAGE = 28_000; // characters: just under what agents' shells show of one command
const PART = 130_000; // characters: with the scout's own searches it stays a short prompt, the cheap kind
const BATCH = 5; // pages of suspicions one judge reads before a fresh one goes on
const BODY = 40; // lines of a function shown with a suspicion

const dirOf = (brain) => path.join(indexDir(brain), 'probe');
const planFile = (brain) => path.join(dirOf(brain), 'plan.json');
const read = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
// One line per record, appended: many scouts write at once and none may lose another's.
const add = (brain, name, rec) => fs.appendFileSync(path.join(dirOf(brain), `${name}.jsonl`), `${JSON.stringify(rec)}\n`);
function plan(brain) {
  try { return JSON.parse(fs.readFileSync(planFile(brain), 'utf8')); } catch { throw new UserError('No probe is open. Start one: `probe start --base <ref>` for a release, `probe start [folder ...]` for the product as it is.'); }
}

const LOOKS = {
  release: [
    'For every changed place ask what the old code guaranteed that the new code does not: a value set, converted or returned, a key, an order, a default, a check, a wait, a commit, a cleanup, a type, a position in an argument list. Then take the side of the one it hurts: data stored by the older version read by the new one; the failure path, the retry, the empty, missing or second one; the user without the right, or from another group; the secret that stays behind; the caller that passes arguments by position or leaves one out. Follow each into the code it reaches, also in files the release does not change.',
    'Check links, not logic. Open every place listed under "no longer here, still used", "uses of" and "is also defined at", and say whether what it expects is still delivered: the same keys and fields, the same type and format, saved for good, for all its cases. Search the repo for who else calls, overrides, declares or reads what changed: subclasses, signal handlers, permissions, tasks, stored values. Then hold each changed function next to the ones like it: a step they all have (a commit, a check, a filter, a conversion, an awaited call) and this one lacks.',
  ],
  product: [
    'Work out from what is stored (tables, their columns, required, unique and allowed values, links) what must obviously hold when a record is made, read, changed and removed, and ask of each function here whether it does: all given fields saved and none dropped, the right record picked, duplicates and bad values refused and good ones accepted, children and links taken care of, totals and dates right, nothing left behind. Take each column in turn: who writes it, who reads it, do they mean the same by it?',
    'Take the side of the one it hurts: may this person do this to this record, also through the list, the bulk action, the export or the job; does the filter hold for another owner, group or tenant; is what was removed, withdrawn, expired or hidden still counted, shown or allowed; the second call, the empty list, the last item, the boundary value. Then hold each function next to the ones like it: a filter, a check, a field or a step they all have and this one lacks, or two places that compute the same thing and disagree.',
    // Without an older version to hold it against, a missing step leaves no trace in the code. The
    // smallest models read over most of those, so one more look goes to the next model up.
    'What is missing leaves no trace on the page, so do not start from the code. For each function say first, from its name, its callers and what is stored, every step it must do in full: which records in which states it may touch (and which not: removed, hidden, decided, someone else\'s), which links it has to make or clear first, what has to be claimed, freed, counted, copied, reset or announced. Then read it and tick the steps off; one that is not there is a suspicion. Do the same for properties, queries, counts and handlers of events, which look too small to be wrong. Where one rule is written twice, as code and as a query or in two functions, compare them condition by condition.',
  ],
};
const RULES = 'Write one short line for each place in your own words: what it must guarantee, who relies on it, holds or not. That is how you notice. File each suspicion at once, one command each: `probe suspect <file>:<line> "<what goes wrong, for whom, when>" --why "<the code that shows it: file:line and what it says>"`. File it also when you are only fairly sure: someone else checks it. A check, default, wait or cleanup that is gone or missing is always filed, also when you believe nothing needs it: say who would. Do not file style, missing tests, or a changed interface nothing uses.';

const LOOKS_ONLY = /\.(css|s[ac]ss|less|svg|ini)$|(^|\/)(LICENSE|PKG-INFO|MANIFEST[^/]*)$/i; // how it looks, not what it does
const SKIP_HERE = /(^|\/)(migrations?|alembic|locale|fixtures)\//;

export function startProbe(brain, { base, dirs = [], chars = PART, all = false } = {}) {
  let units, mode = 'product', sha = null, label = 'the product as it is', left = '';
  if (base) {
    const r = releaseUnits(brain, base); mode = 'release'; sha = r.base.sha; label = `the change against ${r.base.label}`;
    units = r.units.filter((u) => !LOOKS_ONLY.test(u.file) && (!dirs.length || dirs.some((d) => u.file === d || u.file.startsWith(`${d}/`)))); left = ` Left out: ${r.skipped.layout} places that change only layout, types or imports, and tests.`;
  } else {
    units = all ? null : tableUnits(brain, dirs);
    if (units?.length) left = ` Each is a table with everything that makes, reads, changes, removes or opens its records. Code that touches no table is left out (${units.rest} functions; \`--all\` probes the code file by file instead).`;
    // No tables, or all of it: a function next to its neighbours, headed by its file.
    else units = codeParts(brain, (f) => !SKIP_HERE.test(f) && (!dirs.length || dirs.some((d) => f === d || f.startsWith(`${d}/`)))).map((p) => ({ file: p.file, line: p.line, end: p.end, name: p.name, text: render(p) }));
  }
  if (!units.length) return 'Nothing to probe there.';
  const files = new Map(); for (const u of units) (files.get(u.file) || files.set(u.file, []).get(u.file)).push(u);
  const size = (xs) => xs.reduce((s, u) => s + u.text.length + 1, 0), total = size(units), n = Math.max(1, Math.ceil(total / chars));
  const out = Array.from({ length: n }, () => ({ units: [], z: 0 })); let i = 0, z = 0;
  for (const [, xs] of [...files].sort(([a], [b]) => (a < b ? -1 : 1))) for (const u of xs) {
    // Files stay whole unless one is bigger than a part.
    if (i < n - 1 && z + u.text.length / 2 > (total * (i + 1)) / n && (u === xs[0] || out[i].z > chars * 1.15)) i++;
    out[i].units.push(u); out[i].z += u.text.length + 1; z += u.text.length + 1;
  }
  const made = out.filter((p) => p.units.length);
  fs.rmSync(dirOf(brain), { recursive: true, force: true }); fs.mkdirSync(dirOf(brain), { recursive: true });
  fs.writeFileSync(planFile(brain), JSON.stringify({ mode, sha, label, parts: made.map((p) => p.units) }));
  const where = (p) => { if (p.units[0].text.startsWith('== TABLE')) return [...new Set(p.units.map((u) => u.name))].slice(0, 9).join(', '); const by = new Map(); for (const u of p.units) { const d = path.dirname(u.file); by.set(d, (by.get(d) || 0) + 1); } return [...by].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([d]) => d).join(', '); };
  return [`${units.length} places in ${made.length} parts: ${label}.${left}`, ...made.map((p, k) => `${k + 1}. ${p.units.length} places, ${pagesOf(brain, p.units, mode).length} pages: ${where(p)}`),
    '', mode === 'release' ? `Now start ${made.length * 2} scouts side by side, on the smallest model you have: for each part one with look a and one with look b. Tell each only this:`
      : `Now start ${made.length * 3} scouts side by side: for each part one with look a and one with look b on the smallest model you have, and one with look c on the next model up. Tell each only this:`,
    `"In this repo run \`node brain/neurolane.mjs probe scout <part><look>\`, for example 1a, and do what it says until it says you are done. Change no code; its own commands may write their notes."`,
    'You read none of the code meanwhile. Then `probe judge`.'].join('\n');
}

// A table with all the code around it, wherever that code lives. Read file by file, the rule a
// column states and the one function that breaks it are pages apart; here they are side by side, and
// the other tables a function touches name it.
const TABLE = 24_000; // characters of one table before it goes on in a second unit
const CHANGES = /\b\w*(?:session|query|objects|delete|save|commit|insert|update|remove|create|filter|permission|allowed|can_\w+)\w*\b\s*[.(]/i;
function tableUnits(brain, dirs) {
  const { tables, files } = readTables(brain), at = new Map(), inDirs = (f) => !dirs.length || dirs.some((d) => f === d || f.startsWith(`${d}/`)), used = new Set(), out = [], touches = new Map(), order = [];
  const ps = codeParts(brain, (f) => !SKIP_HERE.test(f)); for (const p of ps) (at.get(p.file) || at.set(p.file, []).get(p.file)).push(p);
  const within = (f, a, b) => (at.get(f) || []).filter((p) => p.line <= b && p.end >= a);
  const cls = new Map(); for (const p of ps) if (p.head) (cls.get(p.name) || cls.set(p.name, []).get(p.name)).push(p);
  const whole = (c, d = 0) => [c, ...within(c.file, c.line, c.end).filter((p) => !p.head || p.line > c.line),
    ...(d < 2 ? [...(render(c).match(/\(([^)]*)\)/)?.[1] || '').matchAll(/[A-Z]\w+/g)].flatMap((m) => (cls.get(m[0]) || []).slice(0, 1)).filter((b) => b !== c && !tables.some((t) => t.file === b.file && t.line === b.line)).flatMap((b) => whole(b, d + 1)) : [])];
  // Older copies of a schema are kept beside the live one: of several declarations of one name, the one the code imports.
  const same = new Map(); for (const t of tables) if (inDirs(t.file) && !SKIP_HERE.test(t.file)) (same.get(t.name) || same.set(t.name, []).get(t.name)).push(t);
  const asked = (t) => { const stem = path.basename(t.file).replace(/\.\w+$/, ''), dir = path.basename(path.dirname(t.file)), re = new RegExp(`\\b(?:import|require|from)\\b.*\\b${dir}[./]${stem}\\b`); let n = 0; for (const [, ls] of files) if (ls.some((l) => re.test(l))) n++; return n; };
  for (const [, xs] of same) {
    const t = xs.length < 3 ? null : xs.map((x) => [asked(x), x]).sort((a, b) => b[0] - a[0])[0][1];
    for (const x of t ? [t] : xs) one(x);
  }
  function one(t) {
    const u = usesOf(brain, t), picks = [...within(t.file, t.line, t.end).filter((p) => !p.head)];
    for (const o of u.opened) { const c = (at.get(o.file) || []).find((p) => p.head && Math.abs(p.line - o.line) < 4); if (c) picks.push(...whole(c)); }
    for (const k of ['removed', 'changed', 'made', 'read']) for (const f of u[k]) picks.push(...within(f.file, f.line, f.line).filter((p) => !p.head));
    touches.set(t, new Set(picks)); order.push([t, u]);
  }
  // Much code never names the table: a handler that sets `registration.state` works on one all the same.
  // It belongs to the table whose name its variables carry and whose columns it touches, or whose
  // columns nothing else has.
  const cols = new Map(), owners = new Map();
  for (const [t] of order) { const c = new Set(declared(t).map((l) => l.match(/^\s+["'`]?([a-z]\w{2,})["'`]?\s*[:=(\s]/)?.[1]).filter(Boolean)); cols.set(t, c); for (const n of c) owners.set(n, (owners.get(n) || 0) + 1); }
  const called = order.map(([t]) => [t, t.name.replace(/([a-z\d])([A-Z])/g, '$1_$2').toLowerCase()]);
  for (const p of ps) {
    if (p.head || used.has(p) || touches.size && [...touches.values()].some((x) => x.has(p))) continue;
    const seen = [...p.rows.map((r) => r[2]).join('\n').matchAll(/([A-Za-z_]\w*)(?:\[\w+\])?\.([a-z]\w{2,})/g)]; let best = null, top = 1.9;
    for (const [t, name] of called) {
      const mine = cols.get(t), short = name.split('_').at(-1); let n = 0; const hit = new Set();
      for (const [, v, c] of seen) if (mine.has(c) && !hit.has(`${v}.${c}`)) { hit.add(`${v}.${c}`); const w = v.toLowerCase(); n += w === name || w === `${name}s` || w.endsWith(`_${name}`) ? 2 : w === short || name.startsWith(w) && w.length > 3 ? 1.5 : 1 / owners.get(c) > 0.4 && c.length > 5 ? 1 : 0; }
      if (n > top) { top = n; best = t; }
    }
    if (best) touches.get(best).add(p);
  }
  // Shown in full once, under the table it says most about: the one the fewest functions touch.
  const home = new Map(); for (const [t] of order) for (const p of touches.get(t)) { const h = home.get(p); if (!h || touches.get(h).size > touches.get(t).size) home.set(p, t); }
  for (const [t, u] of order) {
    const all = [...touches.get(t)], mine = all.filter((p) => home.get(p) === t), rest = all.filter((p) => home.get(p) !== t && !p.head); if (!all.length) continue;
    for (const p of all) used.add(p);
    const also = rest.slice(0, 40).map((p) => `${p.file.split('/').slice(-2).join('/')}:${p.line} ${p.name}`).join(', ');
    const decl = `== TABLE ${t.name} ${t.file}:${t.line}\n${declared(t).map((l) => l.replace(/^ {4}/, ' ')).join('\n').slice(0, 5000)}${u.pointed.length ? `\n pointed at by: ${u.pointed.slice(0, 12).map((p) => `${p.t.name} (${p.text.slice(0, 80)})`).join('; ')}` : ''}${also ? `\n also touched by (shown under another table): ${also}${rest.length > 40 ? ` and ${rest.length - 40} more` : ''}` : ''}`;
    if (!mine.length && !u.pointed.length) continue;
    let cur = [], z = decl.length, file = '', n = 0; const flush = () => { if (cur.length || !n) out.push({ file: t.file, line: t.line, end: t.end, name: t.name, text: [n ? `== TABLE ${t.name}, its other code` : decl, ...cur].join('\n') }); n++; cur = []; z = 60; file = ''; };
    for (const p of mine) { const x = render(p); if (z + x.length > TABLE && cur.length) flush(); if (p.file !== file) { cur.push(`== ${file = p.file}`); } cur.push(x); z += x.length + 1; }
    if (cur.length || !n) flush();
  }
  // What no table claims but still stores, checks or removes something, file by file.
  let cur = [], z = 0, file = ''; const flush = () => { if (cur.length) out.push({ file, line: 1, end: 1, name: path.dirname(file), text: ['== TABLE none by name: code that stores, checks or removes something', ...cur].join('\n') }); cur = []; z = 0; };
  for (const p of ps) { if (p.head || used.has(p) || !inDirs(p.file) || p.w < 6 || !CHANGES.test(p.rows.map((r) => r[2]).join('\n'))) continue; used.add(p); const x = render(p); if (z + x.length > TABLE) flush(); if (p.file !== file || !cur.length) cur.push(`== ${file = p.file}`); cur.push(x); z += x.length + 1; }
  flush();
  out.rest = ps.filter((p) => !p.head && inDirs(p.file) && !used.has(p)).length;
  return out;
}

// What a part's functions keep: the declarations of the tables they name, once, before the code.
function tablesFor(brain, units) {
  const text = units.map((u) => u.text).join('\n'), seen = new Set(units.map((u) => u.file)), { tables } = readTables(brain), out = [];
  for (const t of tables) {
    const name = t.alias || t.name; if (seen.has(t.file) || !new RegExp(`(^|[^\\w$])${name.replace(/\$/g, '\\$')}($|[^\\w$])`).test(text)) continue;
    const d = declared(t).map((l) => l.trim()).join(' ').replace(/\s+/g, ' ');
    out.push([(text.match(new RegExp(`\\b${name.replace(/\$/g, '\\$')}\\b`, 'g')) || []).length, `${t.file}:${t.line} ${d.slice(0, 900)}`]);
  }
  return out.sort((a, b) => b[0] - a[0]).slice(0, 12).map((x) => x[1]);
}

function pagesOf(brain, units, mode) {
  const pages = [], room = PAGE - 2600; let cur = [], z = 0, file = '';
  const byTable = units[0]?.text.startsWith('== TABLE');
  if (mode === 'product' && !byTable) { const t = tablesFor(brain, units); if (t.length) { cur.push('== stored elsewhere, used here', ...t); z = cur.join('\n').length; } }
  for (const u of units) {
    let t = u.text; if (mode === 'product' && !byTable && u.file !== file) t = `== ${u.file}\n${t}`; file = u.file;
    if (t.length > room) t = `${t.slice(0, room)}\n  ... cut here: open ${u.file} from line ${u.line}`;
    if (z + t.length > room && cur.length) { pages.push(cur.join('\n')); cur = []; z = 0; if (mode === 'product' && !byTable && !t.startsWith('== ')) t = `== ${u.file}\n${t}`; }
    cur.push(t); z += t.length + 1;
  }
  if (cur.length) pages.push(cur.join('\n'));
  return pages;
}

export function scout(brain, who, page = 0) {
  const p = plan(brain), [, k, look] = String(who).match(/^(\d+)([a-z])$/) || [], units = p.parts[k - 1];
  const looks = LOOKS[p.mode], q = looks[(look || '').charCodeAt(0) - 97];
  if (!units || !q) throw new UserError(`Name a part and a look: probe scout 1a to ${p.parts.length}${'abc'[looks.length - 1]}.`);
  const pages = pagesOf(brain, units, p.mode), shown = read(path.join(dirOf(brain), 'shown.jsonl')).filter((x) => x.who === who).map((x) => x.page);
  page ||= (pages.findIndex((_, i) => !shown.includes(i + 1)) + 1) || pages.length + 1;
  if (page > pages.length) { const n = read(path.join(dirOf(brain), 'suspects.jsonl')).filter((x) => x.who === who).length; return `You are done: all ${pages.length} pages of ${who} were shown, ${n} suspicions filed. Answer with just that number.`; }
  add(brain, 'shown', { who, page });
  return [pages[page - 1], '', `-- Part ${who}, page ${page} of ${pages.length}. ${q}`,
    `-- Go through this page place by place before you go on. ${RULES.replace('probe suspect', `node brain/neurolane.mjs probe suspect --by ${who}`)}`, `-- Then: node brain/neurolane.mjs probe scout ${who}`].join('\n');
}

export function suspect(brain, at, text, { why = '', by = '' } = {}) {
  plan(brain);
  const [, file, line] = String(at || '').match(/^(?:\.\/)?(.+?):(\d+)/) || [];
  if (!file || !text) throw new UserError('Usage: probe suspect <file>:<line> "<what goes wrong, for whom, when>" --why "<the code that shows it>"');
  if (!fs.existsSync(path.join(brain.root, file))) throw new UserError(`No file ${file} here. Give the path from the repo's top folder.`);
  add(brain, 'suspects', { file, line: +line, text, why, who: by });
  return 'Filed.';
}

// Suspicions about one function are one question, however many scouts had it and however they put it.
function groups(brain) {
  const xs = read(path.join(dirOf(brain), 'suspects.jsonl')), syms = new Map(), out = new Map();
  for (const s of allSymbols(loadCodeIndex(brain))) if (s.kind !== 'file' && s.kind !== 'class') (syms.get(s.file) || syms.set(s.file, []).get(s.file)).push(s);
  for (const x of xs) {
    const s = (syms.get(x.file) || []).filter((q) => q.line - 3 <= x.line && q.end >= x.line).sort((a, b) => (a.end - a.line) - (b.end - b.line))[0];
    const key = s ? `${x.file}#${s.name}:${s.line}` : `${x.file}:${Math.round(x.line / 15)}`;
    const g = out.get(key) || { file: x.file, line: x.line, s, xs: [] }; out.set(key, g); g.xs.push(x);
  }
  // Numbered in the order they came in, so a number keeps its meaning while scouts still write.
  return [...out.values()].map((g, i) => ({ ...g, id: i + 1, by: new Set(g.xs.map((x) => x.who)).size }));
}
const verdicts = (brain) => { const m = new Map(); for (const v of read(path.join(dirOf(brain), 'verdicts.jsonl'))) m.set(v.id, v); return m; };

// Scouts that say the same need one line: a claim is new when its words are.
function picked(xs) {
  const words = (x) => new Set(x.text.toLowerCase().match(/[a-z_]{5,}/g) || []), out = [];
  for (const x of xs) { const w = words(x); if (!out.some((y) => { const v = words(y); let n = 0; for (const q of w) if (v.has(q)) n++; return n / Math.max(1, Math.min(w.size, v.size)) > (Math.abs(y.line - x.line) < 6 ? 0.25 : 0.5); })) out.push(x); }
  return out.slice(0, 5);
}

function shownCode(brain, g, p) {
  let ls; try { ls = fs.readFileSync(path.join(brain.root, g.file), 'utf8').split('\n'); } catch { return ''; }
  let a = g.s ? g.s.line : Math.max(1, g.line - 12), b = g.s ? g.s.end : Math.min(ls.length, g.line + 12);
  while (a > 1 && /^\s*@/.test(ls[a - 2])) a--;
  if (b - a > BODY) { const at = g.xs.map((x) => x.line), lo = Math.min(...at), hi = Math.max(...at); a = Math.max(a, lo - 14); b = Math.min(b, hi + 12, a + BODY + 25); }
  const out = []; for (let i = a; i <= b; i++) if ((ls[i - 1] || '').trim()) out.push(`${String(i).padStart(5)}  ${ls[i - 1].slice(0, 200)}`);
  if (p.sha) {
    const gone = p.parts.flat().filter((u) => u.file === g.file && u.line <= b + 3 && u.line + u.text.split('\n').length >= a - 3).flatMap((u) => u.text.split('\n').filter((l) => /^\s{6}- /.test(l))).slice(0, 40);
    if (gone.length) out.push('  before the change:', ...gone.map((l) => l.slice(0, 200)));
  }
  return out.join('\n');
}

const JUDGE = {
  release: 'real = it worked before this change and now gives a wrong result, loses data, crashes, hangs, leaks or lets someone in, in a case that can happen. If it was already so before, say `old`.',
  product: 'real = in a case that can happen the product gives a wrong result, loses or keeps data it should not, refuses what it should accept, or lets someone do or see what they may not.',
};
export function judge(brain, { share = '' } = {}) {
  const [k, m] = /^\d+\/\d+$/.test(share) ? share.split('/').map(Number) : [1, 1];
  // By the file's name, not its place in a list: a suspicion filed meanwhile must not move files between judges.
  const mine = (f) => [...f].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % m === k - 1;
  const p = plan(brain), done = verdicts(brain), all = groups(brain).filter((g) => mine(g.file)), todo = all.filter((g) => !done.has(g.id)).sort((a, b) => b.by - a.by || (a.file < b.file ? -1 : 1)), out = []; let z = 1800, n = 0;
  if (!all.length) return 'No suspicions filed yet.';
  if (!todo.length) return `Every suspicion has a verdict (${all.length}). \`probe report\` lists them.`;
  // One file's suspicions together: the code around them is read once.
  const order = [], took = new Set(); for (const g of todo) if (!took.has(g.file)) { took.add(g.file); order.push(...todo.filter((x) => x.file === g.file)); }
  for (const g of order) {
    const claims = picked(g.xs).map((x) => `  ? ${x.line}: ${x.text.slice(0, 360)}${x.why ? ` | ${x.why.slice(0, 200)}` : ''}`);
    const t = [`== ${g.id}. ${g.file}:${g.s?.line || g.line}${g.s ? ` ${g.s.name}` : ''}`, ...claims, shownCode(brain, g, p)].join('\n');
    if (z + t.length > PAGE && n) break;
    out.push(t); z += t.length + 1; n++;
  }
  const rest = todo.length - n;
  return [...out, '', `-- ${JUDGE[p.mode]} Do not trust the claim: open the code it rests on (the caller, the reader, the check that may stand elsewhere) and try to refute it; when you can't tell by reading and the repo can run, run the smallest case, and the same case where it should work. While you are in the code, a fault next to it that nobody filed counts too: \`probe suspect\` it.`,
    '-- Give every number a verdict, several in one command: `node brain/neurolane.mjs probe verdict 3 real "<what breaks for whom, and the lines that prove it>" 4 no "<what refutes it>" 5 old "..."`. A number can hold several claims: real if one of them is, and say which.',
    `-- ${n} shown, ${rest} left${rest ? `. Then \`probe judge${share ? ` --share ${share}` : ''}\` again` : ''}.${rest > n * BATCH ? ' That is much for one reader: several judges can work side by side if each takes its own share, `probe judge --share 1/3`.' : ''}`].join('\n');
}

export function verdict(brain, args) {
  plan(brain); const all = new Map(groups(brain).map((g) => [g.id, g])), out = [];
  if (!args.length || args.length % 3) throw new UserError('Usage: probe verdict <number> real|old|no|open "<evidence>" [<number> ...]');
  for (let i = 0; i < args.length; i += 3) {
    const [id, is, why] = [Number(args[i]), args[i + 1], args[i + 2]], g = all.get(id);
    if (!g || !/^(real|old|no|open)$/.test(is) || !why) throw new UserError(`Not recorded from here on: ${args.slice(i, i + 3).join(' ')}. A verdict is a number, one of real, old, no, open, and the evidence.`);
    add(brain, 'verdicts', { id, is, why, file: g.file, line: g.line }); out.push(`${id} ${is}`);
  }
  return `Recorded: ${out.join(', ')}.`;
}

export function probeReport(brain) {
  const p = plan(brain), done = verdicts(brain), all = groups(brain), of = (is) => all.filter((g) => done.get(g.id)?.is === is), shown = read(path.join(dirOf(brain), 'shown.jsonl'));
  const line = (g) => `${g.id}. ${g.file}:${g.line}${g.s ? ` ${g.s.name}` : ''}: ${done.get(g.id).why}`;
  const unread = p.parts.flatMap((u, k) => LOOKS[p.mode].map((_, i) => 'abc'[i]).map((l) => { const who = `${k + 1}${l}`, n = pagesOf(brain, u, p.mode).length, s = new Set(shown.filter((x) => x.who === who).map((x) => x.page)).size; return s < n ? `${who} ${s} of ${n} pages` : null; })).filter(Boolean);
  const open = all.filter((g) => !done.has(g.id) || done.get(g.id).is === 'open');
  return [`Probe of ${p.label}: ${all.length} suspicions, ${of('real').length} real, ${of('old').length} older than the change, ${of('no').length} refuted, ${open.length} open.`,
    ...of('real').map(line), ...(of('old').length ? ['Already so before:', ...of('old').map(line)] : []),
    unread.length ? `Not read by its scout: ${unread.join(', ')}. Start those scouts again.` : 'Every part was read by all its scouts.',
    open.length ? `Without a verdict: ${open.map((g) => g.id).join(', ')}.` : ''].filter(Boolean).join('\n');
}
