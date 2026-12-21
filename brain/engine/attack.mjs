// Self-attack: treat the code as possibly broken and hunt the edge cases it already has, with no
// diff and no trusted copy to compare against. The intent comes from the code itself: the use cases
// it implements (entry surfaces followed down to the guards they pass and the changes they make) and
// what most of its similar code agrees on. A bug is usually the one place that disagrees.
//
// A handled negative (a validation error, a 403) is the system working and is never a finding.
// Findings are of two kinds:
//   bypass: a path that reaches a protected change without a guard the other paths to it pass;
//   poison: something that goes through now but breaks later or elsewhere: a call that no longer
//           fits the definition it calls, a key read as always present that the rest of the code
//           treats as optional, an accepted-value table missing a form its siblings and producers use.
// Each finding carries the lines it rests on. Read from the code each time, like `review`.
import fs from 'node:fs';
import path from 'node:path';
import { loadCodeIndex, allSymbols, multilineStrings, stripStrings, CODE_EXT } from './codeindex.mjs';
import { callsIn, resolve, bootMap } from './boot.mjs';
import { checkCalls, TESTY } from './review.mjs';
import { today, hash } from './store.mjs';

const VENDORED = /(^|\/)(vendor|node_modules|third_party|site-packages|\.venv|venv|dist|build)\//;
const NOT_PRODUCT = /^brain\/|(^|\/)(docs?|examples?|scripts?\/bench)\//;
const SOURCE = /\.(py|m?[jt]sx?|cjs|mts|cts|go|java|kt|kts|rb|php|cs|scala|swift|dart|rs)$/i;
const TEMPLATE = /\.(html?|jinja2?|j2|njk|hbs|mustache|vue|svelte|erb|ejs|jsx|tsx)$/i;
const HTTP_METHOD = /^(get|post|put|patch|delete|head|options)$/i;
// Calls that guard a change: permission, ownership, auth, validation and state checks.
const GUARD = /(^|_)(check|ensure|require|requires|verify|validate|authori[sz]e|authenticate|permission|permissions|permitted|allowed|allow|can|forbid|forbidden|deny|denied|csrf|login_required|is_admin|is_owner|owns|has_perm|assert_can)(_|$)|^(check|ensure|require|verify|validate|authorize|authenticate|can|has|is_allowed|assert)[A-Z]|Permission|Allowed|Authori[sz]/;
// Calls that change state: writes to storage, deletes, outgoing effects.
const WRITE = /^(execute_write|execute_write_fn|execute_write_many|execute_write_script|insert|insert_all|insert_many|insert_one|upsert|update|update_one|update_many|delete|delete_one|delete_many|drop|drop_table|create_table|save|bulk_create|commit|remove|destroy|truncate|write|write_text|write_bytes|unlink|rmtree|send|send_mail|publish|charge|refund|transfer|grant|revoke|set_password)$|^(insert|upsert|update|delete|drop|create|save|remove|destroy|grant|revoke)_?[A-Z_a-z]/;
const NOT_WRITE = /^(get|read|fetch|load|find|list|count|is|has|check|ensure|validate|create_app|create_token|update_wrapper)/;

const decoratorAbove = (lines, s, max = 6) => {
  const out = [];
  for (let i = s.line - 2; i >= 0 && i >= s.line - 1 - max; i--) { const l = lines[i] || ''; if (/^\s*@/.test(l)) out.push(l.trim()); else if (l.trim() && !/^\s*(#|\/\/)/.test(l)) break; }
  return out;
};

// Entry surfaces: request handlers, CLI commands, consumers. [{ s, kind, why }]
function surfaces(code, files, linesOf) {
  const out = [], seen = new Set();
  const add = (s, kind, why) => { const k = `${s.file}\0${s.name}\0${s.line}`; if (!seen.has(k)) { seen.add(k); out.push({ s, kind, why }); } };
  const syms = allSymbols(code);
  const byFile = new Map();
  for (const s of syms) { if (!byFile.has(s.file)) byFile.set(s.file, []); byFile.get(s.file).push(s); }
  for (const f of files) {
    const lines = linesOf(f), defs = byFile.get(f) || [];
    const classes = defs.filter((x) => x.kind === 'class');
    for (const s of defs.filter((x) => x.kind === 'function' || x.kind === 'method')) {
      const deco = decoratorAbove(lines, s).join(' ');
      const cls = classes.find((c) => c.line < s.line && c.end >= s.end);
      if (/@[\w.]*\b(route|get|post|put|patch|delete|api_route|websocket)\s*\(/.test(deco) || /@(Get|Post|Put|Patch|Delete|Request)Mapping\b|@(GET|POST|PUT|PATCH|DELETE)\b/.test(deco)) add(s, 'http', deco.slice(0, 60));
      else if (/@[\w.]*\b(command|group)\s*\(|@click\.|@app\.command|@cli\./.test(deco)) add(s, 'cli', deco.slice(0, 60));
      else if (/@[\w.]*\b(task|shared_task|job|scheduled|subscriber|consumer|on_event|receiver|listener)\b/.test(deco)) add(s, 'job', deco.slice(0, 60));
      else if (cls && HTTP_METHOD.test(s.name) && /View|Handler|Resource|Controller|Endpoint|Api|API/.test(cls.name + (lines[cls.line - 1] || ''))) add(s, 'http', `${cls.name}.${s.name}`);
    }
    // Route tables: app.get('/x', handler), router.post(...), http.HandleFunc("/x", h), r.GET("/x", h).
    lines.forEach((l, i) => {
      const m = l.match(/\b(?:app|router|r|e|api|server|mux|http)\.(get|post|put|patch|delete|HandleFunc|Handle|GET|POST|PUT|PATCH|DELETE)\(\s*["'`][^"'`]*["'`]\s*,\s*(?:[\w.]+,\s*)*([A-Za-z_$][\w$.]*)\s*\)/);
      if (!m) return;
      const name = m[2].split('.').pop();
      for (const s of syms.filter((x) => x.name === name && (x.kind === 'function' || x.kind === 'method'))) add(s, 'http', `${f}:${i + 1}`);
    });
  }
  return out;
}

// What a surface reaches: the definitions it calls (down to `depth`), the names called on the way.
function reach(code, linesOf, s, depth = 3) {
  const defs = new Map([[`${s.file}\0${s.name}\0${s.line}`, s]]), names = new Map(), queue = [[s, 0]];
  while (queue.length) {
    const [d, k] = queue.shift();
    const lines = linesOf(d.file);
    for (const name of callsIn(lines, d.line + 1, d.end, lines.prose)) {
      if (!names.has(name)) names.set(name, { file: d.file, via: d.name });
      if (k >= depth) continue;
      for (const t of resolve(code, d.file, lines, name)) { const key = `${t.file}\0${t.name}\0${t.line}`; if (!defs.has(key) && defs.size < 120) { defs.set(key, t); queue.push([t, k + 1]); } }
    }
  }
  return { defs, names };
}

// Bypass: for each change several surfaces make, the guards most of them pass that one doesn't.
function guardGaps(cases) {
  const bySink = new Map();
  for (const u of cases) for (const w of u.writes) { if (!bySink.has(w)) bySink.set(w, []); bySink.get(w).push(u); }
  const out = [], claims = [];
  for (const [w, all] of bySink) {
    // A generic verb (write, update, send) is too common to tie paths together; compare like with like.
    if (!/_|[a-z][A-Z]/.test(w)) continue;
    for (const kind of ['http', 'cli', 'job']) {
    const us = all.filter((u) => u.kind === kind);
    if (us.length < 4) continue;
    const count = new Map();
    for (const u of us) for (const g of u.guards) count.set(g, (count.get(g) || 0) + 1);
    for (const [g, n] of count) {
      if (n < 3 || n / us.length < 0.75 || n === us.length) continue;
      claims.push({ text: `paths that call ${w} pass ${g} first (${n} of ${us.length})`, sink: w, guard: g });
      for (const u of us.filter((x) => !x.guards.has(g))) out.push({ kind: 'bypass', score: 3 + n / us.length, file: u.s.file, line: u.s.line, title: `${u.s.name} reaches ${w}() without ${g}()`, why: `${n} of the ${us.length} entry points that reach ${w} call ${g} on the way (${us.filter((x) => x.guards.has(g)).slice(0, 3).map((x) => x.s.name).join(', ')}); ${u.s.name} (${u.kind}) does not. A request through it may change what the guard protects.`, evidence: [`${u.s.file}:${u.s.line} ${u.s.name}`, ...us.filter((x) => x.guards.has(g)).slice(0, 2).map((x) => `${x.s.file}:${x.s.line} ${x.s.name} -> ${g}`)] });
    }
  }
  }
  return { gaps: out, claims };
}

const GENERIC_VAR = /^(data|result|results|row|rows|obj|item|items|d|x|kw|kwargs|params|args|response|resp|res|json|body|payload|config|settings|options|opts|meta|context|ctx|info|record|entry|value|values|self|cls|this|e|r|m|o|s|t|v)$/;
// Poison: x["k"] read as always there where the rest of the code treats k as optional on x.
function optionalKeys(files, linesOf) {
  const opt = new Map(), hard = new Map();
  const norm = (v) => v.split('.').pop().replace(/^_+/, '');
  for (const f of files.filter((x) => /\.(py|m?[jt]sx?|cjs|mts|cts|rb|php)$/i.test(x))) {
    const lines = linesOf(f);
    lines.forEach((l, i) => {
      if (lines.prose.has(i + 1) || /^\s*(#|\/\/)/.test(l)) return;
      for (const m of l.matchAll(/\b([A-Za-z_][\w]*(?:\.[A-Za-z_]\w*)?)\.get\(\s*["'](\w+)["']/g)) { const k = `${norm(m[1])}\0${m[2]}`; (opt.get(k) || opt.set(k, []).get(k)).push(`${f}:${i + 1}`); }
      for (const m of l.matchAll(/["'](\w+)["']\s+(?:not\s+)?in\s+([A-Za-z_][\w]*(?:\.[A-Za-z_]\w*)?)\b/g)) { const k = `${norm(m[2])}\0${m[1]}`; (opt.get(k) || opt.set(k, []).get(k)).push(`${f}:${i + 1}`); }
      for (const m of l.matchAll(/\b([A-Za-z_][\w]*(?:\.[A-Za-z_]\w*)?)\[\s*["'](\w+)["']\s*\](?!\s*(?:=(?!=)|\+=|-=))/g)) {
        // Guarded on the same line (x and x["k"], "k" in x and ...): fine.
        const v = m[1], key = m[2];
        if (new RegExp(`["']${key}["']\\s+in\\s+${v.replace('.', '\\.')}\\b|\\b${v.replace('.', '\\.')}\\.get\\(`).test(l)) continue;
        const k = `${norm(v)}\0${key}`; (hard.get(k) || hard.set(k, []).get(k)).push({ at: `${f}:${i + 1}`, file: f, line: i + 1, code: l.trim().slice(0, 140), v });
      }
    });
  }
  const out = [];
  for (const [k, sites] of hard) {
    const o = opt.get(k) || [];
    const files = new Set(o.map((x) => x.split(':')[0]));
    if (o.length < 3 || files.size < 2 || sites.length > 2 * o.length || GENERIC_VAR.test(k.split('\0')[0])) continue;
    const [v, key] = k.split('\0');
    for (const s of sites.slice(0, 4)) out.push({ kind: 'poison', score: 2 + Math.min(1, o.length / 10), file: s.file, line: s.line, title: `${s.v}["${key}"] assumes ${v} always has "${key}"`, why: `${o.length} other places treat "${key}" on ${v} as optional (${o.slice(0, 3).join(', ')}). Where it is missing this raises (KeyError, undefined) after earlier steps may already have run.`, evidence: [`${s.at} ${s.code}`, ...o.slice(0, 2)] });
  }
  return out;
}

// Poison: a table of accepted aliases where every sibling group has a word's singular and plural
// but one group lacks a form, and something in the repo sends that form.
function aliasGaps(files, linesOf) {
  const out = [];
  const literalAnywhere = new Map();
  const sendsOf = (word) => {
    if (literalAnywhere.has(word)) return literalAnywhere.get(word);
    const hits = [];
    for (const f of files) { const ls = linesOf(f); ls.forEach((l, i) => { if (new RegExp(`(?:value=|["'])${word}["']`).test(l) && !/^\s*(#|\/\/)/.test(l)) hits.push({ at: `${f}:${i + 1}`, code: l.trim().slice(0, 120), template: TEMPLATE.test(f) }); }); }
    literalAnywhere.set(word, hits);
    return hits;
  };
  for (const f of files.filter((x) => SOURCE.test(x))) {
    const lines = linesOf(f);
    let block = [];
    const flush = () => {
      if (block.length >= 3) {
        const groups = block.map((b) => b.words);
        const paired = groups.filter((g) => g.some((w) => w.length >= 3 && g.includes(`${w}s`)));
        if (paired.length >= Math.max(2, Math.ceil(groups.length * 0.6))) {
          for (const b of block) {
            if (paired.includes(b.words)) continue;
            for (const w of b.words.filter((x) => x.length >= 3 && /^[a-z]+$/.test(x) && !b.words.includes(`${x}s`))) {
              const sends = sendsOf(`${w}s`).filter((h) => !h.at.startsWith(`${f}:${b.line}`));
              out.push({ kind: 'poison', score: sends.length ? 3.2 : 1.5, file: f, line: b.line, title: `"${w}s" is not accepted next to "${w}"`, why: `${paired.length} of the ${groups.length} alias groups here accept both a word and its plural; this one has "${w}" but not "${w}s".${sends.length ? ` ${sends[0].template ? 'A template' : 'Code'} sends "${w}s" (${sends[0].at}), so that value is refused or ignored.` : ''}`, evidence: [`${f}:${b.line} ${lines[b.line - 1].trim().slice(0, 120)}`, ...sends.slice(0, 2).map((h) => `${h.at} ${h.code}`)] });
            }
          }
        }
      }
      block = [];
    };
    lines.forEach((l, i) => {
      const strs = [...stripStrings(l) === l ? [] : l.matchAll(/["']([a-z]{1,12})["']/g)].map((m) => m[1]);
      const tuple = /^\s*[([{]?.*\(\s*["'][a-z]{1,12}["']\s*(?:,\s*["'][a-z]{1,12}["']\s*)+,?\s*\)/.test(l) || /^\s*\[?\s*["'][a-z]{1,12}["']\s*(?:,\s*["'][a-z]{1,12}["']\s*){1,},?\s*\]?\s*[,)]?\s*$/.test(l);
      if (tuple && strs.length >= 2) block.push({ line: i + 1, words: strs }); else flush();
    });
    flush();
  }
  return out.filter((x) => x.score >= 3);
}

// The whole map: use cases, the claims most of the code agrees on, and findings ranked by harm.
export function attackMap(brain, { depth = 3 } = {}) {
  const code = loadCodeIndex(brain);
  const files = Object.keys(code.files).filter((f) => (SOURCE.test(f) || TEMPLATE.test(f)) && !VENDORED.test(f) && !NOT_PRODUCT.test(f) && !TESTY(f));
  const cache = new Map();
  const linesOf = (f) => { if (!cache.has(f)) { let t = ''; try { t = fs.readFileSync(path.join(brain.root, f), 'utf8'); } catch { /* gone */ } const ls = t.split('\n'); ls.prose = multilineStrings(ls, f); cache.set(f, ls); } return cache.get(f); };
  // Template files aren't in the code index; read them for producers of values.
  const tracked = (brain.git(['ls-files']) || '').split('\n').filter((f) => f && TEMPLATE.test(f) && !VENDORED.test(f) && !TESTY(f));
  const all = [...new Set([...files, ...tracked])];
  const src = files.filter((f) => SOURCE.test(f));
  const cases = surfaces(code, src, linesOf).map((u) => {
    const r = reach(code, linesOf, u.s, depth);
    const guards = new Set([...r.names.keys()].filter((n) => GUARD.test(n)));
    const writes = new Set([...r.names.keys()].filter((n) => WRITE.test(n) && !NOT_WRITE.test(n)));
    return { ...u, guards, writes, reached: r.defs.size };
  });
  const { gaps, claims } = guardGaps(cases);
  // Calls that don't fit what they call, anywhere in the product code: these fail when reached.
  let boot = null; try { boot = bootMap(brain); } catch { /* optional */ }
  const misfits = [];
  // Languages with overloads, extension functions and implicit constructors (Java, Kotlin, C#...)
  // can't be judged call by call across a whole repo; review still checks their changed lines.
  for (const f of src.filter((x) => /\.(py|m?[jt]sx?|cjs|mts|cts|go)$/i.test(x))) {
    const lines = linesOf(f), defs = code.files[f]?.syms || [];
    for (const x of checkCalls(brain.root, code, f, lines, lines.map((_, i) => i + 1), defs, () => {}, () => null, { loose: true })) {
      if (x.target.ctorOf) continue; // a class built through fields or a parent's __init__, not one the index can see
      const startup = Boolean(boot && (boot.files.has(f)));
      misfits.push({ kind: 'poison', score: startup ? 5 : 4, file: f, line: x.line, title: `${x.name}() is called in a way its definition no longer accepts${startup ? ' (on the startup path)' : ''}`, why: `${x.why}; defined ${x.target.file}:${x.target.line}${x.loose ? ` (the only ${x.name} in the repo; the receiver ${x.recv} is assumed to be its class)` : ''}. This raises when the line runs${startup ? ': the service may not start' : ''}.`, evidence: [`${f}:${x.line} ${x.code}`, `${x.target.file}:${x.target.line} ${x.target.name}`] });
    }
  }
  const findings = [...misfits, ...optionalKeys(src, linesOf), ...aliasGaps(all, linesOf)].sort((a, b) => b.score - a.score);
  // Where an agent should hunt: surfaces that change state with no guard, then the busiest writers.
  const hunt = cases.filter((u) => u.writes.size).sort((a, b) => Number(a.guards.size > 0) - Number(b.guards.size > 0) || b.writes.size - a.writes.size).slice(0, 15);
  return { cases, claims, findings, suspects: gaps, hunt, files: src.length };
}

export function formatAttack(a, { limit = 25 } = {}) {
  const k = (x) => a.cases.filter((u) => u.kind === x).length;
  const out = [`attack: ${a.cases.length} use case(s) from entry surfaces (http ${k('http')}, cli ${k('cli')}, job ${k('job')}), ${a.claims.length} claim(s) most of the code agrees on, ${a.findings.length} finding(s)`];
  out.push('Handled negatives (validation errors, refusals) are the code working and are not listed. Each finding rests on the lines it names: open them before you believe it.');
  if (a.findings.length) {
    out.push('', 'FINDINGS (most harmful first)');
    for (const f of a.findings.slice(0, limit)) out.push(`  [${f.kind}] ${f.file}:${f.line} ${f.title}\n      ${f.why}\n      ${f.evidence.join('\n      ')}`);
    if (a.findings.length > limit) out.push(`  ... ${a.findings.length - limit} more (--limit N)`);
  }
  if (a.suspects?.length) {
    out.push('', 'GUARD GAPS TO CHECK (an entry point reaches a change without a guard most others pass; guards are matched by name, so read the path before you call it a bypass)');
    for (const f of a.suspects.slice(0, 12)) out.push(`  ${f.file}:${f.line} ${f.title}`);
  }
  if (a.claims.length) { out.push('', 'CLAIMS (what most paths do)'); for (const c of a.claims.slice(0, 12)) out.push(`  ${c.text}`); }
  if (a.hunt.length) {
    out.push('', 'HUNT NEXT (entry points that change state; unguarded first). For each, try to reach the change past its guards, and check what reads what it writes:');
    for (const u of a.hunt) out.push(`  ${u.s.file}:${u.s.line} ${u.s.name} (${u.kind})  changes: ${[...u.writes].slice(0, 5).join(', ')}  guards: ${[...u.guards].slice(0, 5).join(', ') || 'none found'}`);
  }
  return out.join('\n');
}

// The use cases and claims as a brain neuron (facet.usecases), written at brain build like facet.boot.
export const USECASES_ID = 'facet.usecases';
export function writeUsecases(brain, a = attackMap(brain)) {
  const prev = brain.get(USECASES_ID);
  const root = [...brain.loadNodes().values()].find((n) => n.kind === 'vision');
  const n = prev || {
    id: USECASES_ID, kind: 'facet', title: 'Use cases found in the code', parent: root?.id, lifecycle: 'active', version: 0, created: today(),
    summary: 'What this product does, read from the code: each entry surface (route, command, job), the guards it passes and the changes it makes, and the rules most of the code agrees on. Self-attack (`attack`) hunts the places that break them.',
    receptors: { terms: ['use case', 'use cases', 'edge case', 'edge cases', 'self-attack', 'attack', 'bypass', 'guardrail', 'permission check', 'hidden bug', 'audit'], symbols: [], paths: [] },
    refs: [], tags: [], facets: [], body: '',
  };
  const byKind = (x) => a.cases.filter((u) => u.kind === x).length;
  n.on_fire = `${a.cases.length} use cases (http ${byKind('http')}, cli ${byKind('cli')}, job ${byKind('job')}); ${a.cases.filter((u) => u.writes.size).length} change state. ${a.claims.length ? `Rules most paths follow: ${a.claims.slice(0, 3).map((c) => c.text).join('; ')}.` : ''} Run \`attack\` for the places that break them.`;
  const rows = a.cases.slice(0, 80).map((u) => `- ${u.s.file}:${u.s.line} ${u.s.name} (${u.kind}): changes ${[...u.writes].slice(0, 4).join(', ') || 'nothing'}; guards ${[...u.guards].slice(0, 4).join(', ') || 'none found'}`);
  n.body = `## Digest\n\n${n.on_fire}\n\n## Use cases\n\n${rows.join('\n')}\n\n## Claims\n\n${a.claims.map((c) => `- ${c.text}`).join('\n') || '- none yet'}\n\n## Body\n\nGenerated by \`neurolane attack --write\` from the code. Rewritten on refresh; edit the summary freely.\n`;
  n.usecases_signature = hash(a.cases.map((u) => `${u.s.file}:${u.s.name}:${[...u.guards].sort()}:${[...u.writes].sort()}`).sort().join('\n'));
  n.version = (n.version || 0) + 1;
  n.updated = today();
  if (prev) n.changelog = [...(n.changelog || []), `${today()} v${n.version}: use cases refreshed`];
  brain.saveNode(n);
  return n;
}
