// A change too big for one reader: a release, a long branch, many merges at once. A reviewer given
// all of it reads the parts that look important and never opens the rest, and what breaks is often
// in code the change does not touch. So the diff is cut into its hunks, layout-only ones are left
// out, each hunk comes with the unchanged code that relies on what it changed, and neighbours are
// handed out in even parts, one per agent. What was shown is kept on disk, so what nobody has read
// yet can be named.
import fs from 'node:fs';
import path from 'node:path';
import { UserError } from './store.mjs';
import { loadCodeIndex, allSymbols, indexDir, CODE_EXT } from './codeindex.mjs';
import { resolveBase, TESTY } from './review.mjs';

const PAGE = 28_000; // characters: just under what agents' shells show of one command
const PART = 130_000; // characters one agent reads closely, with room left to open what it points at
const USES = 5, GONE = 5; // lines shown per name, and names per hunk
const COMMON = 25; // a word on more lines than this points nowhere
const NOT_REVIEWED = /^brain\/|(^|\/)(node_modules|vendor|dist)\/|\.(lock|min\.\w+|map|svg|png|po|pot|mo|snap)$|(^|\/)[\w.-]*lock\.(json|ya?ml)$/i;
const PROSE = /\.(md|rst|txt)$|(^|\/)(NEWS|CHANGES|CHANGELOG)$/;
const IMPORT = /^\s*(?:import\b(?!\()|from\s+[\w.]+\s+import\b|use\s+[\w:\\{]+|using\s+[\w.]+;|#include|package\s)/;
const WORD = /[A-Za-z_$][\w$]*/g;

// Text without what a formatter or a typing pass changes, to tell those from a change of behaviour.
const bare = (ls) => ls.filter((l) => !/^\s*(?:#(?!!)|\/\/|\*)/.test(l)).join(' ')
  .replace(/\bdef\s+(\w+)\s*\((.*?)\)\s*(?:->[^:]+)?:/g, (_, n, a) => `def ${n}(${a.replace(/(\w+)\s*:\s*(?:[^,=[]|\[[^\]]*\])+/g, '$1')}):`)
  .replace(/["'`]/g, '"').replace(/\s+/g, '').replace(/,(?=[)\]}])/g, '');

// In a page template only the logic and the hooks other code holds on to can break something; the
// rest is how it looks.
const MARKUP = /\.(html?|tmpl|jinja2?|j2|vue|erb|hbs|twig)$/i;
const logic = (ls) => (ls.join(' ').match(/\{%.*?%\}|\{\{.*?\}\}|<%.*?%>|\b(?:name|href|action|src|method|value|for|enctype|[@:]?on\w+|v-[\w-]+|data-[\w-]+)\s*=\s*(?:"[^"]*"|'[^']*')/g) || []).join(' ').replace(/["'\s]+/g, ' ');

// All hunks by file, read in one go: asking git once per file takes a minute on a large release.
export function readHunks(brain, sha) {
  const by = new Map(), diff = brain.git(['-c', 'core.quotepath=off', 'diff', '-U3', '-w', '--ignore-blank-lines', '-M', '--src-prefix=a/', '--dst-prefix=b/', sha]) || '';
  let h = null, a = 0, b = 0, was = '', file = null;
  for (const l of diff.split('\n')) {
    if (l.startsWith('diff --git ')) { h = null; file = null; was = ''; continue; }
    const m = l.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (!h && !m) { const q = l.match(/^(---|\+\+\+) (?:[ab]\/)?(.*?)\t?$/); if (q?.[1] === '---') was = q[2]; else if (q) { file = q[2] === '/dev/null' ? was : q[2]; by.set(file, []); } continue; }
    if (m) { a = Number(m[1]); b = Number(m[2]); by.get(file)?.push(h = { file, line: b, rows: [], gone: [], add: [], at: new Set() }); continue; }
    if (/^\\/.test(l)) continue;
    const c = l[0] || ' ', t = l.slice(1);
    if (c === '-') { h.gone.push(t); h.at.add(b); h.rows.push(`      - ${t}`); a++; }
    else if (c === '+') { h.add.push(t); h.at.add(b); h.rows.push(`${String(b).padStart(5)} + ${t}`); b++; }
    else { h.rows.push(`${String(b).padStart(5)}   ${t}`); a++; b++; }
  }
  return by;
}

// Every word of the code as it is now, with the lines it stands on (strings too: a key or a column
// named in one place and read in another is a dependency no call shows).
function wordLines(code, root) {
  const by = new Map(), text = new Map();
  for (const file of Object.keys(code.files)) {
    if (TESTY(file) || NOT_REVIEWED.test(file)) continue;
    let ls; try { ls = fs.readFileSync(path.join(root, file), 'utf8').split('\n'); } catch { continue; }
    text.set(file, ls);
    ls.forEach((l, i) => { if (l.length < 1000 && !IMPORT.test(l) && !/^\s*(?:#|\/\/|\*)/.test(l)) for (const w of new Set(l.match(WORD) || [])) if (w.length > 3) (by.get(w) || by.set(w, []).get(w)).push([file, i + 1]); });
  }
  return { by, text };
}

export function releaseUnits(brain, base) {
  const b = resolveBase(brain, base), code = loadCodeIndex(brain), units = [], skipped = { layout: 0, files: [] };
  const files = (brain.git(['diff', '--name-status', '-M', b.sha]) || '').split('\n').filter(Boolean).map((l) => { const [s, o, n] = l.split('\t'); return { file: n || o, old: s[0] === 'A' ? null : o }; });
  const { by, text } = wordLines(code, brain.root), syms = new Map();
  for (const s of allSymbols(code)) if (s.kind !== 'file') (syms.get(s.file) || syms.set(s.file, []).get(s.file)).push(s);
  const defs = new Map(); for (const xs of syms.values()) for (const s of xs) if (!TESTY(s.file)) (defs.get(s.name) || defs.set(s.name, []).get(s.name)).push(s);
  const all = [], hunks = readHunks(brain, b.sha);
  // A name the release takes away in one place and defines in another was moved, not invented.
  const DEF = /^\s*(?:export\s+)?(?:async\s+)?(?:def|class|func|function|fn)\s+(\w+)/, wasThere = new Set([...hunks.values()].flat().flatMap((h) => h.gone.map((l) => l.match(DEF)?.[1]).filter(Boolean)));
  const said = new Set(); // one listing per name and file: the next hunk of that file has it above
  for (const x of files) {
    if (TESTY(x.file) || NOT_REVIEWED.test(x.file)) continue;
    if (PROSE.test(x.file)) { skipped.files.push(x.file); continue; }
    for (const h of hunks.get(x.file) || []) {
      all.push(h);
      const real = (ls) => ls.filter((l) => l.trim() && !IMPORT.test(l));
      if (!h.gone.length && !real(h.add).length || bare(h.gone) === bare(h.add) || MARKUP.test(h.file) && logic(h.gone) === logic(h.add)) { skipped.layout++; continue; }
      // A new file broke nothing that worked before, unless its code came from elsewhere: only its
      // outline is shown.
      if (!x.old && CODE_EXT.test(h.file)) { let keep = false, d = 0; const rows = h.rows.filter((r, i) => { const l = h.add[i] ?? '', n = l.match(DEF)?.[1], w = l.search(/\S/); if (n) { d = w; keep = wasThere.has(n) && !/^(__\w+__|Meta)$/.test(n); return true; } if (w >= 0 && w <= d) keep = false; return keep; }); h.rows = [...rows, rows.length < h.rows.length ? '      (new file: the bodies of what is wholly new are left out)' : ''].filter(Boolean); if (rows.length === 0) { skipped.layout++; continue; } }
      const own = (syms.get(h.file) || []).filter((s) => [...h.at].some((n) => s.line <= n && s.end >= n));
      const names = own.filter((s) => s.kind !== 'class' || h.at.has(s.line));
      h.names = [...new Set(names.map((s) => s.name))]; h.cls = own.find((s) => s.kind === 'class')?.name || '';
      const inside = (f, n) => f === h.file && n >= h.line - 1 && n <= h.line + h.rows.length + 1;
      const line = ([f, n]) => `${f === h.file ? '' : f}:${n} ${(text.get(f)?.[n - 1] || '').trim().slice(0, 120)}`;
      // Nearest first: the same file, then by how much of the folder path is shared.
      const here = h.file.split('/'), near = (f) => { if (f === h.file) return 0; const q = f.split('/'); let k = 0; while (k < q.length - 1 && q[k] === here[k]) k++; return 1 + here.length - k; };
      const show = (w, at, max) => { const xs = at.sort((p, q) => near(p[0]) - near(q[0])); return xs.slice(0, max).map((y) => `    ${line(y)}`).join('\n') + (xs.length > max ? `\n    and ${xs.length - max} more` : ''); };
      const isDef = (f, n) => (syms.get(f) || []).some((s) => s.line === n);
      const deps = [];
      for (const n of h.names) {
        if (!CODE_EXT.test(h.file) || /^__\w+__$/.test(n)) continue;
        const uses = (by.get(n) || []).filter(([f, l]) => !inside(f, l) && !isDef(f, l)), twins = (defs.get(n) || []).filter((s) => !own.includes(s) && !inside(s.file, s.line));
        if (uses.length && uses.length <= COMMON * 3) deps.push(`  uses of ${n}:\n${show(n, uses, USES)}`);
        if (twins.length && twins.length <= 12) deps.push(`  ${n} is also defined at ${twins.slice(0, 5).map((s) => `${s.file}:${s.line}`).join(', ')}${twins.length > 5 ? ` and ${twins.length - 5} more` : ''}`);
      }
      // Names this hunk took away and other code still says; the rarest say most.
      const now = new Set(real(h.add).join('\n').match(WORD) || []);
      const lost = [...new Set(real(h.gone).join('\n').match(WORD) || [])].filter((w) => w.length > 3 && !now.has(w) && !h.names.includes(w))
        .map((w) => [w, (by.get(w) || []).filter(([f, l]) => !inside(f, l))]).filter(([, at]) => at.length && at.length <= COMMON).sort((p, q) => p[1].length - q[1].length)
        .filter(([w]) => !said.has(`${h.file} ${w}`)).slice(0, GONE);
      for (const [w] of lost) said.add(`${h.file} ${w}`);
      for (const [w, at] of lost) {
        // A key taken away is missed where it is read as a key, an attribute where it is read as one.
        const form = [new RegExp(`['"\`]${w.replace(/\$/g, '\\$')}['"\`]`), new RegExp(`\\.${w.replace(/\$/g, '\\$')}\\b`)].find((r) => h.gone.some((l) => r.test(l))), same = form ? at.filter(([f, l]) => form.test(text.get(f)?.[l - 1] || '')) : [];
        deps.push(`  no longer here, still used: ${w}\n${show(w, same.length ? same : at, 3)}`);
      }
      const head = `== ${h.file}:${h.line}${h.names.length ? ` ${h.cls && !h.names.includes(h.cls) ? `${h.cls}.` : ''}${h.names.slice(0, 4).join(', ')}` : ''}`;
      units.push({ file: h.file, line: h.line, name: h.names[0] || '', text: [head, ...h.rows, ...deps].join('\n') });
    }
  }
  units.push(...halfDone(all, by, text, syms));
  return { base: b, units, skipped };
}

// The release moves from one name to another in several places (a call that now commits, a renamed
// key). Where the old name still stands may be right, or the place that was forgotten: nothing in the
// diff shows it, because there nothing changed.
function halfDone(hunks, by, text, syms) {
  const moves = new Map(), toks = (l) => l.match(/[A-Za-z_$][\w$]*|\S/g) || [];
  for (const h of hunks) for (const g of h.gone) {
    const a = toks(g); if (a.length < 4 || IMPORT.test(g)) continue;
    for (const d of h.add) {
      const c = toks(d); if (c.length !== a.length) continue;
      const diff = a.map((x, i) => i).filter((i) => a[i] !== c[i]); if (diff.length !== 1) continue;
      const [x, y] = [a[diff[0]], c[diff[0]]]; if (!/^[A-Za-z_$][\w$]+$/.test(x) || !/^[A-Za-z_$][\w$]+$/.test(y)) continue;
      const ctx = a[diff[0] - 1] === '.' || a[diff[0] + 1] === '(' ? `${a[diff[0] - 1] === '.' ? `${a[diff[0] - 2]}.` : ''}${x}${a[diff[0] + 1] === '(' ? '(' : ''}` : x, k = `${ctx}\0${y}`;
      (moves.get(k) || moves.set(k, { x, y, ctx, at: new Set() }).get(k)).at.add(`${h.file}:${h.line}`); break;
    }
  }
  const out = [];
  for (const m of [...moves.values()].sort((a, b) => b.at.size - a.at.size)) {
    if (m.at.size < 3) continue;
    const near = new Set([...m.at].map((p) => path.dirname(p.split(':')[0])));
    const left = (by.get(m.x.length > 3 ? m.x : '') || (m.x.length <= 3 ? shortUses(m.ctx, text) : [])).filter(([f, n]) => near.has(path.dirname(f)) && (text.get(f)?.[n - 1] || '').replace(/\s/g, '').includes(m.ctx));
    if (!left.length || left.length > Math.max(12, m.at.size * 5)) continue;
    out.push({ file: left[0][0], line: left[0][1], name: m.x, text: [`== FORGOTTEN? The change turns ${m.ctx} into ${m.y} in ${m.at.size} places (${[...m.at].slice(0, 4).join(', ')}). Still the old one here; right, or left behind?`, ...left.slice(0, 90).map(([f, n]) => `  ${f}:${n} ${(syms.get(f) || []).filter((q) => q.line < n && q.end >= n && q.kind !== 'class').map((q) => q.name)[0] || ''}: ${(text.get(f)[n - 1] || '').trim().slice(0, 110)}`)].join('\n') });
  }
  return out.slice(0, 15);
}
function shortUses(ctx, text) { const out = []; for (const [f, ls] of text) ls.forEach((l, i) => { if (l.replace(/\s/g, '').includes(ctx)) out.push([f, i + 1]); }); return out; }

const planFile = (brain) => path.join(indexDir(brain), 'release.json');
const shownFile = (brain, k) => path.join(indexDir(brain), `release-${k}.json`);
const readJson = (f, or) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return or; } };
function plan(brain) {
  const p = readJson(planFile(brain), null);
  if (!p) throw new UserError('No release is divided yet. Run `review --split --base <ref>` first.');
  return p;
}

const TASK = 'For each hunk ask what the old code guaranteed that the new code does not (a value set or converted, an order, a check, a default, a wait, a type, a cleanup), then open the code listed under it that relies on this, and anything else that calls, overrides or reads it. A regression is something that worked before and now gives a wrong result, loses data, crashes, hangs or lets someone in.';

export function splitRelease(brain, { base, n } = {}) {
  const r = releaseUnits(brain, base), size = r.units.reduce((s, u) => s + u.text.length + 1, 0);
  if (!r.units.length) return 'Nothing to divide: no change of behaviour against that base.';
  n = Math.min(n || Math.max(1, Math.ceil(size / PART)), r.units.length);
  // Neighbours stay together, cut only between files, so a file has one reader.
  const files = new Map(); r.units.forEach((u, i) => { const f = files.get(u.file) || { ids: [], z: 0 }; f.ids.push(i); f.z += u.text.length + 1; files.set(u.file, f); });
  const parts = Array.from({ length: n }, () => ({ ids: [], files: [], z: 0 })); let i = 0, z = 0;
  for (const [f, x] of [...files].sort(([a], [b]) => (a < b ? -1 : 1))) { while (i < n - 1 && z + x.z / 2 > (size * (i + 1)) / n) i++; parts[i].ids.push(...x.ids); parts[i].files.push(f); parts[i].z += x.z; z += x.z; }
  for (const f of fs.readdirSync(indexDir(brain))) if (/^release-\d+\.json$/.test(f)) fs.rmSync(path.join(indexDir(brain), f));
  fs.writeFileSync(planFile(brain), JSON.stringify({ base: r.base.sha, label: r.base.label, parts: parts.map((p) => p.ids), units: r.units }));
  const where = (p) => { const by = new Map(); for (const f of p.files) { const d = path.dirname(f); by.set(d, (by.get(d) || 0) + 1); } return [...by].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([d]) => d).join(', '); };
  return [`${r.units.length} changed places against ${r.base.label}, in ${n} part(s). Left out: ${r.skipped.layout} that change only layout, types or imports, and tests${r.skipped.files.length ? `, and prose (${r.skipped.files.slice(0, 4).join(', ')})` : ''}.`,
    `Give each part to its own agent: "Run \`review --part <number>\` again and again until it says the part is done, and report each regression with its place, what breaks and the code that shows it."`,
    ...parts.map((p, k) => `${k + 1}. ${p.ids.length} places, ${Math.ceil(p.z / PAGE)} pages: ${where(p)}`),
    'Then `review --left` names what no agent was shown. Check each reported regression in the code before you pass it on.'].join('\n');
}

export function releasePart(brain, k, { chars = PAGE } = {}) {
  const p = plan(brain), ids = p.parts[k - 1];
  if (!ids) throw new UserError(`There are ${p.parts.length} parts: review --part 1 to ${p.parts.length}.`);
  const seen = new Set(readJson(shownFile(brain, k), [])), todo = ids.filter((i) => !seen.has(i)), out = []; let z = TASK.length + 200;
  for (const i of todo) { let t = p.units[i].text; if (z + t.length > chars && out.length) break; if (t.length > chars - z) t = `${t.slice(0, chars - z)}\n  ... cut here: open ${p.units[i].file} from line ${p.units[i].line}`; out.push(t); z += t.length + 1; seen.add(i); }
  fs.writeFileSync(shownFile(brain, k), JSON.stringify([...seen]));
  if (!out.length) return `Part ${k} is done: all ${ids.length} places were shown.`;
  const left = todo.length - out.length;
  return [...out, `-- ${TASK}`, left ? `-- part ${k}: ${ids.length - left} of ${ids.length} places shown. Finish these first, then run it again.` : `-- part ${k}: this was the last page.`].join('\n');
}

export function releaseLeft(brain) {
  const p = plan(brain), out = [];
  p.parts.forEach((ids, k) => { const seen = new Set(readJson(shownFile(brain, k + 1), [])), rest = ids.filter((i) => !seen.has(i)); if (rest.length) out.push(`part ${k + 1}: ${rest.length} of ${ids.length} not shown: ${rest.slice(0, 15).map((i) => `${p.units[i].file}:${p.units[i].line}${p.units[i].name ? ` ${p.units[i].name}` : ''}`).join(', ')}${rest.length > 15 ? ', ...' : ''}`); });
  return out.join('\n') || `Every changed place was shown to an agent (${p.units.length}, against ${p.label}).`;
}
