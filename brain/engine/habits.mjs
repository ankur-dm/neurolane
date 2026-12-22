// The common-sense path. Anything a codebase keeps (a table, a value, a function's result) has a life
// that can be expected before reading it: something creates it, checks it, reads it, computes from it
// and removes it, and places that do the same job usually do it the same way. This module reads that
// from the code each time and says only where a place breaks the habit of the places like it:
//   habit    most functions that do A also do B, and this one does A without B;
//   argument most calls of F pass K (a scope, an owner, a lock), and this one doesn't;
//   member   most classes of a kind declare M (a permission, a limit), or give it one value;
//   compare  the same two things are compared one way everywhere but here;
//   twin     two near-copies differ by one condition;
//   reach    the same stored thing is looked up elsewhere with a step or a key more;
//   group    a set of named values leaves one out, or has one twice, compared to its peers.
// Nothing here is a list of known names: what counts as normal is counted from the repo it runs in.
// A lead is a question, not a verdict. The map stays on disk; callers get a handful of lines.
import fs from 'node:fs';
import path from 'node:path';
import { loadCodeIndex, multilineStrings, stripStrings, symbolsNamed } from './codeindex.mjs';
import { hash } from './store.mjs';
import { TESTY } from './review.mjs';

export const SOURCE = /\.(py|m?[jt]sx?|cjs|mts|cts|go|java|kt|kts|rb|php|cs|scala|swift|dart|rs)$/i;
export const SKIP = /(^|\/)(vendor|node_modules|third_party|site-packages|\.venv|venv|dist|build|migrations|docs?|examples?)\/|^brain\/|\.min\.|(^|\/)_[^/]*build\/|(^|\/)(tests?|conftest|test_\w+)\.\w+$/;
const WORDS = new Set('if for while switch catch return and or not in is print len str int float bool list dict set tuple isinstance getattr setattr hasattr super range type function def class new typeof await async with elif else except lambda yield assert raise throw del import from as'.split(' '));
const MIN = 4, SHARE = 0.8;

// Text of lines a..b (1-based) with comments, prose and the inside of strings blanked.
function codeText(lines, a, b) {
  const out = [];
  for (let i = a; i <= b && i <= lines.length; i++) {
    const l = lines[i - 1];
    out.push(lines.prose.has(i) || /^\s*(#|\/\/|\*)/.test(l) ? '' : stripStrings(l).replace(/(^|\s)(#|\/\/)\s.*$/, '$1'));
  }
  return out.join('\n');
}

// Every call in a text: { head, name, kws, at } where head is the capitalised thing it starts from.
function callsOf(text) {
  const out = [];
  for (const m of text.matchAll(/((?:[A-Za-z_$][\w$]*\s*\.\s*)*)([A-Za-z_$][\w$]*)\s*\(/g)) {
    if (WORDS.has(m[2]) || /\b(def|class|function|func|fn|fun)\s+$/.test(text.slice(Math.max(0, m.index - 10), m.index))) continue;
    let d = 0, i = m.index + m[0].length - 1, start = i + 1; const kws = [], from = i; let arg = start, nargs = 0;
    const end = Math.min(text.length, i + 4000);
    for (; i < end; i++) {
      const c = text[i];
      if (c === '(' || c === '[' || c === '{') d++;
      else if (c === ')' || c === ']' || c === '}') d--;
      if ((c === ',' && d === 1) || d === 0) {
        const a = text.slice(arg, i).trim();
        if (a) nargs++;
        const k = a.match(/^([A-Za-z_]\w*)\s*=(?![=>])/) || (/^\*\*|^\.\.\./.test(a) ? [0, '**'] : null);
        if (k) kws.push(k[1]);
        arg = i + 1;
        if (d === 0) break;
      }
    }
    const head = (m[1].match(/[A-Z][\w$]*[a-z][\w$]*/) || [''])[0];
    out.push({ head, recv: m[1].replace(/\s|\.$/g, ''), name: m[2], kws, nargs, at: m.index + m[0].indexOf(m[2]), from });
  }
  return out;
}

const lineAt = (text, at, base) => { let n = base; for (let i = 0; i < at; i++) if (text.charCodeAt(i) === 10) n++; return n; };
const OPS = { '<': '>', '>': '<', '<=': '>=', '>=': '<=' };
const last = (x) => x.replace(/\s|\(\)/g, '').split('.').pop();

// Read the repo once: every function and class with what it does.
export function readHabits(brain) {
  if (brain._habits) return brain._habits;
  const code = loadCodeIndex(brain), fns = [], classes = [], linesOf = new Map();
  for (const [file, f] of Object.entries(code.files)) {
    if (!SOURCE.test(file) || SKIP.test(file) || TESTY(file)) continue;
    let t; try { t = fs.readFileSync(path.join(brain.root, file), 'utf8'); } catch { continue; }
    const lines = t.split('\n'); lines.prose = multilineStrings(lines, file); linesOf.set(file, lines);
    const cls = f.syms.filter((s) => s.kind === 'class' && s.end > s.line);
    for (const c of cls) {
      const head = codeText(lines, c.line, Math.min(c.end, c.line + 6)).split(/:\s*$|\{/m)[0];
      const bases = [...new Set([...((head.match(/\(([\s\S]*)\)/) || head.match(/\b(?:extends|implements|:)\s+([\s\S]*)/) || [])[1] || '').matchAll(/([A-Z]\w+)/g)].map((m) => m[1]))].filter((b) => b !== c.name);
      const members = new Map();
      let ind = null;
      for (let i = c.line + 1; i <= c.end; i++) {
        const l = lines[i - 1]; if (!l?.trim() || lines.prose.has(i)) continue;
        const m = l.match(/^(\s+)(?:(?:static|readonly|public|private|protected|async|def|func|fun)\s+)*([A-Za-z_]\w*)\s*(?::[^=]+)?(=(?!=)|\()\s*(.*)$/);
        const sp = l.match(/^\s*/)[0].length;
        if (ind === null && sp > 0) ind = sp;
        if (m && sp === ind && !/^\s*(return|if|for|with|raise|assert)\b/.test(l)) members.set(m[2], { line: i, value: m[3] === '=' ? m[4].trim().replace(/,$/, '') : '()' });
      }
      classes.push({ file, name: c.name, line: c.line, end: c.end, bases, members });
    }
    for (const s of f.syms) {
      if (!['function', 'method', 'constructor'].includes(s.kind) || !(s.end > s.line)) continue;
      let top = s.line; while (top > 1 && /^\s*@/.test(lines[top - 2] || '')) top--;
      const text = codeText(lines, s.line, s.end), body = text.slice(text.indexOf('\n') + 1);
      const inner = cls.filter((c) => c.line < s.line && c.end >= s.end).pop();
      const fn = { file, name: s.name, line: s.line, end: s.end, cls: inner?.name || '', text, calls: callsOf(body).map((c) => ({ ...c, line: lineAt(body, c.at, s.line + 1) })), does: new Map(), cmps: [] };
      const add = (k, line) => { if (!fn.does.has(k)) fn.does.set(k, line); };
      for (let i = top; i < s.line; i++) { const m = lines[i - 1].match(/^\s*@([\w.]+)/); if (m) add(`@${last(m[1])}`, i); }
      for (const c of fn.calls) add(`${c.name}()`, c.line);
      body.split('\n').forEach((l, i) => {
        const at = s.line + 1 + i;
        if (/^\s*(?:\}?\s*el)?(?:if|elsif|unless|assert|while)\b|\bfilter\(|\bexclude\(|\bwhere\(/.test(l)) for (const m of l.matchAll(/\.\s*([a-z_]\w{3,})\b(?!\s*\()|\b([a-z]\w{3,})\s*=(?![=>])/g)) add(`? ${(m[1] || m[2]).split('__')[0]}`, at);
        for (const m of l.matchAll(/\.\s*([a-z_]\w{2,})\b(?!\s*\()(\s*(?:[+\-*/|]?=)(?!=))?/g)) add(m[2] ? `set .${m[1]}` : `.${m[1]}`, at);
        for (const m of l.matchAll(/([A-Za-z_][\w.]*(?:\(\))?)\s*(<=|>=|<|>)\s*([A-Za-z_][\w.]*(?:\(\))?)/g)) {
          if (/=>|->|<\//.test(l)) continue;
          let a = last(m[1]), b = last(m[3]), op = m[2];
          if (a === b || a.length < 3 || b.length < 3) continue;
          if (a > b) { [a, b] = [b, a]; op = OPS[op]; }
          fn.cmps.push({ key: `${a}\0${b}`, op, line: at, text: l.trim() });
        }
      });
      fns.push(fn);
    }
  }
  // Names this repo defines. A habit between a framework's own calls is the framework's, not a rule here.
  // A name defined in many places (filter, render) says too little about which one is meant.
  const defs = new Map(); for (const x of [...fns, ...classes]) defs.set(x.name, (defs.get(x.name) || 0) + 1);
  const ours = new Set([...defs].filter(([x, n]) => n <= 6 && !/^__/.test(x)).map(([x]) => x));
  const fields = new Set(classes.flatMap((c) => [...c.members.keys()]));
  const parents = new Set(classes.flatMap((c) => c.bases));
  const out = { code, fns, classes, linesOf, ours, fields, parents };
  Object.defineProperty(brain, '_habits', { value: out, enumerable: false });
  return out;
}

const at = (f) => `${f.file}:${f.line}`;
const label = (f) => (f.cls ? `${f.cls}.${f.name}` : f.name);
// How surprising k of n is when a habit held by seven in ten would be no news.
const z = (k, n) => (k / n - 0.7) / Math.sqrt(0.21 / n);

const bare = (k) => k.replace(/^@|\(\)$|^set \.|^\.|^\? /g, '');
function habitLeads({ fns, ours, fields }) {
  const known = (k) => (/^set \.|^\? |^\./.test(k) ? fields : ours).has(bare(k));
  const holders = new Map();
  fns.forEach((f, i) => { for (const k of f.does.keys()) (holders.get(k) || holders.set(k, []).get(k)).push(i); });
  const N = fns.length, out = [], cap = Math.max(12, Math.min(80, N / 40));
  const byName = new Map(); fns.forEach((f) => (byName.get(f.name) || byName.set(f.name, []).get(f.name)).push(f));
  // Done one call away counts as done: a helper it calls does it.
  const viaHelper = (f, b) => f.calls.some((c) => { const t = byName.get(c.name) || []; return t.length > 0 && t.length <= 6 && t.some((g) => g !== f && g.does.has(b)); });
  for (const [a, who] of holders) {
    const n = who.length;
    if (n < MIN || n > cap || !known(a)) continue;
    const cnt = new Map();
    for (const i of who) for (const b of fns[i].does.keys()) if (b !== a) cnt.set(b, (cnt.get(b) || 0) + 1);
    for (const [b, k] of cnt) {
      if (k === n || k / n < SHARE || n - k > 2 || b.startsWith('.') || !known(b)) continue;
      if (a.replace(/^set /, '') === b.replace(/^set /, '')) continue;
      const base = holders.get(b).length / N;
      if (base > Math.max(0.12, 24 / N)) continue; // everyone does B: not a habit of A
      const files = new Set(who.filter((i) => fns[i].does.has(b)).map((i) => fns[i].file));
      for (const i of who) {
        const f = fns[i];
        if (f.does.has(b) || viaHelper(f, b)) continue;
        const eg = who.filter((j) => fns[j].does.has(b)).map((j) => fns[j]);
        out.push({ kind: 'habit', f, line: f.does.get(a), score: (z(k, n) + Math.log10(1 / base) / 2) * (files.size > 1 ? 1.15 : 1), a, b, k, n, eg: eg.find((g) => g.file === f.file) || eg[0] });
      }
    }
  }
  return out.map((x) => ({ ...x, text: `${x.k} of ${x.n} places that ${say(x.a)} also ${say(x.b)} (${at(x.eg)} ${label(x.eg)}). ${label(x.f)} doesn't` }));
}
const say = (k) => (k.startsWith('? ') ? `test ${k.slice(2)}` : k.startsWith('@') ? `have ${k}` : k.startsWith('set .') ? `set ${k.slice(4)}` : k.endsWith('()') ? `call ${k}` : `use ${k}`);

function argumentLeads({ fns, ours }) {
  const by = new Map();
  for (const f of fns) for (const c of f.calls) {
    if (!(c.head ? ours.has(c.head) : ours.has(c.name)) && !ours.has(c.name)) continue;
    const k = `${c.head ? `${c.head}…` : ''}${c.name}`;
    (by.get(k) || by.set(k, []).get(k)).push({ f, c });
  }
  const out = [];
  for (const [k, sites] of by) {
    const known = sites.filter((s) => !s.c.kws.includes('**')); const n = known.length;
    if (n < MIN) continue;
    const cnt = new Map();
    for (const s of known) for (const w of new Set(s.c.kws.map((x) => x.split('__')[0]))) cnt.set(w, (cnt.get(w) || 0) + 1);
    for (const [w, m] of cnt) {
      if (m === n || m / n < SHARE || n - m > 3) continue;
      const eg = known.find((s) => s.c.kws.some((x) => x.split('__')[0] === w));
      for (const s of known.filter((x) => !x.c.kws.some((y) => y.split('__')[0] === w) && x.c.nargs === x.c.kws.length))
        out.push({ kind: 'argument', f: s.f, line: s.c.line, score: z(m, n) + 1.2, text: `${m} of ${n} calls of ${k}() pass ${w}= (${eg.f.file}:${eg.c.line}). This one doesn't` });
    }
  }
  return out;
}

const nameParts = (s) => s.replace(/([a-z\d])([A-Z])/g, '$1 $2').split(/[\s_]+/).map((x) => x.toLowerCase());
function memberLeads({ classes, parents }) {
  const kinds = new Map();
  for (const c of classes.filter((x) => !(parents.has(x.name) || /^_|Mixin$|^(Base|Abstract)/.test(x.name)))) {
    for (const b of c.bases) (kinds.get(b) || kinds.set(b, []).get(b)).push(c);
    const p = nameParts(c.name).pop(); if (p && p.length > 3) { const k = `*${p}`; (kinds.get(k) || kinds.set(k, []).get(k)).push(c); }
  }
  const byName = new Map(classes.map((c) => [c.name, c])), out = [];
  const inherits = (c, m, d = 0) => c.members.has(m) || (d < 5 && c.bases.some((b) => byName.has(b) && inherits(byName.get(b), m, d + 1)));
  // A class others build on is a frame for them, not one of them.
  const frame = (c) => parents.has(c.name) || /^_|Mixin$|^(Base|Abstract)/.test(c.name);
  classes = classes.filter((c) => !frame(c));
  for (const [k, cs] of kinds) {
    const n = cs.length; if (n < MIN) continue;
    const cnt = new Map();
    for (const c of cs) for (const m of c.members.keys()) cnt.set(m, (cnt.get(m) || 0) + 1);
    for (const [m, have] of cnt) {
      if (have === n || have / n < SHARE) continue;
      const eg = cs.find((c) => c.members.has(m));
      const miss = cs.filter((c) => !inherits(c, m)); if (miss.length > Math.max(2, n * 0.1)) continue;
      for (const c of miss) out.push({ kind: 'member', f: c, line: c.line, score: z(have, n) + (k.startsWith('*') ? -0.5 : 1.5), text: `${have} of ${n} ${k.startsWith('*') ? `classes named …${k.slice(1)}` : `classes built on ${k}`} set ${m} (${eg.file}:${eg.members.get(m).line}). ${c.name} doesn't` });
    }
  }
  // One file's classes give a member the same value, save one.
  const files = new Map(); for (const c of classes) (files.get(c.file) || files.set(c.file, []).get(c.file)).push(c);
  for (const cs of files.values()) {
    const vals = new Map();
    for (const c of cs) for (const [m, v] of c.members) if (v.value !== '()' && v.value.length < 60) { const e = vals.get(m) || vals.set(m, new Map()).get(m); (e.get(v.value) || e.set(v.value, []).get(v.value)).push({ c, line: v.line }); }
    for (const [m, e] of vals) {
      const n = [...e.values()].reduce((s, x) => s + x.length, 0); if (n < 5) continue;
      const top = [...e.entries()].sort((a, b) => b[1].length - a[1].length)[0];
      if (top[1].length / n < SHARE || top[1].length === n) continue;
      for (const [v, xs] of e) if (v !== top[0]) for (const x of xs) out.push({ kind: 'member', f: x.c, line: x.line, score: z(top[1].length, n) + 0.8, text: `${top[1].length} of ${n} classes here have ${m} = ${top[0]}. ${x.c.name} has ${v}` });
    }
  }
  return out;
}

function compareLeads({ fns }) {
  const by = new Map();
  for (const f of fns) for (const c of f.cmps) (by.get(c.key) || by.set(c.key, []).get(c.key)).push({ f, ...c });
  const out = [];
  for (const [, xs] of by) {
    const n = xs.length; if (n < 3) continue;
    const ops = new Map(); for (const x of xs) (ops.get(x.op) || ops.set(x.op, []).get(x.op)).push(x);
    // `a < b` and its negation `a >= b` draw the same line; `a <= b` and `a > b` the other.
    const side = (o) => (o === '<' || o === '>=' ? 0 : 1);
    const s = [[], []]; for (const x of xs) s[side(x.op)].push(x);
    const [maj, min] = s[0].length >= s[1].length ? s : [s[1], s[0]];
    if (!min.length || maj.length / n < 0.7 || min.length > 2) continue;
    for (const x of min) out.push({ kind: 'compare', f: x.f, line: x.line, score: 1.6 + maj.length / 6, text: `the boundary here (${x.text.slice(0, 70)}) differs from ${maj.length} of ${n} other places, such as ${maj[0].f.file}:${maj[0].line} (${maj[0].text.slice(0, 70)})` });
  }
  return out;
}

// How one stored thing is reached, side by side: every place that starts from the same named thing
// (Card.objects.…, db.Order.…) with the steps and keys it uses. A place that lacks a step or a key
// its peers have (a lock, an owner, a filter) is worth a look even when only a few peers exist,
// because the reader gets the peer's place with it.
function reachLeads({ fns, ours }) {
  const by = new Map(), out = [];
  for (const f of fns) {
    const lines = f.text.split('\n');
    for (const m of f.text.matchAll(/\b([A-Z][A-Za-z]*[a-z]\w*)((?:\s*\.\s*\w+)+)\s*(?=\()/g)) {
      if (!ours.has(m[1])) continue;
      // The whole chain: .objects.filter(a=1).select_for_update().get(pk=x)
      const steps = [], keys = new Set(); let i = m.index + m[1].length, open = false;
      for (let guard = 0; guard < 12; guard++) {
        const r = f.text.slice(i).match(/^\s*\.\s*(\w+)/); if (r) { steps.push(r[1]); i += r[0].length; continue; }
        const c = f.text.slice(i).match(/^\s*\(/); if (!c) break;
        let d = 0, j = i + c[0].length - 1, a = j + 1;
        for (; j < f.text.length && j < i + 1500; j++) {
          const ch = f.text[j]; if ('([{'.includes(ch)) d++; else if (')]}'.includes(ch)) d--;
          if ((ch === ',' && d === 1) || d === 0) { const t = f.text.slice(a, j).trim(), k = t.match(/^(\w+)\s*[=:](?![=:])/); if (k) keys.add(k[1].split('__')[0]); else if (t) open = true; a = j + 1; if (d === 0) break; }
        }
        i = j + 1;
      }
      const verb = steps.at(-1) === 'exists' || steps.at(-1) === 'count' ? steps.at(-2) : steps.at(-1);
      const e = by.get(m[1]) || by.set(m[1], []).get(m[1]);
      e.push({ f, line: lineAt(f.text, m.index, f.line), steps: new Set(steps), first: steps[0], verb, keys, open, text: (lines[lineAt(f.text, m.index, 0)] || '').trim() });
    }
  }
  const finds = /get|filter|find|where|select|first|exclude|query|fetch|lookup|one/i;
  for (const [name, xs] of by) {
    // A lock or scope step on the same lookup, in places that then change the thing as this one does.
    const changes = (f) => f.calls.some((c) => CHANGES.test(c.name));
    const looks = xs.filter((x) => [...x.steps].some((k) => finds.test(k)) && changes(x.f));
    const steps = new Map(); for (const x of looks) for (const k of x.steps) steps.set(k, (steps.get(k) || 0) + 1);
    for (const [k, n] of steps) {
      if (!/lock|for_update|scope|tenant|owner|visible|active|permitted|allowed/i.test(k) && n / looks.length < SHARE) continue;
      const without = looks.filter((x) => !x.steps.has(k) && ![...x.f.does.keys()].includes(`${k}()`)), eg = looks.find((x) => x.steps.has(k));
      if (n < 2 || !without.length || without.length > Math.max(3, n)) continue;
      for (const x of without) if (['get', 'filter', 'first'].includes(x.verb) || n / looks.length >= SHARE) out.push({ kind: 'reach', f: x.f, line: x.line, score: 1.5 + n / looks.length, text: `${n} of ${looks.length} places that look up ${name} and change something use .${k} (${eg.f.file}:${eg.line}). This one doesn't` });
    }
    // The same kind of lookup by key, elsewhere narrowed by one key more.
    const keyed = xs.filter((x) => x.keys.size && !x.open && finds.test(x.verb || ''));
    const sets = new Map(); for (const x of keyed) for (const k of x.keys) sets.set(k, (sets.get(k) || 0) + 1);
    for (const x of keyed) {
      const wider = keyed.filter((y) => y !== x && y.keys.size === x.keys.size + 1 && [...x.keys].every((k) => y.keys.has(k)));
      const same = keyed.filter((y) => y !== x && y.keys.size === x.keys.size && [...x.keys].every((k) => y.keys.has(k)));
      const extra = new Map(); for (const y of wider) for (const k of y.keys) if (!x.keys.has(k)) extra.set(k, (extra.get(k) || []).concat(y));
      for (const [k, ys] of extra) if (ys.length >= 2 && ys.length > same.length * 2) out.push({ kind: 'reach', f: x.f, line: x.line, score: 2 + ys.length / 10, text: `${ys.length} other lookups of ${name} by ${[...x.keys].join(', ')} also pass ${k} (${ys[0].f.file}:${ys[0].line}). This one doesn't` });
    }
    // Two doors to the same thing (all rows, or only the live ones), and this place takes the rare one.
    const doors = new Map(); for (const x of xs) if (x.steps.size > 1) (doors.get(x.first) || doors.set(x.first, []).get(x.first)).push(x);
    if (doors.size >= 2) {
      const [top, ...rest] = [...doors].sort((a, b) => b[1].length - a[1].length);
      for (const [d, ys] of rest) for (const y of ys) {
        const near = top[1].find((x) => x.f.file === y.f.file) || top[1][0];
        if (ys.length <= 2 && top[1].length >= 5 * ys.length) out.push({ kind: 'reach', f: y.f, line: y.line, score: 1.4, text: `${name} is reached through .${d} here and through .${top[0]} in ${top[1].length} other places (${near.f.file}:${near.line})` });
      }
    }
  }
  return out;
}

// Groups of named constants (`state in (DONE, SENT)`): one written twice in a group, or one that
// other groups of the same names include and this one leaves out.
function groupLeads({ fns }) {
  const gs = [], out = [];
  for (const f of fns) for (const m of f.text.matchAll(/[([{]\s*((?:[\w.]*\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\s*,\s*)+(?:[\w.]*\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)?)\s*,?\s*[)\]}]/g)) {
    const xs = m[1].split(',').map((x) => x.trim().split('.').pop()).filter(Boolean);
    if (xs.length < 2) continue;
    const g = { f, line: lineAt(f.text, m.index, f.line), xs, set: new Set(xs) }; gs.push(g);
    if (g.set.size < xs.length) { const d = xs.find((x, i) => xs.indexOf(x) !== i); out.push({ kind: 'group', f, line: g.line, score: 4, text: `${d} is listed twice in (${xs.join(', ')}): was another value meant` }); }
  }
  for (const g of gs) {
    const wider = gs.filter((o) => o !== g && o.set.size === g.set.size + 1 && [...g.set].every((x) => o.set.has(x))), same = gs.filter((o) => o !== g && o.set.size === g.set.size && [...g.set].every((x) => o.set.has(x)));
    const by = new Map(); for (const o of wider) { const k = [...o.set].find((x) => !g.set.has(x)); by.set(k, (by.get(k) || []).concat(o)); }
    for (const [k, os] of by) if (os.length > same.length) out.push({ kind: 'group', f: g.f, line: g.line, score: 1.8 + os.length / 5, text: `(${[...g.set].join(', ')}) leaves out ${k}, which ${os.length === 1 ? 'the same group has' : `${os.length} groups like it have`} at ${os[0].f.file}:${os[0].line}` });
  }
  return out;
}

const shingles = (f) => { const t = f.text.replace(/\s+/g, ' ').match(/[A-Za-z_]\w*|[^\s\w]/g) || [], s = new Set(); for (let i = 0; i + 3 < t.length; i++) s.add(t.slice(i, i + 4).join(' ')); return s; };
export function twinsOf(h, only = null) {
  const big = h.fns.filter((f) => f.end - f.line >= 5);
  for (const f of big) f.sh ||= shingles(f);
  const post = new Map(); big.forEach((f, i) => { for (const s of f.sh) (post.get(s) || post.set(s, []).get(s)).push(i); });
  const out = [];
  big.forEach((f, i) => {
    if (only && !only(f)) return;
    const hit = new Map();
    for (const s of f.sh) { const p = post.get(s); if (p.length <= 25) for (const j of p) if (j !== i) hit.set(j, (hit.get(j) || 0) + 1); }
    const best = [...hit.entries()].map(([j, c]) => ({ g: big[j], s: c / (f.sh.size + big[j].sh.size - c) })).filter((x) => x.s >= 0.5 && !(x.g.file === f.file && x.g.line >= f.line && x.g.end <= f.end) && !(x.g.file === f.file && f.line >= x.g.line && f.end <= x.g.end)).sort((a, b) => b.s - a.s).slice(0, 3);
    if (best.length) out.push({ f, twins: best });
  });
  return out;
}
const CONDITION = /^\s*(?:el)?(?:if|elsif|unless|assert|raise|throw|return)\b|\bfilter\(|\bexclude\(|\bselect_for_update\b|\block\b/;
function twinLeads(h, only) {
  const norm = (l) => l.trim().replace(/\s+/g, ' '), out = [];
  for (const { f, twins } of twinsOf(h, only)) for (const { g, s } of twins.slice(0, 2)) {
    const mine = new Set(f.text.split('\n').map(norm)), lines = h.linesOf.get(g.file);
    const extra = g.text.split('\n').map((l, i) => ({ l: norm(l), line: g.line + i })).slice(1).filter((x) => x.l && CONDITION.test(x.l) && !mine.has(x.l));
    if (!extra.length || extra.length > 3) continue;
    const x = extra[0];
    out.push({ kind: 'twin', f, line: f.line, score: 1.2 + 2 * s - 0.3 * extra.length, text: `its near-copy ${label(g)} (${g.file}:${x.line}) has "${(lines[x.line - 1] || '').trim().slice(0, 90)}". ${label(f)} doesn't` });
  }
  return out;
}

// Every lead, best first, one per place and reason.
export function pathLeads(brain, { only = null } = {}) {
  const h = readHabits(brain);
  h.leads ||= [...habitLeads(h), ...argumentLeads(h), ...memberLeads(h), ...compareLeads(h), ...reachLeads(h), ...groupLeads(h), ...twinLeads(h)].sort((a, b) => b.score - a.score);
  const seen = new Map(), out = [], ok = readAnswers(brain);
  for (const x of h.leads) {
    if (only && !only(x) || ok[answerKey(x)] === bodyHash(x)) continue;
    const k = `${x.f.file}:${x.f.line}:${x.kind}`, n = seen.get(k) || 0;
    if (n >= (x.kind === 'argument' ? 2 : 1)) continue;
    seen.set(k, n + 1); out.push(x);
  }
  return out;
}

// Sideways links live in the code, not in a file someone keeps up: they are worked out again when it
// changes. What the brain keeps is what the code can't say: that somebody checked a question and why
// the difference is right. The answer holds until the function it is about changes.
const answersFile = (brain) => path.join(brain.dir, 'answers.json');
const readAll = (brain) => { try { return JSON.parse(fs.readFileSync(answersFile(brain), 'utf8')); } catch { return {}; } };
const readAnswers = (brain) => (brain._answers ||= Object.fromEntries(Object.entries(readAll(brain)).map(([k, v]) => [k, v.hash])));
const answerKey = (x) => `${x.f.file}#${label(x.f)} ${x.kind}`;
const bodyHash = (x) => hash(x.f.text || [...(x.f.members || [])].map(([k, v]) => `${k}=${v.value}`).join('\n'));
export function answer(brain, where, why) {
  const [, file, line] = where.match(/^(.+):(\d+)$/) || [];
  const xs = file ? pathLeads(brain, { only: (x) => x.f.file === file && x.f.line <= +line && (x.f.end || x.line) >= +line }) : [];
  if (!xs.length) return `No open question at ${where}.`;
  const all = readAll(brain); for (const x of xs) all[answerKey(x)] = { hash: bodyHash(x), why, at: new Date().toISOString().slice(0, 10) };
  fs.writeFileSync(answersFile(brain), `${JSON.stringify(Object.fromEntries(Object.entries(all).sort(([a], [b]) => (a < b ? -1 : 1))), null, 1)}\n`);
  return `Noted for ${xs.length} question(s) at ${where}. They return if ${label(xs[0].f)} changes.`;
}

// For a folder: the strongest of each kind in turn, so one kind can't crowd out the rest.
export function mixed(leads) {
  const by = new Map(); for (const x of leads) (by.get(x.kind) || by.set(x.kind, []).get(x.kind)).push(x);
  const out = []; for (let i = 0; out.length < leads.length; i++) for (const xs of by.values()) if (xs[i]) out.push(xs[i]);
  return out;
}
export const leadLine = (x) => `${x.f.file}:${x.line} [${x.kind}] ${x.text}.`;

// The facts an audit compares, one short line per function that reads or changes stored things, so an
// agent sees a folder's guards, scopes and changes side by side before it opens a file:
//   line name | rules it declares | what it looks things up by | conditions it tests | what it changes
const CHANGES = /^(save|delete|create|update|bulk_create|bulk_update|get_or_create|update_or_create|insert\w*|upsert|remove|destroy|commit|execute\w*|send\w*|write\w*|put|post|patch)$/;
const plain = (v) => /^(['"][^'"]{1,60}['"]|True|False|None|null|true|false|[A-Z]\w{2,40}|[\d.]+|[([][^()[\]]{1,70}[)\]])$/.test(v);
export function factMap(brain, dir = '', { limit = 120 } = {}) {
  const h = readHabits(brain), rows = [], byName = new Map(h.classes.map((c) => [`${c.file}\0${c.name}`, c]));
  const declared = new Map(); for (const c of h.classes) for (const [m, v] of c.members) if (plain(v.value)) declared.set(m, (declared.get(m) || 0) + 1);
  // Members worth a column: short values that many classes declare with few different values (a
  // permission, a flag), not names, labels or templates, which differ in every class.
  const values = new Map(); for (const c of h.classes) for (const [m, v] of c.members) if (plain(v.value)) (values.get(m) || values.set(m, new Set()).get(m)).add(v.value);
  const column = (m) => declared.get(m) >= 5 && values.get(m).size <= declared.get(m) * 0.45;
  for (const f of h.fns) {
    if (!f.file.startsWith(dir)) continue;
    const c = byName.get(`${f.file}\0${f.cls}`);
    const looks = [...new Set(f.calls.filter((x) => (x.head || /\.objects\b|\.\w+s$/.test(x.recv)) && x.kws.length && /filter|get|exclude|find|where|select/i.test(x.name)).map((x) => `${x.head || last(x.recv)}(${[...new Set(x.kws)].slice(0, 5).join(',')})`))];
    const does = [...new Set([...f.calls.filter((x) => CHANGES.test(x.name)).map((x) => `${last(x.recv) ? `${last(x.recv)}.` : ''}${x.name}`), ...[...f.does.keys()].filter((k) => k.startsWith('set .')).map((k) => `${k.slice(5)}=`)])];
    if (!does.some((d) => !d.endsWith('=')) && !looks.length) continue;
    const rules = [...(c ? [...c.members].filter(([m, v]) => plain(v.value) && column(m)).map(([m, v]) => `${m}=${v.value}`) : []), ...[...f.does.keys()].filter((k) => k[0] === '@')];
    const tests = [...new Set([...f.text.matchAll(/^\s*(?:\}?\s*el)?(?:if|elsif|unless|assert)\b\s*(.*)$/gm)].flatMap((m) => [...m[1].matchAll(/([A-Za-z_]\w*)\s*(?=\(|\s|:|$|\)|<|>|=|!)/g)].map((x) => x[1])).filter((x) => x.length > 3 && !WORDS.has(x) && !/^(self|this|None|True|False|request|kwargs)$/.test(x)))];
    rows.push({ f, n: does.length, text: `${f.line} ${label(f)} | ${rules.slice(0, 5).join(' ') || '-'} | ${looks.slice(0, 4).join(' ') || '-'} | ${tests.slice(0, 7).join(',') || '-'} | ${does.slice(0, 6).join(' ') || '-'}` });
  }
  const shown = rows.length > limit ? new Set([...rows].sort((a, b) => b.n - a.n).slice(0, limit)) : new Set(rows);
  const out = [`${shown.size} of ${rows.length} functions here that look up or change stored things. line name | declared rules | looked up by | conditions tested | changes`];
  let file = ''; for (const r of rows) if (shown.has(r)) { if (r.f.file !== file) { file = r.f.file; out.push(file); } out.push(`  ${r.text.slice(0, 260)}`); }
  if (rows.length > limit) out.push(`${rows.length - limit} with fewer changes left out: name a smaller folder or a file, or --limit.`);
  return out.join('\n');
}

// The life of a named thing: where it is defined and each step's places. Kept for --full.
const STEPS = [['removes', /\bdelete\b|\bremove\b|\bdrop\b|\bdestroy\b|DELETE FROM/i], ['creates', /\bcreate\b|\binsert\b|\bbulk_create\b|\bget_or_create\b|\bnew\s|INSERT INTO/i], ['checks', /^\s*(?:el)?(?:if|assert|unless|while|raise|throw)\b|valid|clean|check|allow|permission/i], ['computes from', /[^=!<>]=[^=].*[-+*/]|\bsum\b|\bmax\b|\bmin\b|\bround\b|Sum\(|\+=|-=/]];
export function lifeOf(brain, name) {
  const h = readHabits(brain), id = name.split(/[.#]/).pop(), re = new RegExp(`(^|[^\\w$])${id.replace(/\$/g, '\\$')}($|[^\\w$])`);
  const steps = { creates: [], 'sets': [], checks: [], 'computes from': [], removes: [], reads: [] };
  for (const [file, lines] of h.linesOf) lines.forEach((l, i) => {
    if (!re.test(l) || lines.prose.has(i + 1) || /^\s*(#|\/\/|\*|import|from)\b/.test(l)) return;
    if (new RegExp(`\\b(def|class|function|func|fun|interface|type)\\s+${id}\\b`).test(l)) return;
    const step = new RegExp(`\\b${id}\\s*(?:=(?!=)|\\+=|-=)`).test(l) ? 'sets' : new RegExp(`(^|[^\\w.])${id}\\(`).test(l) && /^[A-Z]/.test(id) ? 'creates' : (STEPS.find(([, r]) => r.test(l)) || ['reads'])[0];
    steps[step].push(`${file}:${i + 1}`);
  });
  return steps;
}

// A lookup: where it lives, and what else goes by that name or looks like it. Two lines.
export function lookup(brain, q, { full = false } = {}) {
  const h = readHabits(brain), [cls, id] = /[.#]/.test(q) ? [q.split(/[.#]/).slice(-2)[0], q.split(/[.#]/).pop()] : ['', q];
  let defs = symbolsNamed(h.code, id).filter((s) => !TESTY(s.file) && !SKIP.test(s.file));
  const own = (s) => h.fns.find((f) => f.file === s.file && f.line === s.line);
  if (cls) defs = defs.filter((s) => own(s)?.cls === cls);
  const out = [];
  if (!defs.length) out.push(`${q}: not a definition; used as below.`);
  else if (defs.length === 1) out.push(`${q}: ${defs[0].file}:${defs[0].line}.`);
  else out.push(`${q} is ${defs.length} different things: ${defs.slice(0, 5).map((s) => `${s.file}:${s.line}${own(s)?.cls ? ` (${own(s).cls})` : ''}`).join(', ')}${defs.length > 5 ? `, and ${defs.length - 5} more` : ''}. Check which one your feature uses.`);
  if (defs.length === 1) { const t = twinsOf(h, (f) => f.file === defs[0].file && f.line === defs[0].line)[0]; if (t) out.push(`Its lookalike: ${label(t.twins[0].g)} at ${at(t.twins[0].g)} (${Math.round(t.twins[0].s * 100)}% the same).`); }
  if (full || !defs.length) { const life = lifeOf(brain, q); for (const [k, v] of Object.entries(life)) out.push(`  ${k}: ${v.length ? `${v.slice(0, 6).join(', ')}${v.length > 6 ? ` and ${v.length - 6} more` : ''}` : 'nothing found'}`); }
  return out.join('\n');
}

// What the working change touches: leads inside changed functions, then leads whose peers changed.
export function changeLeads(brain, { base = 'HEAD' } = {}) {
  const diff = brain.git(['diff', '-U0', base]) || '', spans = new Map(); let file = null;
  for (const l of diff.split('\n')) { const m = l.match(/^\+\+\+ b\/(.*)/); if (m) { file = m[1]; continue; } const k = l.match(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/); if (k && file) (spans.get(file) || spans.set(file, []).get(file)).push([+k[1], +k[1] + Math.max(1, +(k[2] ?? 1)) - 1]); }
  return pathLeads(brain, { only: (x) => (spans.get(x.f.file) || []).some(([a, b]) => a <= (x.f.end || x.line) && b >= x.f.line) });
}
