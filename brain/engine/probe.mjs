// Hunting faults in a release or in a whole product. Several strong readers each go through all of the
// code, starting in different places and with different questions, and file suspicions; judges, who
// read none of it, prove or refute each from the code. One reading finds only some of what is there, and
// the next one finds others, so what a reading leaves behind is kept in brain/checks/: which function was
// read with which question, and what was refuted and why. It only sets the order of the next reading
// (new, changed and least read first) and never leaves code out: read is not the same as right.
import fs from 'node:fs';
import path from 'node:path';
import { UserError, hash } from './store.mjs';
import { loadCodeIndex, allSymbols, indexDir } from './codeindex.mjs';
import { releaseUnits, readHunks } from './release.mjs';
import { parts as codeParts, render } from './sweep.mjs';
import { readTables, usesOf, declared } from './tables.mjs';

const PAGE = 28_000; // characters: just under what agents' shells show of one command
const PART = 130_000; // characters
const READER = 800_000; // characters one reader goes through before a pass is shared between two
const NOTE = 5_000; // characters on a page for what earlier runs left behind
const BATCH = 5; // pages of suspicions one judge reads before a fresh one goes on
const BODY = 40; // lines of a function shown with a suspicion

const dirOf = (brain) => path.join(indexDir(brain), 'probe');
const planFile = (brain) => path.join(dirOf(brain), 'plan.json');
const read = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
// One line per record, appended: many readers write at once and none may lose another's.
const add = (brain, name, rec) => fs.appendFileSync(path.join(dirOf(brain), `${name}.jsonl`), `${JSON.stringify(rec)}\n`);
function plan(brain) {
  try { return JSON.parse(fs.readFileSync(planFile(brain), 'utf8')); } catch { throw new UserError('No probe is open. Start one: `probe start --base <ref>` for a release, `probe start [folder ...]` for the product as it is.'); }
}

const LOOKS = {
  release: [
    'For every changed place ask what the old code guaranteed that the new code does not: a value set, converted or returned, a key, an order, a default, a check, a wait, a commit, a cleanup, a type, a position in an argument list. Then take the side of the one it hurts: data stored by the older version read by the new one; the failure path, the retry, the empty, missing or second one; the user without the right, or from another group; the secret that stays behind; the caller that passes arguments by position or leaves one out. Follow each into the code it reaches, also in files the release does not change.',
    'Check links, not logic. Open every place listed under "no longer here, still used", "uses of" and "is also defined at", and say whether what it expects is still delivered: the same keys and fields, the same type and format, saved for good, for all its cases. Search the repo for who else calls, overrides, declares or reads what changed: subclasses, signal handlers, permissions, tasks, stored values. Then hold each changed function next to the ones like it: a step they all have (a commit, a check, a filter, a conversion, an awaited call) and this one lacks.',
    'What is missing leaves no trace on the page, so do not start from the code. For each changed function say first, from its name, its callers and what is stored, every step it must do in full: which records in which states it may touch, what it has to make, clear, claim, free, count, reset or announce, and what older data and older callers expect of it. Then read it and tick the steps off; one that is not there is a suspicion. Where one rule is written twice, as code and as a query or in two functions, compare them condition by condition.',
  ],
  product: [
    'Work out from what is stored (tables, their columns, required, unique and allowed values, links) what must obviously hold when a record is made, read, changed and removed, and ask of each function here whether it does: all given fields saved and none dropped, the right record picked, duplicates and bad values refused and good ones accepted, children and links taken care of, totals and dates right, nothing left behind. Take each column in turn: who writes it, who reads it, do they mean the same by it?',
    'Take the side of the one it hurts: may this person do this to this record, also through the list, the bulk action, the export or the job; does the filter hold for another owner, group or tenant; is what was removed, withdrawn, expired or hidden still counted, shown or allowed; the second call, the empty list, the last item, the boundary value. Then hold each function next to the ones like it: a filter, a check, a field or a step they all have and this one lacks, or two places that compute the same thing and disagree.',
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
    if (units?.length) left = ` Each is a table with everything that makes, reads, changes, removes or opens its records. Code that touches no table comes last (\`--all\` goes file by file instead).`;
    // No tables, or all of it: a function next to its neighbours, headed by its file.
    else units = codeParts(brain, (f) => !SKIP_HERE.test(f) && (!dirs.length || dirs.some((d) => f === d || f.startsWith(`${d}/`)))).map((p) => ({ file: p.file, line: p.line, end: p.end, name: p.name, fns: [p.key], text: render(p) }));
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
  keep(brain); const st = states(brain), known = recall(brain); stamp(units, st);
  fs.rmSync(dirOf(brain), { recursive: true, force: true }); fs.mkdirSync(dirOf(brain), { recursive: true });
  fs.writeFileSync(planFile(brain), JSON.stringify({ mode, sha, label, at: brain.git(['rev-parse', 'HEAD']) || '', run: `${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}-${process.pid}`, known, parts: made.map((p) => p.units) }));
  const where = (p) => { if (p.units[0].text.startsWith('== TABLE')) return [...new Set(p.units.map((u) => u.name))].slice(0, 9).join(', '); const by = new Map(); for (const u of p.units) { const d = path.dirname(u.file); by.set(d, (by.get(d) || 0) + 1); } return [...by].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([d]) => d).join(', '); };
  const readers = Math.max(1, Math.ceil(total / READER)), passes = 'abc'.split('').map((l) => Array.from({ length: readers }, (_, i) => `${l}${readers > 1 ? ` --share ${i + 1}/${readers}` : ''}`).join(', '));
  return [`${units.length} places in ${made.length} parts: ${label}.${left}`, ...made.map((p, k) => `${k + 1}. ${p.units.length} places, ${pagesOf(brain, p.units, mode).length} pages: ${where(p)}`),
    '', news(units, known), `Now start ${readers * 3} readers side by side on the strongest model you have${readers > 1 ? `, ${readers} for each pass` : ', one for each pass'}. Tell each only this, with its own pass (${passes.join('; ')}):`,
    '"In this repo run `node brain/neurolane.mjs probe pass <pass>` and do what it says until it says you are done. Change no code; its own commands may write their notes. Others read in the same copy: put helper files in a new temporary folder outside it."',
    'You read none of the code meanwhile. Then `probe judge`.'].filter((l) => l !== null).join('\n');
}

// A table with all the code around it, wherever that code lives. Read file by file, the rule a
// column states and the one function that breaks it are pages apart; here they are side by side, and
// the other tables a function touches name it.
const TABLE = 19_000; // characters of one table before it goes on in a second unit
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
    const own = within(t.file, t.line, t.end).filter((p) => p.head).map((p) => p.key);
    let cur = [], fns = [...own], z = decl.length, file = '', n = 0; const flush = () => { if (cur.length || !n) out.push({ file: t.file, line: t.line, end: t.end, name: t.name, fns, text: [n ? `== TABLE ${t.name}, its other code` : decl, ...cur].join('\n') }); n++; cur = []; fns = []; z = 60; file = ''; };
    for (const p of mine) { const x = render(p); if (z + x.length > TABLE && cur.length) flush(); if (p.file !== file) { cur.push(`== ${file = p.file}`); } cur.push(x); fns.push(p.key); z += x.length + 1; }
    if (cur.length || !n) flush();
  }
  // What no table claims, file by file: every pass reads all of the code.
  let cur = [], fns = [], z = 0, file = ''; const flush = () => { if (cur.length) out.push({ file, line: 1, end: 1, name: path.dirname(file), fns, text: ['== TABLE none by name: the rest of the code', ...cur].join('\n') }); cur = []; fns = []; z = 0; };
  for (const p of ps) { if (used.has(p) || !inDirs(p.file)) continue; used.add(p); const x = render(p); if (z + x.length > TABLE) flush(); if (p.file !== file || !cur.length) cur.push(`== ${file = p.file}`); cur.push(x); fns.push(p.key); z += x.length + 1; }
  flush();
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
  const pages = [], room = PAGE - 2600 - NOTE; let cur = [], fns = [], z = 0, file = ''; const done = () => { pages.push({ text: cur.join('\n'), fns }); cur = []; fns = []; z = 0; };
  const byTable = units[0]?.text.startsWith('== TABLE');
  if (mode === 'product' && !byTable) { const t = tablesFor(brain, units); if (t.length) { cur.push('== stored elsewhere, used here', ...t); z = cur.join('\n').length; } }
  for (const u of units) {
    let t = u.text; if (mode === 'product' && !byTable && u.file !== file) t = `== ${u.file}\n${t}`; file = u.file;
    if (t.length > room) t = `${t.slice(0, room)}\n  ... cut here: open ${u.file} from line ${u.line}`;
    if (z + t.length > room && cur.length) { done(); if (mode === 'product' && !byTable && !t.startsWith('== ')) t = `== ${u.file}\n${t}`; }
    cur.push(t); fns.push(...(u.fns || [])); z += t.length + 1;
  }
  if (cur.length) done();
  return pages;
}

// Every page once, but not from the first to the last: what is new, changed or least read comes first,
// and of the rest each pass starts in another place, so that no page always gets the tired end.
export function pass(brain, look, { share = '' } = {}) {
  const p = plan(brain), q = LOOKS[p.mode]['abc'.indexOf(look)], [k, m] = /^\d+\/\d+$/.test(share) ? share.split('/').map(Number) : [1, 1];
  if (!/^[abc]$/.test(look || '') || !q || k < 1 || k > m) throw new UserError('Name a pass: probe pass a, b or c (--share 1/2 when two readers divide it).');
  const all = p.parts.flatMap((u, i) => pagesOf(brain, u, p.mode).map((g, j) => ({ ...g, part: i + 1, page: j + 1, id: `${i + 1}.${j + 1}` })));
  const mine = all.filter((_, i) => Math.floor((i * m) / all.length) === k - 1), n = mine.length, off = Math.floor((n * 'abc'.indexOf(look)) / 3);
  const rank = (g) => Math.min(9, ...g.fns.map((f) => times(p, f))), order = mine.map((g, i) => ({ ...g, r: rank(g), i: (i - off + n) % n })).sort((a, b) => a.r - b.r || a.i - b.i);
  const shown = new Set(read(path.join(dirOf(brain), 'shown.jsonl')).filter((x) => x.look === look).map((x) => x.id)), g = order.find((x) => !shown.has(x.id)), at = mine.filter((x) => shown.has(x.id)).length + 1;
  const sub = `node brain/neurolane.mjs probe`;
  if (!g) { const c = read(path.join(dirOf(brain), 'suspects.jsonl')).filter((x) => x.who === look).length; return `You are done: all ${n} pages of pass ${look}${m > 1 ? ` ${share}` : ''} were shown, ${c} suspicions filed in it. Answer with just that number.`; }
  add(brain, 'shown', { look, id: g.id, fns: g.fns });
  return [g.text, '', before(brain, p, g), `-- Pass ${look}, page ${at} of ${n}. ${q}`,
    `-- Go through this page place by place before you go on. ${RULES.replace('probe suspect', `${sub} suspect --by ${look}`)}`, `-- Then: ${sub} pass ${look}${m > 1 ? ` --share ${share}` : ''}`].filter((l) => l !== null).join('\n');
}

// -- What earlier runs left behind.
// One file per run in brain/checks/, so that sessions on several branches never edit the same lines.
const checksDir = (brain) => path.join(brain.dir, 'checks');
const realFile = (brain) => path.join(indexDir(brain), 'probe-real.jsonl');

// What a function says, and what the few functions and tables it names say: when one of those
// changes, an answer about this one no longer holds.
function states(brain) {
  const ps = codeParts(brain), byName = new Map(), m = new Map();
  for (const p of ps) { const n = p.name.split('.').at(-1); (byName.get(n) || byName.set(n, []).get(n)).push(p); }
  for (const p of ps) {
    const near = new Set(); for (const w of new Set(p.rows.map((r) => r[2]).join(' ').match(/[A-Za-z_$][\w$]{3,}/g) || [])) { const d = byName.get(w); if (d && d.length <= 3) for (const x of d) if (x.file !== p.file || x.name !== p.name) near.add(`${x.key}:${x.hash}`); }
    m.set(p.key, { h: p.hash, d: hash([...near].sort().join()), file: p.file, line: p.line, end: p.end });
  }
  return m;
}
// Hunks name lines, records name functions.
function stamp(units, st) {
  const by = new Map(); for (const [k, x] of st) (by.get(x.file) || by.set(x.file, []).get(x.file)).push([k, x]);
  for (const u of units) {
    u.fns ||= (by.get(u.file) || []).filter(([, x]) => x.line <= u.line + u.text.split('\n').filter((l) => /^\s*\d+ [ +]/.test(l)).length && x.end >= u.line).map(([k]) => k);
    u.st = Object.fromEntries(u.fns.filter((f) => st.has(f)).map((f) => { const { h, d, line, end, file } = st.get(f); return [f, { h, d, line, end, file }]; }));
  }
}
const stOf = (p) => (p.st ||= Object.assign({}, ...p.parts.flat().map((u) => u.st)));

// { read: { function: { h, d, looks } }, no: { function: [{ h, d, text, why }] }, real: ..., at: the last run's commit }
function recall(brain) {
  const out = { read: {}, no: {}, real: {}, at: '', runs: 0 }; let names = [];
  try { names = fs.readdirSync(checksDir(brain)).filter((f) => f.endsWith('.jsonl')).sort(); } catch { return out; }
  for (const f of names) {
    const xs = read(path.join(checksDir(brain), f)); if (!xs.length) continue; out.runs++;
    for (const x of xs) {
      if (x.at) out.at = x.at;
      else if (x.looks) { const o = out.read[x.fn], same = o && o.h === x.h && o.d === x.d; out.read[x.fn] = { h: x.h, d: x.d, looks: (same ? o.looks : '') + x.looks }; }
      else if (x.no) (out.no[x.fn] ||= []).push(x);
    }
  }
  for (const x of read(realFile(brain))) (out.real[x.fn] ||= []).push(x);
  return out;
}
// 0: new or changed since it was read. 1: something it uses changed. Then one more for each reading.
function times(p, f) { const o = p.known.read[f], s = stOf(p)[f]; return !o || !s || o.h !== s.h ? 0 : o.d !== s.d ? 1 : 1 + o.looks.length; }
function news(units, known) {
  if (!known.runs) return null;
  const p = { known, parts: [units] }, n = { new: 0, changed: 0, near: 0, read: 0 };
  for (const f of new Set(units.flatMap((u) => u.fns))) n[!known.read[f] ? 'new' : ['changed', 'near'][times(p, f)] || 'read']++;
  return `From ${known.runs} earlier run${known.runs > 1 ? 's' : ''}: of the functions here ${n.changed} changed since they were read, ${n.near} use something that changed, ${n.new} were never read, ${n.read} are as they were. All are read again, those last.\n`;
}

let hunks = null;
function before(brain, p, g) {
  if (!p.known.runs) return null;
  const short = (f) => f.replace(/^.*\/([^/]+\/[^/]+)$/, '$1'), by = { changed: [], near: [], new: [] }, out = [], st = stOf(p);
  for (const f of new Set(g.fns)) { const t = times(p, f); if (!p.known.read[f]) by.new.push(f); else if (t < 2) by[t ? 'near' : 'changed'].push(f); }
  const list = (t, xs) => { if (xs.length) out.push(`   ${t}: ${xs.slice(0, 12).map(short).join(', ')}${xs.length > 12 ? ` and ${xs.length - 12} more` : ''}`); };
  list('changed since they were last read', by.changed); list('use something that changed since', by.near); list('never read before', by.new);
  if (p.known.at && by.changed.length) {
    hunks ||= readHunks(brain, p.known.at); let z = 0;
    for (const f of by.changed) for (const h of hunks.get(st[f]?.file) || []) {
      if (h.line > st[f].end || h.line + h.rows.length < st[f].line || h.said || !h.gone.length) continue;
      const t = h.rows.filter((r) => /^\s*(?:\d+ \+|-)/.test(r)).slice(0, 30).map((r) => r.slice(0, 180)).join('\n'); if (z + t.length > NOTE / 2) continue;
      h.said = true; z += t.length; out.push(`   ${short(f)}, what changed:`, t);
    }
  }
  for (const f of new Set(g.fns)) for (const [k, t] of [['real', 'already confirmed'], ['no', 'refuted earlier']]) for (const x of p.known[k][f] || []) if (x.h === st[f]?.h && x.d === st[f]?.d) out.push(`   ${t}, ${short(f)}: ${x.text.slice(0, 200)}${k === 'no' ? ` | because ${x.why.slice(0, 200)}` : ''}`);
  if (!out.length) return '-- Earlier runs read all of this page and it has not changed. That says it was read, not that it is right: they find only some of what is there.\n';
  let z = 0; const cut = out.filter((l) => (z += l.length + 1) < NOTE - 400);
  return ['-- From earlier runs (don\'t file again what is confirmed; a refutation holds for that one claim only):', ...cut, '   What is not named was read before and is unchanged: read, not proven right.', ''].join('\n');
}

// A run's reading and refutations go to brain/checks/, to be committed with the brain. What was
// confirmed stays on this machine: a weakness nobody has fixed yet does not belong in a shared repo.
function keep(brain) {
  let p; try { p = plan(brain); } catch { return null; } if (!p.run) return null;
  const st = stOf(p), looks = {}, done = verdicts(brain), out = [], real = [];
  for (const x of read(path.join(dirOf(brain), 'shown.jsonl'))) for (const f of x.fns) if (!(looks[f] || '').includes(x.look)) looks[f] = (looks[f] || '') + x.look;
  for (const [fn, l] of Object.entries(looks)) if (st[fn]) out.push({ fn, h: st[fn].h, d: st[fn].d, looks: l });
  for (const v of done.values()) {
    if (!/^(no|real)$/.test(v.is) || !st[v.fn]) continue;
    const x = { fn: v.fn, h: st[v.fn].h, d: st[v.fn].d, text: v.text, why: v.why.slice(0, 400), run: p.run };
    if (v.is === 'no') out.push({ ...x, no: true }); else real.push(x);
  }
  if (!out.length) return null;
  fs.mkdirSync(checksDir(brain), { recursive: true });
  const f = path.join(checksDir(brain), `${p.run}.jsonl`);
  fs.writeFileSync(f, `${[{ at: p.at }, ...out].map((x) => JSON.stringify(x)).join('\n')}\n`);
  const old = read(realFile(brain)).filter((x) => x.run !== p.run);
  fs.writeFileSync(realFile(brain), [...old, ...real].map((x) => `${JSON.stringify(x)}\n`).join(''));
  return path.relative(brain.root, f);
}

export function suspect(brain, at, text, { why = '', by = '' } = {}) {
  plan(brain);
  const [, file, line] = String(at || '').match(/^(?:\.\/)?(.+?):(\d+)/) || [];
  if (!file || !text) throw new UserError('Usage: probe suspect <file>:<line> "<what goes wrong, for whom, when>" --why "<the code that shows it>"');
  if (!fs.existsSync(path.join(brain.root, file))) throw new UserError(`No file ${file} here. Give the path from the repo's top folder.`);
  add(brain, 'suspects', { file, line: +line, text, why, who: by });
  return 'Filed.';
}

// Suspicions about one function are one question, however many readers had it and however they put it.
function groups(brain) {
  const xs = read(path.join(dirOf(brain), 'suspects.jsonl')), syms = new Map(), out = new Map();
  for (const s of allSymbols(loadCodeIndex(brain))) if (s.kind !== 'file' && s.kind !== 'class') (syms.get(s.file) || syms.set(s.file, []).get(s.file)).push(s);
  for (const x of xs) {
    const s = (syms.get(x.file) || []).filter((q) => q.line - 3 <= x.line && q.end >= x.line).sort((a, b) => (a.end - a.line) - (b.end - b.line))[0];
    const key = s ? `${x.file}#${s.name}:${s.line}` : `${x.file}:${Math.round(x.line / 15)}`;
    const g = out.get(key) || { file: x.file, line: x.line, s, xs: [] }; out.set(key, g); g.xs.push(x);
  }
  // Numbered in the order they came in, so a number keeps its meaning while readers still write.
  return [...out.values()].map((g, i) => ({ ...g, id: i + 1, by: new Set(g.xs.map((x) => x.who)).size }));
}
const verdicts = (brain) => { const m = new Map(); for (const v of read(path.join(dirOf(brain), 'verdicts.jsonl'))) m.set(v.id, v); return m; };

// Readers that say the same need one line: a claim is new when its words are.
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
  const st = stOf(plan(brain)), all = new Map(groups(brain).map((g) => [g.id, g])), out = [];
  if (!args.length || args.length % 3) throw new UserError('Usage: probe verdict <number> real|old|no|open "<evidence>" [<number> ...]');
  for (let i = 0; i < args.length; i += 3) {
    const [id, is, why] = [Number(args[i]), args[i + 1], args[i + 2]], g = all.get(id);
    if (!g || !/^(real|old|no|open)$/.test(is) || !why) throw new UserError(`Not recorded from here on: ${args.slice(i, i + 3).join(' ')}. A verdict is a number, one of real, old, no, open, and the evidence.`);
    // Said in full now: once the code moves on, the same number can stand for another suspicion.
    const fn = Object.keys(st).find((f) => st[f].file === g.file && st[f].line <= g.line && st[f].end >= g.line);
    add(brain, 'verdicts', { id, is, why, file: g.file, line: g.line, fn, text: picked(g.xs).map((q) => q.text.slice(0, 200)).join(' / ').slice(0, 400) }); out.push(`${id} ${is}`);
  }
  return `Recorded: ${out.join(', ')}.`;
}

export function probeReport(brain) {
  const p = plan(brain), done = verdicts(brain), all = groups(brain), of = (is) => all.filter((g) => done.get(g.id)?.is === is), shown = read(path.join(dirOf(brain), 'shown.jsonl'));
  const line = (g) => `${g.id}. ${g.file}:${g.line}${g.s ? ` ${g.s.name}` : ''}: ${done.get(g.id).why}`;
  const ids = p.parts.flatMap((u, i) => pagesOf(brain, u, p.mode).map((_, j) => `${i + 1}.${j + 1}`));
  const unread = ['a', 'b', 'c'].map((l) => { const seen = new Set(shown.filter((x) => x.look === l).map((x) => x.id)), n = ids.filter((x) => seen.has(x)).length; return n < ids.length ? `pass ${l} ${n} of ${ids.length} pages` : null; }).filter(Boolean);
  const file = keep(brain), open = all.filter((g) => !done.has(g.id) || done.get(g.id).is === 'open');
  return [`Probe of ${p.label}: ${all.length} suspicions, ${of('real').length} real, ${of('old').length} older than the change, ${of('no').length} refuted, ${open.length} open.`,
    ...of('real').map(line), ...(of('old').length ? ['Already so before:', ...of('old').map(line)] : []),
    unread.length ? `Not read to the end: ${unread.join(', ')}. Start those passes again.` : 'Every page was read in all three passes.',
    open.length ? `Without a verdict: ${open.map((g) => g.id).join(', ')}.` : '',
    file ? `Kept for the next run in ${file}: what was read and what was refuted. Commit it with the brain. What is real is kept on this machine only.` : ''].filter(Boolean).join('\n');
}
