// Rules held by neurons, checked one by one against all the code they are about. Reading code page
// by page finds what looks wrong by itself; a broken business rule looks fine until someone who
// knows the rule sees every place it applies to. So this goes the other way: a rule fires, and the
// places it touches (its anchors, and any function using the names it mentions) come up with it.
// A rule counts as checked only when the reader gives a verdict, and only until that code changes.
import fs from 'node:fs';
import path from 'node:path';
import { parts, render } from './sweep.mjs';
import { parseFact } from './ask.mjs';
import { hash, isLive } from './store.mjs';
import { UserError } from './store.mjs';

const PAGE = 28_000, PER_RULE = 7_000, COMMON = 14; // a name used in more functions than this points nowhere
const file = (brain) => path.join(brain.dir, 'rules.json');
const readVerdicts = (brain) => { try { return JSON.parse(fs.readFileSync(file(brain), 'utf8')); } catch { return {}; } };
const save = (brain, v) => fs.writeFileSync(file(brain), `${JSON.stringify(Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))), null, 1)}\n`);

// Is this the function an anchor means? `Type.method` also finds methods written outside their type
// (Go, Rust, Kotlin...), whose own line names the type.
function names(p, tail) {
  if (p.name === tail) return true;
  const last = p.name.split('.').pop(), [method, ...owner] = tail.split('.').reverse();
  if (!owner.length) return last === tail;
  return p.name === method && new RegExp(`\\b${owner[0].replace(/\$/g, '\\$')}\\b`).test(p.rows[0]?.[2] || '');
}

export function placedRules(brain) {
  const all = parts(brain).filter((p) => !p.head), text = all.map((p) => p.rows.map((r) => r[2]).join('\n')), byWord = new Map();
  text.forEach((t, i) => { for (const w of new Set(t.match(/[A-Za-z_$][\w$]*/g) || [])) (byWord.get(w) || byWord.set(w, []).get(w)).push(i); });
  const out = [];
  for (const n of brain.loadNodes().values()) {
    if (!isLive(n)) continue;
    for (const raw of n.facts || []) {
      const f = parseFact(raw), at = new Map();
      for (const a of f.anchors) {
        const [head, tail] = a.name.includes('/') ? a.name.split(':') : [null, a.name], hit = [];
        all.forEach((p, i) => { if ((!head || p.file === head || p.file.endsWith(`/${head}`)) && (!tail || names(p, tail))) hit.push(i); });
        if (tail && hit.length > COMMON) continue; // a name many functions share says nothing
        for (const i of hit.slice(0, COMMON)) at.set(i, 3);
      }
      for (const [, w] of f.text.matchAll(/`([^`]+)`/g)) for (const id of w.match(/[A-Za-z_$][\w$]*/g) || []) { const xs = byWord.get(id) || []; if (xs.length <= COMMON) for (const i of xs) at.set(i, (at.get(i) || 0) + 1); }
      if (!at.size) { out.push({ node: n.id, text: f.text, key: hash(f.text), ps: [], state: '' }); continue; }
      const ps = [...at].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([i]) => all[i]);
      out.push({ node: n.id, text: f.text.replace(/@/g, ''), key: hash(f.text), ps, strong: Math.max(1, [...at.values()].filter((x) => x >= 3).length), state: hash(ps.map((p) => `${p.key}:${p.hash}`).sort().join('\n')) });
    }
  }
  return out;
}

// What a function says it is for, in its own words: the first sentences of its docstring, or the
// comment right above it. A promise to hold the code against, so it is shown with the code.
function intent(brain, p, cache) {
  let ls = cache.get(p.file); if (!ls) { try { ls = fs.readFileSync(path.join(brain.root, p.file), 'utf8').split('\n'); } catch { ls = []; } cache.set(p.file, ls); }
  let t = '';
  if (/\.py$/.test(p.file)) {
    let i = p.line - 1; while (i < p.end && !/:\s*(#.*)?$/.test(ls[i] || '')) i++;
    const q = (ls[i + 1] || '').match(/^\s*[rRuU]?("""|''')/);
    if (q) { let j = i + 1, x = ls[j].slice(q[0].length); while (!x.includes(q[1]) && j < p.end && x.length < 500) x += ` ${(ls[++j] || '').trim()}`; t = x.split(q[1])[0]; }
  }
  if (!t) { let i = p.line - 2; const c = []; while (i >= 0 && /^\s*(?:\/\/|#(?!\[)|\*|\/\*|--)/.test(ls[i])) c.unshift(ls[i--].replace(/^\s*(?:\/\/+|#+|\*+\/?|\/\*+|--+)\s?/, '')); t = c.filter((x) => !/^@|^(?:go:|nolint|swagger|eslint)/.test(x)).join(' '); }
  t = t.replace(/\s+/g, ' ').trim(); return t.length > 260 ? `${t.slice(0, 260)}…` : t;
}
const show = (brain, p, cache) => { const t = intent(brain, p, cache), [a, ...b] = render(p).split('\n'); return [a, ...(t ? [`  "" ${t}`] : []), ...b].join('\n'); };

// Functions with something to get wrong that no rule is about: what checking the rules can't catch.
// In file order, neighbours together. In training most bugs the rules missed sat here.
export function gaps(brain, { page = 1, chars = PAGE } = {}) {
  const have = new Set(placedRules(brain).flatMap((r) => r.ps.map((p) => p.key))), cache = new Map();
  const all = parts(brain).filter((p) => !p.head), open = all.filter((p) => !have.has(p.key) && (p.w >= 4 || p.w >= 1 && p.rows.length >= 4)), pages = [[]]; let z = 0;
  for (const p of open) { const t = `== ${p.file}\n${show(brain, p, cache)}`; if (z + t.length > chars && z) { pages.push([]); z = 0; } pages.at(-1).push(t); z += t.length; }
  const count = `${open.length} of ${all.length} functions have something to get wrong and no rule`;
  return page > pages.length ? `No more pages: ${count}.` : `${pages[page - 1].join('\n')}\n-- page ${page} of ${pages.length}. ${count}. Next: rules --gaps ${page + 1}`;
}

// The rules about some files, without the code: where each one applies, in file order. For an agent
// that reads those files anyway, this costs a line per rule instead of the code all over again.
export function rulesFor(brain, where, { page = 1, chars = PAGE } = {}) {
  const inside = (f) => where.some((w) => f === w || f.startsWith(`${w.replace(/\/$/, '')}/`)), by = new Map();
  for (const r of placedRules(brain)) {
    const own = r.ps.slice(0, r.strong), here = own.find((p) => inside(p.file)); if (!here) continue; // named by it, not merely sharing a word
    const also = own.filter((p) => p !== here).slice(0, 5).map((p) => `${p.file === here.file ? '' : p.file}:${p.line} ${p.name}`);
    (by.get(here.file) || by.set(here.file, []).get(here.file)).push([here.line, `${here.line} ${here.name}: ${r.text}${also.length ? `  [also ${also.join(', ')}]` : ''}`]);
  }
  const pages = [[]]; let z = 0, n = 0;
  for (const [f, xs] of [...by].sort(([a], [b]) => (a < b ? -1 : 1))) {
    let head = `== ${f}`;
    for (const [, t] of xs.sort((a, b) => a[0] - b[0])) {
      if (z + t.length + f.length > chars && z) { pages.push([]); z = 0; head = `== ${f}`; }
      if (head) { pages.at(-1).push(head); z += head.length + 1; head = ''; }
      pages.at(-1).push(t); z += t.length + 1; n++;
    }
  }
  if (!n) return 'No rule is about this code.';
  return page > pages.length ? `No more pages: ${n} rules.` : `${pages[page - 1].join('\n')}\n-- page ${page} of ${pages.length}, ${n} rules. Hold each against the code as you read it.`;
}

// Every live rule by its title, for the agent to choose from. Matching the words of a request finds
// a rule only when both use the same ones; a rule often binds for a reason the request never says
// (swapping a panel sets a serial number). On 1,000 rules the word match showed 26 of the 46 needed,
// agents choosing from the titles 44 to 45. The handle is the start of the id when that is a number
// of its own, else the id without its kind.
const liveRules = (brain) => [...brain.loadNodes().values()].filter((n) => n.kind === 'concept' && isLive(n)).sort((a, b) => (a.id < b.id ? -1 : 1));
function handles(brain) {
  const tail = (id) => id.replace(/^[^.]*\./, ''), all = liveRules(brain), count = new Map();
  for (const n of all) { const h = tail(n.id).split('-')[0]; count.set(h, (count.get(h) || 0) + 1); }
  return new Map(all.map((n) => { const t = tail(n.id), h = t.split('-')[0]; return [/\d/.test(h) && count.get(h) === 1 ? h : t, n]; }));
}
const plain = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const titleLine = ([h, n]) => (!n.title || plain(n.title) === plain(h) ? h : `${h} ${n.title}`);

export function ruleTitles(brain, { page = 1, chars = PAGE } = {}) {
  const pages = [[]]; let z = 0;
  const lines = [...handles(brain)].map(titleLine);
  for (const t of lines) { if (z + t.length > chars && z) { pages.push([]); z = 0; } pages.at(-1).push(t); z += t.length + 1; }
  if (!lines.length) return 'No rules yet.';
  if (page > pages.length) return `No more pages: ${lines.length} rules.`;
  return `${pages[page - 1].join('\n')}\n-- page ${page} of ${pages.length}, ${lines.length} rules.${page < pages.length ? ` Next: rules --titles --page ${page + 1}` : ''} Choose by meaning, not by shared words: what will the change create, store, look up, count, send or show, and who may do it? Then read all you chose in one call: read <name> <name> ...`;
}

// Several notes in one call, each as short as it can be. Names from `rules --titles` work as ids.
export function readMany(brain, ids) {
  const by = handles(brain), st = brain.loadState(), out = [];
  for (const id of new Set(ids)) {
    const n = brain.get(id) || by.get(id);
    if (!n) { out.push(`- ${id}: no such note`); continue; }
    out.push(`- ${n.id}${n.kind === 'concept' ? '' : ` (${n.kind})`}: ${n.on_fire || n.summary || n.title}`);
    (st.shown ||= {})[n.id] = Date.now();
    st.nodes[n.id] = { ...(st.nodes[n.id] || { charge: 0 }), injected: st.turn, peak: 1 };
  }
  if (ids.length && out.every((l) => l.endsWith(': no such note'))) brain.require(ids[0]);
  brain.saveState(st);
  return out.join('\n');
}

// For the first change request of a session: that there are more rules than the notes can show.
export function titlesPointer(brain, cli) {
  const n = liveRules(brain).length;
  if (n <= (brain.schema.ignition?.rule_titles_over ?? 40)) return '';
  return `[brain] The team has ${n} rules. Notes are picked by matching words, so they miss rules that bind for a reason the request doesn't name. Before you write code, run \`${cli} rules --titles\` once, choose the ones that may bind any step of this job, and read them in one call: \`${cli} read <name> <name> ...\`.`;
}

const nums = (s) => String(s).split(',').flatMap((x) => { const [a, b] = x.split('-').map(Number); return b ? Array.from({ length: b - a + 1 }, (_, i) => a + i) : [a]; }).filter((n) => n > 0);

export function rules(brain, { kept, broken, chars = PAGE, status = false } = {}) {
  const all = placedRules(brain), v = readVerdicts(brain), last = v.page || [];
  if (kept || broken) {
    if (!last.length) throw new UserError('No page of rules is waiting for a verdict. Run `rules` first.');
    const today = new Date().toISOString().slice(0, 10), of = new Map(all.map((r) => [r.key, r]));
    for (const [list, word] of [[kept, 'kept'], [broken, 'broken']]) for (const n of list ? nums(list) : []) {
      const r = of.get(last[n - 1]); if (!r) continue;
      const x = v[r.key] || {}; v[r.key] = { ...x, state: r.state, verdict: word, at: today, found: (x.found || 0) + (word === 'broken' ? 1 : 0), clean: (x.clean || 0) + (word === 'kept' ? 1 : 0) };
    }
  }
  const placed = all.filter((r) => r.ps.length), open = placed.filter((r) => v[r.key]?.state !== r.state);
  // Rules that caught something before come first; those that never did, over and over, come last.
  const worth = (r) => { const x = v[r.key] || {}; return (1 + (x.found || 0)) / (2 + (x.found || 0) + (x.clean || 0)); };
  open.sort((a, b) => worth(b) - worth(a));
  const count = `${placed.length - open.length} of ${placed.length} rules checked against the code as it is${all.length > placed.length ? `; ${all.length - placed.length} name no code found here` : ''}`;
  if (status) return count;
  const out = [], page = [], above = new Set(), cache = new Map(); let used = 400;
  for (const r of open) {
    const lines = [`# ${page.length + 1}. ${r.text}`]; let z = lines[0].length, more = 0; const add = [];
    for (const p of r.ps) {
      if (above.has(p.key)) { lines.push(`(above) ${p.file} ${p.name}`); z += 60; continue; }
      const t = `== ${p.file}\n${show(brain, p, cache)}`;
      if (z + t.length > PER_RULE && z > 400) { lines.push(`(see) ${p.file}:${p.line} ${p.name}`); z += 60; more++; continue; }
      lines.push(t); z += t.length; add.push(p.key);
    }
    if (used + z > chars && page.length) break;
    out.push(lines.join('\n')); page.push(r.key); used += z; add.forEach((k) => above.add(k));
  }
  v.page = page; save(brain, v);
  if (!page.length) return `All rules are checked: ${count}.`;
  return `${out.join('\n\n')}\n\n-- For each rule: does every place above keep it, on every path? Then: rules --kept 1,3-5 --broken 2   records the verdicts and prints the next page. ${count}.`;
}
