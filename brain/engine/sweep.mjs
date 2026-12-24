// Reading a codebase without reading it twice: pages of code with only its logic left (no
// comments, imports, log lines or layout), and a record on disk of what was already shown. Agents
// that search a codebase for problems mostly report what they saw; what they miss is code they
// never opened, while the same few well-known files are read again and again. So each call shows
// the next unread part, a second session goes on where the first stopped, and code that changed
// since it was shown comes back.
import fs from 'node:fs';
import path from 'node:path';
import { loadCodeIndex, indexDir, stripStrings, multilineStrings } from './codeindex.mjs';
import { SOURCE, SKIP, pathLeads } from './habits.mjs';
import { TESTY } from './review.mjs';
import { hash } from './store.mjs';

const PAGE = 28_000; // characters: just under what agents' shells show of one command
const HEAD = 420; // a class's own settings (fields, permissions, limits), on one line
const NO_BRACES = /\.(py|rb|exs?|lua)$/i, HASH = /\.(py|rb|exs?|sh|bash)$/i;
const IMPORT = /^\s*(import\b(?!\()|from\s+[\w.]+\s+import\b|using\s+[\w.]+;|package\s|use\s+[\w:\\{]+|#include|require(_relative)?\s|(?:const|let|var)\s+[\w{}\s,:$]+=\s*require\()/;
const LOG = /^\s*(?:(?:self|this|app|req|request)\.)?_?(?:logger|logging|log|console|LOG|LOGGER|slog)\.\w+\(/;
const CLOSER = /^[\s)\]};,]*(?:end)?[\s)\]};,]*$/;
const GOES_ON = /(?:[,([+\-*/&|?:=.\\]|&&|\|\||=>|\b(?:and|or|not|in|return))$/;
const WENT_ON = /^\s*(?:[.)\]?+*/&|]|&&|\|\||:\s|(?:and|or)\b)/;

// Prose inside quotes says little: its first words are enough. Queries, patterns and keys stay whole.
const PROSE = /"(?:[^"\\]|\\.){40,}"|'(?:[^'\\]|\\.){40,}'/g;
const shorten = (l) => l.replace(PROSE, (m) => (/^.(?:[A-Za-z,.'’]+\s){5}/.test(m) && !/\b(select|insert|update|delete|where|from|join)\b.*[=(*]/i.test(m) ? `${m.slice(0, 22)}…${m[0]}` : m));

// Without its comment, given which characters are inside strings.
function uncomment(l, file, st) {
  let m = stripStrings(l), cut = m.length;
  if (HASH.test(file)) { const c = m.match(/(^|\s)#(?![{!])/); if (c) cut = c.index; return l.slice(0, cut); }
  if (st.block) { const e = m.indexOf('*/'); if (e < 0) return ''; st.block = false; l = ' '.repeat(e + 2) + l.slice(e + 2); m = ' '.repeat(e + 2) + m.slice(e + 2); }
  for (let b; (b = m.indexOf('/*')) >= 0;) {
    const e = m.indexOf('*/', b + 2);
    if (e < 0) { st.block = true; l = l.slice(0, b); m = m.slice(0, b); break; }
    l = l.slice(0, b) + l.slice(e + 2); m = m.slice(0, b) + m.slice(e + 2);
  }
  const c = m.match(/(^|[\s;{}(),])\/\//);
  return c ? l.slice(0, c.index + c[1].length) : l;
}

// Lines a..b (1-based) as one statement per line: [[line, depth, text]].
export function compact(lines, a, b, file) {
  const out = [], st = { block: false }, py = NO_BRACES.test(file);
  let cur = null, depth = 0, base = null, doc = null;
  const flush = () => { if (cur && !LOG.test(cur.text) && !IMPORT.test(cur.text) && !CLOSER.test(cur.text)) out.push([cur.line, cur.ind, shorten(cur.text)]); cur = null; depth = 0; };
  for (let i = a; i <= b; i++) {
    let l = lines[i - 1] ?? '';
    if (/\.py$/i.test(file) && !cur) { // a docstring: a statement that is only a string
      if (doc) { if (l.includes(doc)) doc = null; continue; }
      const d = l.match(/^\s*[rRuUbB]?("""|''')/);
      if (d) { if (!l.slice(d[0].length).includes(d[1])) doc = d[1]; continue; }
    }
    if (!lines.prose?.has(i)) l = uncomment(l, file, st);
    if (!l.trim()) continue;
    const m = stripStrings(l), t = l.trim();
    if (!cur) {
      const ind = l.match(/^\s*/)[0].replace(/\t/g, '    ').length;
      if (base === null) base = ind;
      cur = { line: i, ind: Math.max(0, ind - base), text: t };
    } else cur.text += (/[([.]$/.test(cur.text) || /^[)\].,;]/.test(t) ? '' : ' ') + t;
    for (const c of lines.prose?.has(i) ? '' : m) { if ('(['.includes(c) || py && c === '{') depth++; else if (')]'.includes(c) || py && c === '}') depth--; }
    const next = lines[i] ?? '';
    const more = py ? depth > 0 || /\\$/.test(t) || lines.prose?.has(i + 1) && lines.prose?.has(i)
      : cur.text.length < 1500 && !/[{};]$/.test(m.trim()) && (GOES_ON.test(m.trim()) || WENT_ON.test(next));
    if (py && /\\$/.test(cur.text)) cur.text = cur.text.slice(0, -1).trimEnd();
    if (!more) flush();
  }
  flush();
  // An error passed straight on (Go: if err != nil { return ..., err }) decides nothing. Anything else done with it stays.
  return out.filter(([, ind, t], i) => !(/^if err != nil \{$/.test(t) && /^return\b(?:.*, ?)?\s*err$/.test(out[i + 1]?.[2] || '')) && !(/^return\b(?:.*, ?)?\s*err$/.test(t) && out[i - 1]?.[2] === 'if err != nil {' && out[i - 1][1] < ind));
}

// How much a line decides or changes. Only the order of reading depends on this, never whether a
// part is shown: every function has its turn.
const WEIGHS = [
  [3, /\b(?:\w*(?:save|create|update|delete|insert|remove|destroy|upsert|commit|execute|transfer|refund|charge|grant|revoke|send|publish|write)\w*)\s*\(/i],
  [2, /(?:^|\s)[\w$]+(?:\.|->)[\w.$]+\s*(?:[-+*/|]?=)(?!=)/],
  [2, /\b\w*(?:find|filter|where|query|select|fetch|get_object|lookup)\w*\s*\(/i],
  [3, /permission|authori[sz]|allowed|forbidden|denied|is_?admin|is_?owner|\brole/i],
  [3, /secret|token|nonce|passw|session|signature|hmac|cookie|csrf|redirect|sanitiz|escape|\bsafe/i],
  [2, /amount|price|total|round|decimal|currency|balance|\btax|discount|\bfee/i],
  [2, /expir|deadline|timezone|\bdate|time_?delta|duration|\bnow\b|\bttl\b/i],
  [2, /status|\bstate\b|quota|limit|\bmax|\bmin|count|available|cache|invalidate|lock|atomic|transaction/i],
  [1, /^(?:\}?\s*el)?(?:if|elif|elsif|unless|while|switch|case|when|match|guard)\b/],
];
const weigh = (rows) => rows.reduce((s, [, , t]) => s + WEIGHS.reduce((x, [w, re]) => x + (re.test(t) ? w : 0), 0), 0);

// Someone else's code kept in the repo (a bundled library says so at its top), and code a tool wrote
// (an API client made from a schema): not this system's logic.
const topComment = (t) => { const ls = t.slice(0, 20_000).split('\n'), n = ls.findIndex((l) => !/^\s*(?:\/[/*]|\*|#|--|<!--|$)/.test(l)); return ls.slice(0, n < 0 ? ls.length : n).join('\n'); };
const GENERATED = /@generated\b|\b(?:auto[- ]?generated|generated by|code generated)\b[\s\S]{0,200}\b(?:do not (?:edit|modify)|openapi|swagger|protoc|protobuf|graphql)\b|\bdo not (?:edit|modify)\b[^\n]{0,80}\bgenerated\b/i;
const bundled = (file, t) => GENERATED.test(topComment(t)) || /\.(m?js|cjs)$/i.test(file) && (/^\s*(?:\/\*!|(?:\/\/|\/?\*+).*(?:@license|@preserve|\bv?\d+\.\d+\.\d+\b))/im.test(t.slice(0, 1200)) || t.length > 5000 && t.length / t.split('\n').length > 200);

const FN = new Set(['function', 'method', 'constructor']);
// Every part of the repo's code: functions, what a class sets for itself, and code outside both.
export function parts(brain, only = () => true) {
  const code = loadCodeIndex(brain), out = [];
  for (const [file, f] of Object.entries(code.files)) {
    if (!SOURCE.test(file) || SKIP.test(file) || TESTY(file) || /\.d\.ts$/i.test(file) || !only(file)) continue;
    let t; try { t = fs.readFileSync(path.join(brain.root, file), 'utf8'); } catch { continue; }
    if (bundled(file, t)) { out.left = (out.left || 0) + 1; continue; }
    const lines = t.split('\n'); lines.prose = multilineStrings(lines, file);
    const fns = f.syms.filter((s) => FN.has(s.kind) && s.end > s.line), cls = f.syms.filter((s) => s.kind === 'class' && s.end > s.line);
    const top = fns.filter((s) => !fns.some((o) => o !== s && o.line <= s.line && o.end >= s.end && (o.line < s.line || o.end > s.end)));
    const taken = new Set(), at = [];
    const put = (name, a, b, rows, head) => {
      if (!rows.length) return;
      if (!head && rows.length > 1) { // a function longer than a third of a page is read in pieces
        let k = 0, z = 0; while (k < rows.length && z < PAGE / 3) z += rows[k++][2].length + 4;
        if (k < rows.length) { put(name, a, rows[k][0] - 1, rows.slice(0, k)); put(name, rows[k][0], b, rows.slice(k)); return; }
      }
      const text = rows.map((r) => r[2]).join('\n'); at.push({ file, name, line: a, end: b, rows, head, key: `${file}#${name}`, hash: hash(text), w: weigh(rows) }); };
    for (const s of top) {
      let a = s.line; while (a > 1 && /^\s*(?:@|#\[|\[\w)/.test(lines[a - 2] || '')) a--;
      for (let i = a; i <= s.end; i++) taken.add(i);
      const c = cls.filter((x) => x.line < s.line && x.end >= s.end).pop();
      put(`${c ? `${c.name}.` : ''}${s.name}`, a, s.end, compact(lines, a, s.end, file));
    }
    for (const c of cls) {
      const own = []; let i = c.line;
      const inner = cls.filter((x) => x !== c && x.line > c.line && x.end <= c.end);
      while (i <= c.end) {
        if (taken.has(i) || inner.some((x) => x.line <= i && x.end >= i)) { i++; continue; }
        let j = i; while (j < c.end && !taken.has(j + 1) && !inner.some((x) => x.line === j + 1)) j++;
        own.push(...compact(lines, i, j, file)); i = j + 1;
      }
      for (let k = c.line; k <= c.end; k++) if (!inner.some((x) => x.line <= k && x.end >= k)) taken.add(k);
      if (own.length) put(c.name, c.line, c.end, own, true);
    }
    // Code outside any definition: scripts, and handlers passed inline (router.post('/pay', async (req, res) => {...})).
    const rest = []; let run = null;
    for (let i = 1; i <= lines.length + 1; i++) {
      const free = i <= lines.length && !taken.has(i);
      if (free && !run) run = [i, i]; else if (free) run[1] = i;
      if (!free && run) { rest.push(run); run = null; }
    }
    for (const [a, b] of rest) {
      const rows = compact(lines, a, b, file); let block = [];
      const flush = () => { if (block.length) put(`lines ${block[0][0]}`, block[0][0], block.at(-1)[0], block); block = []; };
      for (const r of rows) { if (r[1] === 0 && block.reduce((s, x) => s + x[2].length, 0) > 700) flush(); block.push(r); }
      flush();
    }
    // Two definitions of one name in a file (overloads, properties) are two parts.
    const n = new Map(); for (const p of at) { const k = n.get(p.key) || 0; n.set(p.key, k + 1); if (k) p.key += `~${k + 1}`; }
    out.push(...at.sort((x, y) => x.line - y.line));
  }
  return out;
}

export const render = (p) => {
  if (p.head) { const t = p.rows.map((r) => r[2]).join('; '); return `${p.line} ${t.length > HEAD ? `${t.slice(0, HEAD)}…` : t}`; }
  return p.rows.map(([n, ind, t], i) => `${i === 0 || i % 8 === 0 ? `${n} ` : ''}${' '.repeat(Math.min(12, Math.round(ind / (/\.(py|php|java|cs|kt|rs|go|swift)$/i.test(p.file) ? 4 : 2))))}${t}`).join('\n');
};

// What the rest of the code says about a part, printed under it: its peers live in files the reader
// may never open, and a step they have and this lacks can't be noticed from here. One line each, two at most.
function beside(brain, all) {
  const by = new Map(); for (const p of all) (by.get(p.file) || by.set(p.file, []).get(p.file)).push(p);
  for (const x of pathLeads(brain)) {
    if (x.kind === 'member' || x.kind === 'habit') continue; // too often harmless to interrupt reading
    const p = (by.get(x.f.file) || []).filter((q) => !q.head).find((q) => q.line <= x.line && q.end >= x.line);
    if (p && (p.notes ||= []).length < 2) { p.notes.push(`  ?? ${x.line}: ${x.text}.`); }
  }
}

const seenFile = (brain) => path.join(indexDir(brain), 'seen.json');
export function readSeen(brain) { try { return JSON.parse(fs.readFileSync(seenFile(brain), 'utf8')); } catch { return {}; } }

// Several agents read at once: what they recorded meanwhile is kept, and the file is swapped in whole.
function remember(brain, shown) {
  const s = readSeen(brain); for (const p of shown) s[p.key] = p.hash;
  const tmp = `${seenFile(brain)}.${process.pid}`;
  try { fs.writeFileSync(tmp, JSON.stringify(s)); fs.renameSync(tmp, seenFile(brain)); } catch { /* read-only checkout */ }
}

// The next unread page. Neighbours stay together: a mistake often shows next to the code that does
// the same thing right, so a file's parts are read in one go, in blocks of about a hundred lines.
export function sweep(brain, dirs = [], { chars = PAGE, peek = false, all = null } = {}) {
  const under = (f) => !dirs.length || dirs.some((d) => f === d || f.startsWith(d.replace(/\/?$/, '/')));
  all ||= parts(brain, under); const seen = readSeen(brain);
  if (!all.length) return { text: 'No code found there.', left: 0, total: 0 };
  const todo = all.filter((p) => seen[p.key] !== p.hash);
  if (!all.asked) { all.asked = true; beside(brain, all); }
  const blocks = [];
  for (const p of todo) {
    p.out = render(p) + (p.notes ? `\n${p.notes.join('\n')}` : ''); const b = blocks.at(-1);
    if (b && b.file === p.file && b.size + p.out.length < chars / 8) { b.ps.push(p); b.size += p.out.length + 1; b.w += p.w; } else blocks.push({ file: p.file, ps: [p], size: p.out.length + p.file.length + 4, w: p.w });
  }
  // A short block isn't better for being short: a few hundred characters are added to each.
  blocks.sort((a, b) => b.w / (b.size + 300) - a.w / (a.size + 300));
  const take = []; let used = 200;
  for (const b of blocks) { if (used + b.size > chars) { if (take.length) continue; } take.push(b); used += b.size; if (used > chars * 0.97) break; }
  take.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.ps[0].line - b.ps[0].line));
  const size = (xs) => xs.reduce((s, p) => s + (p.out ?? render(p)).length + 1, 0);
  const shown = take.flatMap((b) => b.ps), total = size(all), before = total - size(todo), now = size(shown);
  let file = null; const out = [];
  for (const b of take) { if (b.file !== file) out.push(`== ${file = b.file}`); for (const p of b.ps) out.push(p.out); }
  if (!peek) remember(brain, shown);
  const pc = (n) => `${Math.round((100 * n) / total)}%`, left = todo.length - shown.length;
  const tail = shown.length ? `-- shown now ${pc(before + now)} of the logic${dirs.length ? ` in ${dirs.join(', ')}` : ''}; ${left} parts left${left ? ', about ' + Math.ceil((total - before - now) / chars) + ' more pages' : ''}${all.left ? `; ${all.left} bundled library files left out` : ''}.` : `Everything here was shown already and hasn't changed since. Start over with --again.`;
  const ask = shown.length ? `-- Before the next page, go back over this one part by part: a condition reversed or looser than its neighbour's, a step or a filter its peers have (?? lines point at some), a wrong variable or name, a value not refreshed. Note each suspect, check it, then go on.` : '';
  return { text: [...out, ask, tail].filter(Boolean).join('\n'), left, total: all.length, shown };
}

// The parts the reader names: a folder, a file, or file:function,function. Shown in that order, only
// what no session was shown since it changed. Readers judge from names where trouble sits better than
// any count of telling words does (training: 26 planted bugs against 14), so the choice is theirs;
// remembering what was read, across sessions, is ours.
export function pick(brain, wants, { chars = PAGE, quiet = false } = {}) {
  const q = wants.map((w) => { const [, f, n] = w.match(/^([^:]+)(?::(.+))?$/) || [, w]; return { f: f.replace(/^\.\//, '').replace(/\/$/, ''), names: n ? n.split(',') : null }; });
  const hits = (p, x) => (p.file === x.f || p.file.startsWith(`${x.f}/`)) && (!x.names || x.names.some((n) => p.name === n || p.name.split(/[.]/).pop() === n));
  const all = parts(brain, (f) => q.some((x) => f === x.f || f.startsWith(`${x.f}/`))), seen = readSeen(brain);
  const mine = q.flatMap((x) => all.filter((p) => hits(p, x))).filter((p, i, a) => a.indexOf(p) === i);
  const none = q.filter((x) => !all.some((p) => hits(p, x))).map((x) => x.f + (x.names ? `:${x.names}` : ''));
  const todo = mine.filter((p) => seen[p.key] !== p.hash), was = mine.length - todo.length;
  beside(brain, todo);
  const out = [], shown = []; let used = 300, file = null;
  for (const p of todo) {
    const t = render(p) + (p.notes ? `\n${p.notes.join('\n')}` : '');
    if (used + t.length > chars && shown.length) break;
    if (p.file !== file) { out.push(`== ${file = p.file}`); used += file.length + 4; }
    out.push(t); used += t.length + 1; shown.push(p); seen[p.key] = p.hash;
  }
  remember(brain, shown);
  const rest = todo.slice(shown.length), files = [...new Set(rest.map((p) => p.file))];
  if (none.length) out.push(`-- not found: ${none.join(' ')}`);
  if (was && !quiet) out.push(`-- left out, shown before and unchanged: ${was} of ${mine.length} parts`);
  if (quiet) out.push(rest.length ? `-- about ${Math.ceil(rest.reduce((s, p) => s + render(p).length + 1, 0) / chars)} more pages in this part: run the same command again` : '-- that was the last page of this part');
  else if (rest.length) out.push(`-- page full. Not shown yet: ${files.slice(0, 12).join(' ')}${files.length > 12 ? ` and ${files.length - 12} more files` : ''}`);
  return out.join('\n');
}

// The whole codebase divided between n readers: neighbouring files stay together, every part holds
// about the same amount of logic, nothing is left out. One reader given everything opens the few files
// it expects trouble in; a reader given one part reads that part. Only code nobody was shown since it
// changed counts, so the next audit is as big as what changed.
const splitFile = (brain) => path.join(indexDir(brain), 'split.json');
export function split(brain, n, { chars = 560_000, dirs = [] } = {}) {
  const seen = readSeen(brain), size = new Map();
  for (const p of parts(brain, (f) => !dirs.length || dirs.some((d) => f === d || f.startsWith(`${d}/`)))) if (seen[p.key] !== p.hash) size.set(p.file, (size.get(p.file) || 0) + render(p).length + 1);
  const files = [...size].sort(([a], [b]) => (a < b ? -1 : 1)), total = files.reduce((s, x) => s + x[1], 0);
  if (!total) return 'Nothing to divide: all of it was shown already and has not changed since.';
  n = Math.min(n || Math.max(1, Math.ceil(total / chars)), files.length);
  const out = Array.from({ length: n }, () => ({ files: [], size: 0 })); let i = 0, z = 0;
  for (const [f, c] of files) { while (i < n - 1 && z + c / 2 > (total * (i + 1)) / n) i++; out[i].files.push(f); out[i].size += c; z += c; }
  fs.writeFileSync(splitFile(brain), JSON.stringify(out.map((x) => x.files)));
  return [`${n} parts, each about ${Math.round(total / n / 1000)}k characters of logic (${Math.ceil(total / n / PAGE)} pages). Give each to its own agent, which runs \`sweep --part <number>\` until its part is done:`,
    ...out.map((x, k) => { const by = new Map(); for (const f of x.files) { const d = f.split('/').slice(0, 3).join('/').replace(/\/[^/]*\.\w+$/, ''); by.set(d, (by.get(d) || 0) + size.get(f)); } return `${k + 1}. ${[...by].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([d]) => d).join(', ')}${by.size > 8 ? ` and ${by.size - 8} more folders` : ''}`; })].join('\n');
}
export function partFiles(brain, k) { try { return JSON.parse(fs.readFileSync(splitFile(brain), 'utf8'))[k - 1] || null; } catch { return null; } }

// What is left to read, by name: folders first, and for a named folder its files and functions.
export function unread(brain, dirs = [], { chars = 14_000 } = {}) {
  if (!dirs.length) return sweepStatus(brain);
  const seen = readSeen(brain), by = new Map();
  for (const p of parts(brain, (f) => dirs.some((d) => f === d || f.startsWith(`${d}/`)))) if (seen[p.key] !== p.hash && !p.head) (by.get(p.file) || by.set(p.file, new Set()).get(p.file)).add(p.name.split('.').pop());
  const lines = [...by].map(([f, n]) => `${f}: ${[...n].join(' ')}`), out = []; let z = 0;
  for (const l of lines) { if (z + l.length > chars) break; out.push(l); z += l.length + 1; }
  if (out.length < lines.length) out.push(`-- ${lines.length - out.length} more files: name a smaller folder`);
  return out.join('\n') || 'Everything there was shown already and has not changed since.';
}

// How much of a neuron's code some session was shown since it last changed. Read from the record on
// disk, so it is about the code as it is now. Nothing is said before the first sweep.
export function readShare(brain, files) {
  const mine = new Set(files), seen = readSeen(brain); let all = 0, read = 0;
  if (Object.keys(seen).length) for (const p of parts(brain, (f) => mine.has(f))) { const z = p.rows.reduce((s, r) => s + r[2].length, 0); all += z; if (seen[p.key] === p.hash) read += z; }
  return all ? `Read by a sweep: ${Math.round((100 * read) / all)}% of its code as it is now` : '';
}

// Where reading stands, folder by folder.
export function sweepStatus(brain, dirs = []) {
  const seen = readSeen(brain), by = new Map();
  for (const p of parts(brain, (f) => !dirs.length || dirs.some((d) => f.startsWith(d)))) {
    const d = path.dirname(p.file), x = by.get(d) || { n: 0, s: 0, c: 0 }; by.set(d, x);
    const z = p.rows.reduce((s, r) => s + r[2].length, 0); x.c += z; x.n++; if (seen[p.key] === p.hash) x.s += z;
  }
  return [...by].sort((a, b) => b[1].c - b[1].s - (a[1].c - a[1].s)).slice(0, 40).map(([d, x]) => `${d}: ${Math.round((100 * x.s) / (x.c || 1))}% shown, ${Math.round((x.c - x.s) / 1000)}k characters left`).join('\n') || 'No code found there.';
}
export function forget(brain, dirs = []) {
  const s = readSeen(brain); for (const k of Object.keys(s)) if (!dirs.length || dirs.some((d) => k.startsWith(d))) delete s[k];
  fs.writeFileSync(seenFile(brain), JSON.stringify(s));
}
