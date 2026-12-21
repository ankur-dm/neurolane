// A code review in one call: what a diff changed, what calls it, and which calls no longer fit.
// Plain agents grep for callers of each changed function and still miss a caller left passing the
// old arguments (a real-world benchmark's one regression no agent caught). This reads the diff
// against a base commit, compares each changed file's definitions before and after (body, signature,
// removed), finds every call site in the repo, and checks each call's arguments against the
// signature it calls now. Then the notes on touched code: facts whose change touches what they
// say, and the neurons and rules that own the files. Regex-level like the code index: it reports a
// misfit only when it can read both the call and the signature, and stays silent otherwise.
import fs from 'node:fs';
import path from 'node:path';
import { UserError, isLive } from './store.mjs';
import { loadIndex } from './graph.mjs';
import { loadCodeIndex, allSymbols, ownersOf, scanText, callArgs, misfit, stripStrings, imports, importStatements, multilineStrings, CODE_EXT } from './codeindex.mjs';
import { parseFact, anchorState, factTouch } from './ask.mjs';
import { bootMap, envReads, settingsEnv } from './boot.mjs';

const KEYWORDS = new Set('if for while switch catch return function typeof new else do try throw await yield super this import export from case delete void sizeof synchronized assert print println elif lambda with match and or not in is def class fun func fn sizeof instanceof require'.split(' '));
// Names every language provides: a repo function of that name going away doesn't break them.
const BUILTINS = new Set('set get list dict len str int float bool print open map filter range sorted min max sum any all type isinstance super format repr iter next zip enumerate tuple object append push pop keys values items join split require parseInt parseFloat String Number Boolean Array Object Promise Error setTimeout make len cap copy panic close delete'.split(' '));
const NOT_CODE = /^brain\/(nodes|lanes|\.index|\.state|ecosystem|_archive)\//;
const CALLABLE = new Set(['function', 'method', 'constructor']);
// A method called on an unknown receiver (x.save(...)) may be a library's: checked only when its
// name is specific enough that a library method of the same name is unlikely.
// Plain JavaScript lets a call pass fewer or more arguments than a function names: no misfit to
// report there. TypeScript, Python, Java, Go, Kotlin, C#, Dart, Rust and the like check arity.
const LOOSE = /\.(m?js|cjs|jsx)$/i;
const TESTY = (f) => /(^|\/)(test|tests|spec|__tests__|testing)\/|[._-](test|spec)\.\w+$|Tests?\.\w+$|(^|\/)test_[^/]*\.py$/.test(f);
// The definitions around a line of a file.
const enclosingAt = (code, file, no) => allSymbols(code).filter((p) => p.file === file && p.kind !== 'file' && p.line <= no && p.end >= no);
// The functions a nested one sits in.
const enclosing = (code, c) => allSymbols(code).filter((p) => p.file === c.file && p !== c && p.kind !== 'class' && p.kind !== 'file' && p.line < c.line && p.end >= c.end);
const OVERLOADS = /\.(java|kt|kts|cs|scala|groovy|swift|dart|cpp|cc|hpp|h)$/i;
const BARE_TOP = /\.(py|m?[jt]sx?|cjs|mts|cts|go)$/i;
// A definition the index may have missed (an overload behind an annotation, a generic method):
// lines in the file shaped like a definition of this name. More of them than the index found means
// a misfit can't be trusted.
function defLikeLines(text, name) {
  const n = name.replace(/\$/g, '\\$');
  const re = new RegExp(`(?:\\b(?:fun|func|def|function|fn)\\s+(?:<[^>]*>\\s*)?(?:\\([^)]*\\)\\s*)?(?:[\\w.]+\\.)?${n}\\s*[(<]|^\\s*(?:@\\w+(?:\\([^)]*\\))?\\s+)*(?:(?:public|private|protected|internal|static|final|synchronized|abstract|override|open|virtual|async|default|native)\\s+)*(?:<[^>]*>\\s*)?(?!return\\b|new\\b|else\\b|await\\b|throw\\b)[\\w$<>\\[\\],.?]+\\s+${n}\\s*\\()`, 'gm');
  return (text.match(re) || []).length;
}
const SCRIPTY = /\.(py|m?[jt]sx?|cjs|mts|cts)$/i;
const distinctive = (n) => n.length >= 6 && (/_/.test(n) || /[a-z][A-Z]/.test(n));

// The commit to compare with: --base, else where this branch left the main line, else HEAD (the
// uncommitted changes). { sha, label }.
export function resolveBase(brain, given) {
  const head = brain.git(['rev-parse', '--verify', 'HEAD^{commit}']);
  if (given) {
    const sha = brain.git(['rev-parse', '--verify', `${given}^{commit}`]);
    if (!sha) throw new UserError(`review: no commit named ${given}.`);
    return { sha, label: given };
  }
  if (!head) throw new UserError('review needs a git repository with at least one commit.');
  for (const main of ['origin/HEAD', 'origin/main', 'origin/master', 'main', 'master']) {
    const mb = brain.git(['merge-base', 'HEAD', main]);
    if (!mb) continue;
    if (mb !== head) return { sha: mb, label: `merge-base with ${main}` };
    break; // HEAD is on the main line already (a stale local main further down must not win)
  }
  return { sha: head, label: 'HEAD (uncommitted changes)' };
}

// Files changed between the base and the working tree, new files included: [{ file, old, status }].
function changedFiles(brain, sha) {
  const out = [];
  for (const l of (brain.git(['diff', '--name-status', '-M', sha]) || '').split('\n').filter(Boolean)) {
    const [st, a, b] = l.split('\t');
    out.push(st.startsWith('R') ? { file: b, old: a, status: 'R' } : { file: a, old: st === 'A' ? null : a, status: st[0] });
  }
  for (const f of (brain.git(['ls-files', '--others', '--exclude-standard']) || '').split('\n').filter(Boolean)) if (!out.some((x) => x.file === f)) out.push({ file: f, old: null, status: 'A' });
  return out.filter((x) => CODE_EXT.test(x.file) && !NOT_CODE.test(x.file) && !/\.(ya?ml|properties|toml)$/i.test(x.file));
}

// The new-side line numbers a diff touched in one file.
function touchedLines(brain, sha, file, isNew, text) {
  if (isNew) return new Set(text.split('\n').map((_, i) => i + 1));
  const set = new Set();
  for (const m of (brain.git(['diff', '-U0', sha, '--', file]) || '').matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(m[1]), n = m[2] === undefined ? 1 : Number(m[2]);
    for (let i = start; i < start + n; i++) set.add(i);
  }
  return set;
}

const keyOf = (s, seen) => { const k = `${s.kind}:${s.name}`; const i = (seen.get(k) || 0) + 1; seen.set(k, i); return `${k}#${i}`; };
const sigText = (s) => s.sig ? `(${s.sig.text.length > 60 ? `${s.sig.text.slice(0, 57)}...` : s.sig.text})` : '';
const bodyOf = (text, s) => text.split('\n').slice(s.line - 1, s.end).join('\n');

// What can be called by this name now: functions and methods with a signature, and a class's
// constructor (__init__, constructor, or the class's own name).
function callables(code) {
  if (code._callables) return code._callables;
  const by = new Map();
  const add = (name, s) => { if (!by.has(name)) by.set(name, []); by.get(name).push(s); };
  const all = allSymbols(code);
  const classes = all.filter((x) => x.kind === 'class');
  for (const s of all) if ((s.kind === 'function' || s.kind === 'method') && s.sig && s.name !== '__init__' && s.name !== 'constructor') {
    add(s.name, { ...s, member: s.member || s.kind === 'method' || classes.some((c) => c.file === s.file && c.line < s.line && c.end >= s.end) });
  }
  for (const c of all.filter((x) => x.kind === 'class')) {
    const ctors = all.filter((x) => x.file === c.file && x.line > c.line && x.end <= c.end && x.sig && (x.name === '__init__' || x.name === 'constructor' || x.kind === 'constructor' && x.name === c.name));
    for (const k of ctors) add(c.name, { ...k, ctorOf: c.name });
  }
  Object.defineProperty(code, '_callables', { value: by, enumerable: false });
  return by;
}

const classNames = (code) => code._classes || Object.defineProperty(code, '_classes', { value: new Set(allSymbols(code).filter((k) => k.kind === 'class').map((k) => k.name)), enumerable: false })._classes;

// Calls in these lines of a file that fit none of the signatures their name has in the repo.
function checkCalls(root, code, file, lines, lineNos, defsHere) {
  const by = callables(code), out = [], inString = multilineStrings(lines, file);
  for (const no of lineNos) {
    const line = lines[no - 1];
    if (line == null || line.length > 600 || /^\s*(?:\/\/|#|\*|\/\*|--)/.test(line)) continue;
    // Found on a copy with string contents blanked: a call written inside a string is no call.
    if (inString.has(no)) continue;
    // (Python f-strings and JS template literals hold code in their braces: those stay visible.)
    const masked = /\.py$/i.test(file) ? line.replace(/(?<![fF\w])("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g, (q) => q[0] + '_'.repeat(Math.max(0, q.length - 2)) + q[0]) : stripStrings(line);
    for (const m of masked.matchAll(/(?<![\w$])([A-Za-z_$][\w$]*)\(/g)) {
      const name = m[1];
      if (KEYWORDS.has(name) || !by.has(name)) continue;
      if (defsHere.some((d) => d.line === no && d.name === name)) continue; // its definition, not a call
      const before = line.slice(0, m.index);
      if (/\b(?:def|function|fun|func|fn)\s+$/.test(before)) continue;
      const dotted = /(?:\?\.|\.|::|->)\s*$/.test(before);
      const recv = dotted ? (before.match(/([A-Za-z_$][\w$]*)\s*(?:\?\.|\.|::|->)\s*$/)?.[1] || '') : null;
      const isNew = /\bnew\s+$/.test(before);
      const own = recv === null || ['self', 'this', 'cls', 'super'].includes(recv);
      let cands = by.get(name).filter((c) => !LOOSE.test(c.file));
      // Constructors only where a class has one (Python __init__, JS/TS constructor): Java, Kotlin,
      // C#, Dart and Swift overload them or declare them in the class header, which a regex misses.
      cands = cands.filter((c) => !c.ctorOf || SCRIPTY.test(c.file));
      // Test helpers are not what product code calls.
      if (!TESTY(file)) cands = cands.filter((c) => !TESTY(c.file));
      // Python, JS, TS and Go reach a method only through a receiver (self.m(), this.m(), t.m()),
      // and a bare call reaches a function defined at the top level, or one nested around the call.
      // (Python defines functions inside `if` and `try` at module level: indented, still top-level.)
      if (!dotted && BARE_TOP.test(file)) cands = cands.filter((c) => c.ctorOf || !c.member && (!c.inner || c.nested && c.file === file || /\.py$/i.test(c.file) && !c.nested));
      cands = cands.filter((c) => !c.nested || c.file === file && enclosing(code, c).some((p) => p.line <= no && p.end >= no));
      const isClass = (n) => /^[A-Z]/.test(n || '') && classNames(code).has(n);
      const here = cands.filter((c) => c.file === file);
      if (own && here.length) cands = here;
      else if (dotted && !own) {
        // x.name(...): a known class's own member, or a module's function (dirs.build()); any other
        // receiver may be a library object, so its call is not ours to judge.
        const base = (f) => path.basename(f).replace(/\.[^.]+$/, '');
        const cls = isClass(recv) ? cands.filter((c) => allSymbols(code).some((k) => k.kind === 'class' && k.name === recv && k.file === c.file && k.line <= c.line && k.end >= c.end)) : [];
        // A module by its name or an alias: import x.dirs as d; from . import dirs; import * as api from './api'.
        const mod = cands.filter((c) => !c.member && importStatements(lines).some((st) => new RegExp(`(?<![\\w$])${base(c.file).replace(/[$.]/g, '\\$&')}(?![\\w$])`).test(st) && (base(c.file) === recv || new RegExp(`\\bas\\s+${recv.replace(/\$/g, '\\$')}\\b`).test(st))));
        // Go: c.Run() inside a method whose receiver is c, of the type that defines Run.
        const goRecv = /\.go$/i.test(file) ? enclosingAt(code, file, no).find((p) => p.recvVar === recv)?.recvType : null;
        const typed = goRecv ? cands.filter((c) => c.recvType === goRecv) : [];
        if (cls.length) cands = cls; else if (mod.length) cands = mod; else if (typed.length) cands = typed; else continue;
      } else if (!here.length) {
        // A bare call to a name defined in another file: the file imports it, or (Go, Java, Kotlin,
        // C#, Scala) it lives in the same package folder.
        const pkg = /\.(go|java|kt|kts|cs|scala|groovy)$/i.test(file) ? cands.filter((c) => path.dirname(c.file) === path.dirname(file)) : [];
        const imported = cands.filter((c) => imports(lines, name, c.file));
        if (imported.length) cands = imported.filter((c) => !c.member || !SCRIPTY.test(c.file));
        else if (pkg.length) cands = pkg;
        else continue;
      } else if (!own) continue;
      if (!isNew && !/\.py$/i.test(file)) cands = cands.filter((c) => !c.ctorOf); // JS/TS: a class is constructed with new
      if (!cands.length || cands.length > 4) continue;
      const text = lines.slice(no - 1, no + 39).join('\n');
      const open = line.indexOf('(', m.index + name.length);
      const call = callArgs(text, open, file);
      if (!call || call.spread) continue;
      const why = cands.map((c) => misfit(c.sig, call));
      // Languages with overloads and inheritance: a bare call may reach a same-named method of a
      // parent class elsewhere; if any definition of the name fits, the call is not judged.
      if (why.every(Boolean) && OVERLOADS.test(file) && (own || recv === null) && by.get(name).some((c) => !misfit(c.sig, call))) continue;
      if (why.every(Boolean)) {
        const byFile = new Map();
        for (const c of cands) byFile.set(c.file, (byFile.get(c.file) || 0) + 1);
        const known = (f) => allSymbols(code).filter((x) => x.file === f && x.name === name && CALLABLE.has(x.kind)).length;
        if ([...byFile.keys()].some((f) => { let t = ''; try { t = fs.readFileSync(path.join(root, f), 'utf8'); } catch { /* gone */ } return defLikeLines(t, name) > known(f); })) continue;
      }
      if (why.every(Boolean)) out.push({ file, line: no, name, why: why[0], target: cands[0], recv, code: line.trim().slice(0, 140) });
    }
  }
  return out;
}

// Lines that call `name(` anywhere in the repo: { file: [line numbers] }.
function grepCalls(brain, name) {
  const res = brain.git(['grep', '-n', '-I', '--untracked', '-E', `(^|[^A-Za-z0-9_$])${name.replace(/\$/g, '\\$')}\\(`]) || '';
  const out = new Map();
  for (const l of res.split('\n').filter(Boolean)) {
    const m = l.match(/^(.*?):(\d+):/);
    if (!m || !CODE_EXT.test(m[1]) || NOT_CODE.test(m[1])) continue;
    if (!out.has(m[1])) out.set(m[1], []);
    out.get(m[1]).push(Number(m[2]));
  }
  return out;
}

export function review(brain, { base, limit = 25 } = {}) {
  const b = resolveBase(brain, base);
  const files = changedFiles(brain, b.sha);
  const code = loadCodeIndex(brain);
  const idx = loadIndex(brain);
  const changed = [], breaks = [], texts = new Map(), newEnv = [];
  const read = (f) => { if (!texts.has(f)) { let t = null; try { t = fs.readFileSync(path.join(brain.root, f), 'utf8'); } catch { /* deleted */ } texts.set(f, t); } return texts.get(f); };
  const removedNames = new Set(), removedDefs = new Map(), sigChanged = new Set(), oldBodies = new Map();
  for (const c of files) {
    const now = read(c.file), was = c.old ? brain.git(['show', `${b.sha}:${c.old}`]) : null;
    const before = was != null ? scanText(was, c.old) : [], after = now != null ? scanText(now, c.file) : [];
    const sb = new Map(), sa = new Map(), s1 = new Map(), s2 = new Map();
    for (const s of before) if (s.kind !== 'file') sb.set(keyOf(s, s1), s);
    for (const s of after) if (s.kind !== 'file') sa.set(keyOf(s, s2), s);
    const touched = now != null ? touchedLines(brain, b.sha, c.file, c.old == null, now) : new Set();
    // Environment variables this change starts reading with no default (checked against the boot path below).
    if (now != null) {
      const nl = now.split('\n'), ol = was != null ? was.split('\n') : [];
      const had = new Set([...envReads(ol), ...settingsEnv(ol, before)].map((v) => v.name));
      for (const v of [...envReads(nl), ...settingsEnv(nl, after)].filter((x) => x.required && touched.has(x.line) && !had.has(x.name))) newEnv.push({ ...v, file: c.file });
    }
    for (const [k, s] of sa) {
      const o = sb.get(k);
      if (!o) { if ([...touched].some((l) => l >= s.line && l <= s.end)) changed.push({ mark: '+', file: c.file, s }); continue; }
      oldBodies.set(`${c.file}\0${s.name}`, bodyOf(was, o));
      if (o.hash === s.hash) continue;
      const sig = o.sig && s.sig && o.sig.text.replace(/\s+/g, '') !== s.sig.text.replace(/\s+/g, '');
      if (sig) sigChanged.add(s.name);
      changed.push({ mark: '~', file: c.file, s, was: sig ? o : null });
    }
    for (const [k, o] of sb) if (!sa.has(k)) {
      changed.push({ mark: '-', file: c.file, s: o });
      if (o.kind !== 'function' && o.kind !== 'method') continue;
      removedNames.add(o.name);
      const method = o.kind === 'method' || /\.py$/i.test(c.file) && /^\s/.test(was.split('\n')[o.line - 1] || '');
      (removedDefs.get(o.name) || removedDefs.set(o.name, []).get(o.name)).push({ file: c.file, method });
    }
    if (now != null) breaks.push(...checkCalls(brain.root, code, c.file, now.split('\n'), [...touched].sort((x, y) => x - y), after));
  }
  // Callers elsewhere of what changed shape or went away.
  const callers = new Map();
  const by = callables(code);
  for (const name of new Set([...sigChanged, ...removedNames, ...changed.filter((x) => x.mark === '~').map((x) => x.s.name)])) {
    if (KEYWORDS.has(name) || name.length < 3) continue;
    const hits = grepCalls(brain, name);
    const list = [];
    for (const [file, nos] of hits) {
      const lines = (read(file) || '').split('\n');
      const defs = scanText(read(file) || '', file).filter((s) => s.name === name);
      const calls = nos.filter((no) => !defs.some((d) => d.line === no));
      list.push(...calls.map((no) => `${file}:${no}`));
      if (sigChanged.has(name)) for (const x of checkCalls(brain.root, code, file, lines, calls, defs)) if (x.name === name && !breaks.some((y) => y.file === x.file && y.line === x.line)) breaks.push(x);
      const gone = removedDefs.get(name);
      if (gone && !by.has(name) && !BUILTINS.has(name) && !allSymbols(code).some((x) => x.name === name)) for (const no of calls) {
        const line = lines[no - 1] || '';
        if (/^\s*(?:\/\/|#|\*)/.test(line) || multilineStrings(lines, file).has(no)) continue;
        const at = stripStrings(line).search(new RegExp(`(?<![\\w$])${name.replace(/\$/g, '\\$')}\\(`));
        if (at < 0) continue;
        const dotted = /(?:\?\.|\.|::|->)\s*$/.test(line.slice(0, at));
        const recv = dotted ? line.slice(0, at).match(/([A-Za-z_$][\w$]*)\s*(?:\?\.|\.|::|->)\s*$/)?.[1] : null;
        // A bare call reaches a removed function only from its own file or through an import; a
        // method only through a receiver, and an unknown receiver only by a distinctive name.
        if (!dotted && !gone.some((g) => !g.method && (g.file === file || imports(lines, name, g.file)))) continue;
        if (dotted && !['self', 'this', 'cls'].includes(recv) && !distinctive(name)) continue;
        // Still there as a value (should_x: None = None, onSave = null): a method turned into a
        // hook or attribute, which callers guard; not a call to nothing.
        if (gone.some((g) => new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$')}\\s*(?::[^=\\n]*)?=(?!=)`).test(read(g.file) || ''))) continue;
        breaks.push({ file, line: no, name, why: 'this change removed it and nothing else defines it', code: line.trim().slice(0, 140) });
      }
    }
    callers.set(name, list);
  }
  // Notes on touched code: facts whose change touches what they say; the neurons that own it.
  const touchedSyms = new Set(changed.map((x) => `${x.file}\0${x.s.name}`));
  const facts = [];
  let drift = 0;
  for (const n of brain.loadNodes().values()) {
    if (!isLive(n)) continue;
    for (const raw of n.facts || []) {
      const f = parseFact(raw);
      for (const a of f.anchors) {
        const st = anchorState(brain, code, n, a);
        const sym = st.sym;
        const gone = st.state === 'gone' && changed.some((x) => x.mark === '-' && (x.s.name === a.name.split(/[.:]/).pop()));
        if (!gone && !(sym && touchedSyms.has(`${sym.file}\0${sym.name}`))) continue;
        if (gone) { facts.push({ id: n.id, text: f.text, why: `${a.name} was removed` }); break; }
        const old = oldBodies.get(`${sym.file}\0${sym.name}`);
        const now = (read(sym.file) || '').split('\n').slice(sym.line - 1, sym.end).join('\n');
        const t = factTouch(f.text, old ?? null, now, f.anchors.flatMap((x) => [x.name, x.written, x.name.split(/[.:]/).pop()]));
        if (t.verdict === 'drift') { drift++; continue; }
        facts.push({ id: n.id, text: f.text, why: `${a.name}: ${t.why}`, at: `${sym.file}:${sym.line}` });
        break;
      }
    }
  }
  const owners = new Map();
  for (const c of files) for (const id of ownersOf(idx, c.file)) owners.set(id, (owners.get(id) || 0) + 1);
  const rules = new Set();
  for (const id of owners.keys()) for (const s of idx.synapses) {
    const other = s.from === id ? s.to : s.to === id ? s.from : null;
    if (other && idx.nodes[other]?.kind === 'concept' && !['obsolete', 'archived'].includes(idx.nodes[other].lifecycle)) rules.add(other);
  }
  // The startup path: what runs when the service boots. A change there, a break there, or a new
  // required env var read there can stop it from starting, so those come first.
  let boot = null;
  try { boot = bootMap(brain); } catch { /* the boot map is a help, never a blocker */ }
  const onBoot = (file, name) => Boolean(boot && (boot.keys.has(`${file}\0${name}`) || boot.entries.some((e) => e.file === file && e.line === 1)));
  for (const x of changed) x.boot = onBoot(x.file, x.s.name);
  for (const x of breaks) {
    const around = allSymbols(code).filter((s) => s.file === x.file && s.kind !== 'file' && s.kind !== 'class' && s.line <= x.line && s.end >= x.line);
    // On the path: inside a definition the startup chain reaches, or in a loaded module's top-level code.
    x.boot = Boolean(boot && (around.some((s) => boot.keys.has(`${s.file}\0${s.name}`)) || !around.length && boot.modules.includes(x.file)));
  }
  breaks.sort((p, q) => Number(Boolean(q.boot)) - Number(Boolean(p.boot)));
  const startupFiles = (brain.git(['diff', '--name-only', b.sha]) || '').split('\n').concat((brain.git(['ls-files', '--others', '--exclude-standard']) || '').split('\n'))
    .filter((f) => f && /(^|\/)(Dockerfile[^/]*|[^/]*\.dockerfile|Procfile|(docker-)?compose[\w.-]*\.ya?ml|\.env\.example|package\.json)$/i.test(f) && !f.includes('node_modules'));
  const bootEnv = newEnv.filter((v) => boot && (boot.files.has(v.file)));
  return { base: b, files, changed, breaks, callers, facts, drift, owners: [...owners.keys()], rules: [...rules], idx, limit, boot, startupFiles: [...new Set(startupFiles)], bootEnv };
}

export function formatCodeReview(r) {
  const out = [`review against ${r.base.sha.slice(0, 10)} (${r.base.label}): ${r.files.length} code file(s), ${r.changed.length} definition(s) changed`];
  if (!r.files.length) { out.push('Nothing changed in code files against that base. Pass --base <ref> to compare with another commit.'); return out.join('\n'); }
  const bootChanged = r.changed.filter((x) => x.boot);
  if (r.breaks.some((x) => x.boot) || bootChanged.length || r.bootEnv?.length || r.startupFiles?.length) {
    out.push('', 'STARTUP PATH: this change touches what runs when the service boots (`boot` shows the whole chain)');
    for (const x of r.breaks.filter((y) => y.boot)) out.push(`  BREAK ${x.file}:${x.line} ${x.name}(): ${x.why}: the service may not start`);
    for (const v of r.bootEnv || []) out.push(`  NEW REQUIRED ENV ${v.name} at ${v.file}:${v.line}: read with no default, so a deploy without it fails at start`);
    if (bootChanged.length) out.push(`  changed on the startup chain: ${bootChanged.slice(0, 8).map((x) => `${x.s.name} (${x.file}:${x.s.line})`).join(', ')}${bootChanged.length > 8 ? ', ...' : ''}`);
    if (r.startupFiles?.length) out.push(`  startup config changed: ${r.startupFiles.join(', ')}`);
  }
  if (r.breaks.length) {
    out.push('', `CALLS THAT NO LONGER FIT (${r.breaks.length}): check each one first`);
    for (const x of r.breaks.slice(0, 20)) out.push(`  ${x.file}:${x.line} ${x.name}(): ${x.why}${x.target ? `; defined ${x.target.file}:${x.target.line} ${x.target.name}${sigText(x.target)}` : ''}${x.boot ? '  [startup path]' : ''}\n      ${x.code}`);
  } else out.push('', 'Calls: every call into changed code that could be read fits its signature.');
  out.push('', 'CHANGED (+ added, ~ changed, - removed; callers elsewhere)');
  const order = { '-': 0, '~': 1, '+': 2 };
  const rows = [...r.changed].sort((a, b) => order[a.mark] - order[b.mark] || Number(Boolean(b.was)) - Number(Boolean(a.was)));
  for (const x of rows.slice(0, r.limit)) {
    const c = r.callers.get(x.s.name) || [];
    const sig = x.was ? `  signature ${sigText(x.was)} -> ${sigText(x.s)}` : '';
    out.push(`  ${x.mark} ${x.file}:${x.s.line} ${x.s.name} (${x.s.kind})${sig}${c.length ? `  callers ${c.length}: ${c.slice(0, 3).join(', ')}${c.length > 3 ? ', ...' : ''}` : ''}`);
  }
  if (rows.length > r.limit) out.push(`  ... ${rows.length - r.limit} more (--limit N)`);
  if (r.facts.length || r.drift) {
    out.push('', `NOTES ON TOUCHED CODE${r.drift ? ` (${r.drift} more fact(s) sit on changed code but the change is elsewhere: left out)` : ''}`);
    for (const f of r.facts.slice(0, 8)) out.push(`  ${f.id}: "${f.text}"  -> ${f.why}${f.at ? ` at ${f.at}` : ''}`);
  }
  if (r.owners.length) out.push('', `Owners: ${r.owners.slice(0, 6).join(', ')}${r.rules.length ? `   Rules: ${r.rules.slice(0, 5).join(', ')} (read <id> for one you need)` : ''}`);
  return out.join('\n');
}

export function reviewJson(r) {
  return { base: r.base, files: r.files.map((f) => f.file), breaks: r.breaks.map(({ target, ...x }) => ({ ...x, target: target && { file: target.file, line: target.line, name: target.name, sig: target.sig?.text } })),
    changed: r.changed.map((x) => ({ mark: x.mark, file: x.file, line: x.s.line, name: x.s.name, kind: x.s.kind, was: x.was?.sig?.text, sig: x.s.sig?.text, callers: r.callers.get(x.s.name) || [] })),
    facts: r.facts, drift: r.drift, owners: r.owners, rules: r.rules,
    startup: { changed: r.changed.filter((x) => x.boot).map((x) => `${x.file}:${x.s.line} ${x.s.name}`), env: r.bootEnv, config: r.startupFiles } };
}
