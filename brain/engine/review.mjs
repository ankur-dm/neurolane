// A code review in one call: what a diff changed, what calls it, and which calls no longer fit.
// Plain agents grep for callers of each changed function and still miss a caller left passing the
// old arguments (a real-world benchmark's one regression no agent caught). This reads the diff
// against a base commit, compares each changed file's definitions before and after (body, signature,
// removed), finds every call site in the repo, and checks each call's arguments against the
// signature it calls now. Then the notes on touched code: facts whose change touches what they
// say, and the neurons and rules that own the files. Regex-level like the code index: it calls a
// misfit a break only when it can read both the call and the signature. What it could not judge it
// lists as not checked, with why, so an empty list of breaks is never read as an all-clear.
import fs from 'node:fs';
import path from 'node:path';
import { UserError, isLive } from './store.mjs';
import { loadIndex } from './graph.mjs';
import { loadCodeIndex, allSymbols, ownersOf, scanText, callArgs, misfit, stripStrings, imports, importStatements, multilineStrings, CODE_EXT } from './codeindex.mjs';
import { parseFact, anchorState, factTouch } from './ask.mjs';
import { bootMap, envReads, settingsEnv } from './boot.mjs';
import { startupChange } from './launch.mjs';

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
const LANGS = [/\.py$/i, /\.(m?[jt]sx?|cjs|mts|cts|vue|svelte|astro)$/i, /\.go$/i, /\.(java|kt|kts|scala|groovy)$/i, /\.cs$/i, /\.rb$/i, /\.php$/i, /\.swift$/i, /\.dart$/i, /\.rs$/i, /\.(c|cc|cpp|h|hpp)$/i];
const langOf = (f) => LANGS.findIndex((re) => re.test(f));
export const TESTY = (f) => /(^|\/)(test|tests|spec|__tests__|testing)\/|[._-](test|spec)\.\w+$|Tests?\.\w+$|(^|\/)test_[^/]*\.py$/.test(f);
// The definitions around a line of a file.
const enclosingAt = (code, file, no) => allSymbols(code).filter((p) => p.file === file && p.kind !== 'file' && p.line <= no && p.end >= no);
// The functions a nested one sits in.
const enclosing = (code, c) => allSymbols(code).filter((p) => p.file === c.file && p !== c && p.kind !== 'class' && p.kind !== 'file' && p.line < c.line && p.end >= c.end);
const OVERLOADS = /\.(java|kt|kts|cs|scala|groovy|swift|dart|cpp|cc|hpp|h)$/i;
const BARE_TOP = /\.(py|m?[jt]sx?|cjs|mts|cts|go|vue|svelte|astro)$/i;
// A definition the index may have missed (an overload behind an annotation, a generic method):
// lines in the file shaped like a definition of this name. More of them than the index found means
// a misfit can't be trusted.
// Words that can stand before a call where a type would stand before a definition.
const NOT_A_TYPE = '(?:return|new|else|await|throw|if|elif|while|for|until|unless|when|case|in|is|as|not|and|or|yield|assert|del|raise|with|do|go|defer|select|switch|match|lambda|print|echo|delete|goto|using|co_await|co_return|try|then)';
function defLikeLines(text, name, file) {
  const n = name.replace(/\$/g, '\\$');
  const re = new RegExp(`(?:\\b(?:fun|func|def|function|fn)\\s+(?:<[^>]*>\\s*)?(?:\\([^)]*\\)\\s*)?(?:[\\w.]+\\.)?${n}\\s*[(<]|^\\s*(?:@\\w+(?:\\([^)]*\\))?\\s+)*(?:(?:public|private|protected|internal|static|final|synchronized|abstract|override|open|virtual|async|default|native)\\s+)*(?:<[^>]*>\\s*)?(?!${NOT_A_TYPE}\\b)[\\w$<>\\[\\],.?]+\\s+${n}\\s*\\()`, 'gm');
  // Without types in front of names (Python, JavaScript, Go, Ruby) only the keyword form defines:
  // "if connect(cfg):" is a call.
  const plain = new RegExp(`\\b(?:fun|func|def|function|fn)\\s+(?:<[^>]*>\\s*)?(?:\\([^)]*\\)\\s*)?(?:[\\w.]+\\.)?${n}\\s*[(<]`, 'g');
  return (text.match(OVERLOADS.test(file) ? re : plain) || []).length;
}
const SCRIPTY = /\.(py|m?[jt]sx?|cjs|mts|cts|vue|svelte|astro)$/i;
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
  for (const main of brain.mainRefs()) {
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
  const mine = out.filter((x) => !NOT_CODE.test(x.file));
  const isCode = (x) => CODE_EXT.test(x.file) && !/\.(ya?ml|properties|toml)$/i.test(x.file);
  return { files: mine.filter(isCode), others: mine.filter((x) => !isCode(x) && !/^brain\/(?!boot\.yaml)/.test(x.file)) };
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
export function callables(code) {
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
// `skip(name, line, reason, hint)` hears of each call it could not judge.
// Why arguments given by position now land on other parameters, though their number still fits:
// a parameter was put in front, or two swapped. A plain rename moves nothing. '' when none moved.
function moved(was, now, call) {
  if (!was || !now || call.pos === 0) return '';
  for (let i = 0; i < Math.min(call.pos, was.names.length, now.names.length); i++) {
    const a = was.names[i], b = now.names[i];
    if (a !== b && (now.names.includes(a) || was.names.includes(b))) return `argument ${i + 1} was ${a}, now lands on ${b}`;
  }
  return '';
}

// `loose`: also judge x.name(...) on a receiver of unknown type when the repo defines that method
// name exactly once and the name is distinctive (self-attack has no diff to narrow the calls down).
export function checkCalls(root, code, file, lines, lineNos, defsHere, skip = () => {}, wasSig = () => null, { loose = false } = {}) {
  const by = callables(code), out = [], inString = multilineStrings(lines, file);
  for (const no of lineNos) {
    const line = lines[no - 1];
    if (line == null || line.length > 600 || /^\s*(?:\/\/|#|\*|\/\*|--)/.test(line)) continue;
    // Found on a copy with string contents blanked: a call written inside a string is no call.
    if (inString.has(no)) continue;
    // (Python f-strings and JS template literals hold code in their braces: those stay visible.)
    const masked = /\.py$/i.test(file) ? line.replace(/([A-Za-z]{0,2})("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g, (all, pre, q) => pre + q[0] + (/f/i.test(pre) ? q.slice(1, -1).replace(/(^|\})([^{}]*)(?=\{|$)/g, (t, br, x) => br + '_'.repeat(x.length)) : '_'.repeat(Math.max(0, q.length - 2))) + q[0]) : stripStrings(line);
    for (const m of masked.matchAll(/(?<![\w$])([A-Za-z_$][\w$]*)\(/g)) {
      const name = m[1];
      if (KEYWORDS.has(name) || !by.has(name)) continue;
      if (defsHere.some((d) => d.line === no && d.name === name)) continue; // its definition, not a call
      const before = line.slice(0, m.index);
      if (/\b(?:def|function|fun|func|fn)\s+$/.test(before)) continue;
      if (/#$/.test(before)) continue; // this.#name(): a JS private method, not the function of that name
      const dotted = /(?:\?\.|\.|::|->)\s*$/.test(before);
      const recv = dotted ? (before.match(/([A-Za-z_$][\w$]*)\s*(?:\?\.|\.|::|->)\s*$/)?.[1] || '') : null;
      // A local of the same name (let stop = start(...), a parameter) hides the function.
      if (recv === null && lines.slice(Math.max(0, no - 80), no - 1).some((x) => /^\s/.test(x) && new RegExp(`(?:\\b(?:let|const|var|val)\\s+|^\\s+)${name.replace(/\$/g, '\\$')}\\s*(?::[^=]+)?(?:=(?![=>])|:=)(?!\\s*(?:async\\s*)?(?:function\\b|\\([^)]*\\)\\s*(?::[^=]+)?=>))`).test(x)) && !defsHere.some((d) => d.name === name && d.line >= no - 80 && d.line < no)) { skip(name, no, 'a local variable has that name', '', line.trim().slice(0, 140)); continue; }
      const isNew = /\bnew\s+$/.test(before);
      const own = recv === null || ['self', 'this', 'super'].includes(recv) || recv === 'cls' && /\.py$/i.test(file); // elsewhere cls is a variable
      const all = by.get(name).filter((c) => TESTY(file) || !TESTY(c.file));
      // What the call looks like against every definition of the name: the hint for one we can't pin down.
      const pass = (reason) => {
        const at = line.indexOf('(', m.index + name.length), c = callArgs(lines.slice(no - 1, no + 39).join('\n'), at, file);
        const why = c && all.length ? all.map((d) => misfit(d.sig, c)) : [];
        skip(name, no, reason, why.length && why.every(Boolean) ? why[0] : '', line.trim().slice(0, 140));
      };
      // A call reaches definitions in its own language: a Python User() is not a TSX component.
      let cands = by.get(name).filter((c) => !LOOSE.test(c.file) && langOf(c.file) === langOf(file));
      if (!cands.length) { pass('plain JavaScript accepts any number of arguments'); continue; }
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
      // `from lib import name` in this file, then a call before this file defines its own `name`:
      // the call reaches the imported one.
      const importedHere = recv === null && importStatements(lines).some((st) => new RegExp(`\\bimport\\b[^\\n]*(?<![\\w.])${name.replace(/\$/g, '\\$')}(?![\\w$])(?!\\s+as\\b)`).test(st) && !/^\s*(?:export\s+)?(?:def|function|class)\b/.test(st));
      if (importedHere && here.length && here.every((d) => d.line > no)) { pass('the name is imported from elsewhere where it is called'); continue; }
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
        const only = by.get(name).filter((c) => !TESTY(c.file));
        const distinctive = name.length >= 6 && /_|[a-z][A-Z]/.test(name) && !/^(get|set|to|is|has|on|as)_?[a-z]+$/i.test(name);
        if (cls.length) cands = cls; else if (mod.length) cands = mod; else if (typed.length) cands = typed;
        else if (loose && distinctive && only.length === 1 && only[0].member && cands.length === 1 && only[0].file !== file && !/^[A-Z]/.test(recv || '') && !new RegExp(`[.\\w)\\]]\\s*\\.\\s*${recv}\\s*(?:\\?\\.|\\.)\\s*$`).test(before)) { cands = only; cands.loose = true; }
        else { pass(`the type of ${recv || 'the receiver'} is not known here`); continue; }
      } else if (!here.length) {
        // A bare call to a name defined in another file: the file imports it, or (Go, Java, Kotlin,
        // C#, Scala) it lives in the same package folder.
        const pkg = /\.(go|java|kt|kts|cs|scala|groovy)$/i.test(file) ? cands.filter((c) => path.dirname(c.file) === path.dirname(file)) : [];
        const imported = cands.filter((c) => imports(lines, name, c.file));
        if (imported.length) cands = imported.filter((c) => !c.member || !SCRIPTY.test(c.file));
        else if (pkg.length) cands = pkg;
        else { pass('no import here ties it to that definition'); continue; }
      } else if (!own) { pass('the receiver is not known'); continue; }
      if (!isNew && !/\.py$/i.test(file)) cands = cands.filter((c) => !c.ctorOf); // JS/TS: a class is constructed with new
      if (!cands.length) continue;
      if (cands.length > 4) { pass(`${cands.length} definitions share the name`); continue; }
      const text = lines.slice(no - 1, no + 39).join('\n');
      const open = line.indexOf('(', m.index + name.length);
      const call = callArgs(text, open, file);
      if (!call) { pass('its arguments could not be read'); continue; }
      if (call.spread) { pass('it spreads its arguments'); continue; }
      if (call.passes && cands.some((c) => misfit(c.sig, { ...call, passes: false }))) { pass('it passes on another call\'s results'); continue; }
      // Python: Class.method(obj, ...) passes the receiver itself.
      const unbound = /\.py$/i.test(file) && isClass(recv) && call.pos > 0 ? { ...call, pos: call.pos - 1 } : null;
      const why = cands.map((c) => (unbound && c.member && !misfit(c.sig, unbound) ? '' : misfit(c.sig, call)));
      // Languages with overloads and inheritance: a bare call may reach a same-named method of a
      // parent class elsewhere; if any definition of the name fits, the call is not judged.
      if (why.every(Boolean) && OVERLOADS.test(file) && (own || recv === null) && by.get(name).some((c) => !misfit(c.sig, call))) { pass('another definition of the name fits'); continue; }
      if (why.every(Boolean)) {
        const byFile = new Map();
        for (const c of cands) byFile.set(c.file, (byFile.get(c.file) || 0) + 1);
        const known = (f) => allSymbols(code).filter((x) => x.file === f && x.name === name && CALLABLE.has(x.kind)).length;
        if ([...byFile.keys()].some((f) => { let t = ''; try { t = fs.readFileSync(path.join(root, f), 'utf8'); } catch { /* gone */ } return defLikeLines(t, name, f) > known(f); })) { pass('that file seems to hold another definition of it'); continue; }
      }
      if (!why.every(Boolean)) { const m = cands.length === 1 && moved(wasSig(cands[0], no), cands[0].sig, call); if (m) skip(name, no, 'the number of arguments fits, but parameters moved', m, line.trim().slice(0, 140)); }
      if (why.every(Boolean)) out.push({ file, line: no, name, why: why[0], target: cands[0], recv, code: line.trim().slice(0, 140), loose: Boolean(cands.loose) });
    }
  }
  return out;
}

// Lines that call one of these names anywhere in the indexed code: { name: { file: [line numbers] } }.
// One read of each file for all names (a git grep per name took most of the time on a big diff).
function findCalls(code, names, read) {
  const out = new Map([...names].map((n) => [n, new Map()]));
  for (const file of Object.keys(code.files)) {
    if (/\.(ya?ml|properties|toml)$/i.test(file)) continue;
    (read(file) || '').split('\n').forEach((l, i) => {
      if (l.length > 2000 || !l.includes('(')) return;
      for (const m of l.matchAll(/(?<![\w$])([A-Za-z_$][\w$]*[?!]?)\(/g)) {
        const by = out.get(m[1]);
        if (!by) continue;
        const nos = by.get(file) || by.set(file, []).get(file);
        if (nos[nos.length - 1] !== i + 1) nos.push(i + 1);
      }
    });
  }
  return out;
}

export function review(brain, { base, limit = 25 } = {}) {
  const b = resolveBase(brain, base);
  const { files, others } = changedFiles(brain, b.sha);
  const code = loadCodeIndex(brain);
  const idx = loadIndex(brain);
  const changed = [], breaks = [], texts = new Map(), newEnv = [];
  const read = (f) => { if (!texts.has(f)) { let t = null; try { t = fs.readFileSync(path.join(brain.root, f), 'utf8'); } catch { /* deleted */ } texts.set(f, t); } return texts.get(f); };
  // Calls into changed or touched code that no rule above could judge.
  const unchecked = [];
  let checkedCalls = 0;
  const skipper = (file) => (name, line, why, hint, src) => { if (!unchecked.some((u) => u.file === file && u.line === line && u.name === name)) unchecked.push({ file, line, name, why, hint, code: src }); };
  const touchedIn = new Map(), sigBefore = new Map(); // changed lines by file; signatures before the change
  const removedNames = new Set(), removedDefs = new Map(), sigChanged = new Set(), oldBodies = new Map();
  for (const c of files) {
    const now = read(c.file), was = c.old ? brain.git(['show', `${b.sha}:${c.old}`]) : null;
    const before = was != null ? scanText(was, c.old) : [], after = now != null ? scanText(now, c.file) : [];
    const sb = new Map(), sa = new Map(), s1 = new Map(), s2 = new Map();
    for (const s of before) if (s.kind !== 'file') sb.set(keyOf(s, s1), s);
    for (const s of after) if (s.kind !== 'file') sa.set(keyOf(s, s2), s);
    const touched = now != null ? touchedLines(brain, b.sha, c.file, c.old == null, now) : new Set();
    touchedIn.set(c.file, touched);
    // Environment variables this change starts reading with no default (checked against the boot path below).
    if (now != null) {
      const nl = now.split('\n'), ol = was != null ? was.split('\n') : [];
      const had = new Set([...envReads(ol), ...settingsEnv(ol, before)].map((v) => v.name));
      for (const v of [...envReads(nl), ...settingsEnv(nl, after)].filter((x) => (x.required || x.bare) && touched.has(x.line) && !had.has(x.name))) newEnv.push({ ...v, file: c.file });
    }
    for (const [k, s] of sa) {
      const o = sb.get(k);
      if (!o) { if ([...touched].some((l) => l >= s.line && l <= s.end)) changed.push({ mark: '+', file: c.file, s }); continue; }
      oldBodies.set(`${c.file}\0${s.name}`, bodyOf(was, o));
      if (o.hash === s.hash) continue;
      const sig = o.sig && s.sig && o.sig.text.replace(/\s+/g, '') !== s.sig.text.replace(/\s+/g, '');
      if (sig) { sigChanged.add(s.name); sigBefore.set(`${c.file}\0${s.name}`, o.sig); }
      changed.push({ mark: '~', file: c.file, s, was: sig ? o : null });
    }
    for (const [k, o] of sb) if (!sa.has(k)) {
      changed.push({ mark: '-', file: c.file, s: o });
      if (o.kind !== 'function' && o.kind !== 'method') continue;
      removedNames.add(o.name);
      const method = o.kind === 'method' || /\.py$/i.test(c.file) && /^\s/.test(was.split('\n')[o.line - 1] || '');
      (removedDefs.get(o.name) || removedDefs.set(o.name, []).get(o.name)).push({ file: c.file, method });
    }
    if (now != null) breaks.push(...checkCalls(brain.root, code, c.file, now.split('\n'), [...touched].sort((x, y) => x - y), after, skipper(c.file)));
  }
  // Callers elsewhere of what changed shape or went away.
  const callers = new Map();
  const by = callables(code);
  const wanted = [...new Set([...sigChanged, ...removedNames, ...changed.filter((x) => x.mark === '~').map((x) => x.s.name)])].filter((n) => !KEYWORDS.has(n) && (n.length >= 3 || sigChanged.has(n)));
  const callsOf = findCalls(code, wanted, read);
  for (const name of wanted) {
    const hits = callsOf.get(name);
    const list = [];
    for (const [file, nos] of hits) {
      const lines = (read(file) || '').split('\n');
      const defs = code.files[file].syms.filter((s) => s.name === name);
      const calls = nos.filter((no) => !defs.some((d) => d.line === no));
      list.push(...calls.map((no) => `${file}:${no}`));
      if (sigChanged.has(name)) checkedCalls += calls.length;
      if (sigChanged.has(name)) for (const x of checkCalls(brain.root, code, file, lines, calls, defs, skipper(file), (d, no) => (touchedIn.get(file)?.has(no) ? null : sigBefore.get(`${d.file}\0${d.name}`)))) if (x.name === name && !breaks.some((y) => y.file === x.file && y.line === x.line)) breaks.push(x);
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
        // A class this repo doesn't define, imported from a library: its member, not the removed one.
        if (dotted && /^[A-Z]/.test(recv || '') && !classNames(code).has(recv) && imports(lines, recv)) continue;
        // Still there as a value (should_x: None = None, onSave = null): a method turned into a
        // hook or attribute, which callers guard; not a call to nothing.
        if (gone.some((g) => new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$')}\\s*(?::[^=\\n]*)?=(?!=)`).test(read(g.file) || ''))) continue;
        breaks.push({ file, line: no, name, why: 'this change removed it and nothing else defines it', code: line.trim().slice(0, 140) });
      }
    }
    callers.set(name, list);
  }
  // Of the calls not judged, those to a function whose parameters this change altered come first,
  // the ones that look wrong before the rest; the others (a touched line calling something that
  // did not change) are only counted.
  const oldSigs = new Map();
  for (const x of changed) if (x.was) oldSigs.set(x.s.name, x.was.sig);
  const toCheck = unchecked.filter((u) => sigChanged.has(u.name) && !breaks.some((x) => x.file === u.file && x.line === u.line && x.name === u.name))
    .sort((p, q) => Number(Boolean(q.hint)) - Number(Boolean(p.hint)) || Number(TESTY(p.file)) - Number(TESTY(q.file)));
  const otherUnchecked = unchecked.filter((u) => !sigChanged.has(u.name)).length;
  // Notes on touched code: facts whose change touches what they say; the neurons that own it.
  const touchedSyms = new Set(changed.map((x) => `${x.file}\0${x.s.name}`));
  const facts = [], near = [];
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
        if (t.verdict === 'nearby') { if (!near.some((x) => x.text === f.text)) near.push({ id: n.id, text: f.text, why: `${a.name}: ${t.why}`, at: `${sym.file}:${sym.line}` }); continue; }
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
  let boot = null, bootError = '';
  try { boot = bootMap(brain); } catch (e) { bootError = e.message; }
  const onBoot = (file, name) => Boolean(boot && (boot.keys.has(`${file}\0${name}`) || boot.entries.some((e) => e.file === file && e.line === 1)));
  for (const x of changed) x.boot = onBoot(x.file, x.s.name);
  for (const x of breaks) {
    const around = allSymbols(code).filter((s) => s.file === x.file && s.kind !== 'file' && s.kind !== 'class' && s.line <= x.line && s.end >= x.line);
    // On the path: inside a definition the startup chain reaches, or in a loaded module's top-level code.
    x.boot = Boolean(boot && (around.some((s) => boot.keys.has(`${s.file}\0${s.name}`)) || !around.length && boot.modules.includes(x.file)));
  }
  breaks.sort((p, q) => Number(Boolean(q.boot)) - Number(Boolean(p.boot)));
  // Startup files are whatever the boot map read commands from, plus env templates: not a list of names.
  const startup = boot ? startupChange(brain, b.sha, boot, [...files, ...others]) : { files: [], broken: [] };
  const bootEnv = newEnv.filter((v) => boot && (boot.files.has(v.file)));
  const notRead = others.filter((x) => !startup.files.includes(x.file)).map((x) => x.file);
  return { base: b, files, others: notRead, toCheck, otherUnchecked, checkedCalls, near, bootError, startup, changed, breaks, callers, facts, drift, owners: [...owners.keys()], rules: [...rules], idx, limit, boot, startupFiles: startup.files, bootEnv };
}

export function formatCodeReview(r) {
  const out = [`review against ${r.base.sha.slice(0, 10)} (${r.base.label}): ${r.files.length} code file(s), ${r.changed.length} definition(s) changed`];
  const more = (n, how = '') => (n > 0 ? `  ... ${n} more${how}` : null);
  const add = (...x) => out.push(...x.filter((y) => y != null));
  if (!r.files.length && !r.startup.files.length && !r.others.length) { out.push('Nothing changed against that base. Pass --base <ref> to compare with another commit.'); return out.join('\n'); }
  const bootChanged = r.changed.filter((x) => x.boot);
  if (r.breaks.some((x) => x.boot) || bootChanged.length || r.bootEnv?.length || r.startupFiles?.length || r.startup.broken.length) {
    out.push('', 'STARTUP PATH: this change touches what runs when the service boots (`boot` shows the whole chain)');
    for (const x of r.breaks.filter((y) => y.boot)) out.push(`  BREAK ${x.file}:${x.line} ${x.name}(): ${x.why}: the service may not start`);
    for (const x of r.startup.broken) out.push(`  BREAK ${x.file}:${x.line} ${x.name}: ${x.why}: the service may not start\n      ${x.cmd}`);
    for (const v of r.bootEnv || []) out.push(v.required ? `  NEW REQUIRED ENV ${v.name} at ${v.file}:${v.line}: the start fails in a deploy without it` : `  NEW ENV ${v.name} at ${v.file}:${v.line}: read with no default, empty in a deploy without it`);
    for (const m of r.startup.moved || []) out.push(`  start command changed: ${m.file} ${m.name}: ${m.was}  ->  ${m.now || '(removed)'}`);
    if (bootChanged.length) out.push(`  changed on the startup chain: ${bootChanged.slice(0, 8).map((x) => `${x.s.name} (${x.file}:${x.s.line})`).join(', ')}${bootChanged.length > 8 ? `, ${bootChanged.length - 8} more` : ''}`);
    if (r.startupFiles?.length) out.push(`  startup config changed: ${r.startupFiles.join(', ')}`);
  }
  if (r.bootError) out.push('', `Startup path NOT checked: the boot map failed (${r.bootError}).`);
  if (r.breaks.length) {
    out.push('', `CALLS THAT NO LONGER FIT (${r.breaks.length}): check each one first`);
    for (const x of r.breaks.slice(0, Math.max(20, r.limit))) out.push(`  ${x.file}:${x.line} ${x.name}(): ${x.why}${x.target ? `; defined ${x.target.file}:${x.target.line} ${x.target.name}${sigText(x.target)}` : ''}${x.boot ? '  [startup path]' : ''}\n      ${x.code}`);
    add(more(r.breaks.length - Math.max(20, r.limit), ' (--limit N)'));
  }
  // Never an all-clear by silence: what was not judged is counted, and shown where it matters.
  if (r.toCheck.length) {
    const wrong = r.toCheck.filter((u) => u.hint).length;
    out.push('', `CALLS NOT CHECKED (${r.toCheck.length}): they call a name whose parameters changed, and the arguments alone can't settle whether they still work${wrong ? `; ${wrong} look wrong` : ''}. Look at these yourself`);
    for (const u of r.toCheck.slice(0, 12)) out.push(`  ${u.file}:${u.line} ${u.name}(): ${u.hint ? `${u.hint}; ` : ''}${u.why}\n      ${u.code}`);
    add(more(r.toCheck.length - 12, ` (grep ${[...new Set(r.toCheck.slice(12).map((u) => u.name))].slice(0, 5).join(', ')})`));
  }
  if (!r.files.length) out.push('', 'No code file changed.');
  else if (!r.breaks.length) out.push('', `Calls: none found that breaks${r.checkedCalls ? ` (${r.checkedCalls} call(s) into functions whose parameters changed${r.toCheck.length ? `, ${r.toCheck.length} of them not checked, above` : ''})` : ' (no function changed its parameters)'}. This compares arguments only: a change in what a function does or returns is yours to read.`);
  if (r.others.length) out.push('', `CHANGED BUT NOT READ (no code patterns for these): ${r.others.slice(0, 12).join(', ')}${r.others.length > 12 ? `, ${r.others.length - 12} more` : ''}`);
  if (!r.files.length) return out.join('\n');
  out.push('', 'CHANGED (+ added, ~ changed, - removed; callers elsewhere)');
  const order = { '-': 0, '~': 1, '+': 2 };
  const rows = [...r.changed].sort((a, b) => order[a.mark] - order[b.mark] || Number(Boolean(b.was)) - Number(Boolean(a.was)));
  for (const x of rows.slice(0, r.limit)) {
    const c = r.callers.get(x.s.name) || [];
    const sig = x.was ? `  signature ${sigText(x.was)} -> ${sigText(x.s)}` : '';
    out.push(`  ${x.mark} ${x.file}:${x.s.line} ${x.s.name} (${x.s.kind})${sig}${c.length ? `  callers ${c.length}: ${c.slice(0, 3).join(', ')}${c.length > 3 ? ', ...' : ''}` : ''}`);
  }
  if (rows.length > r.limit) out.push(`  ... ${rows.length - r.limit} more (--limit N)`);
  if (r.facts.length) {
    out.push('', 'FACTS THIS CHANGE LIKELY BREAKS');
    for (const f of r.facts.slice(0, 12)) out.push(`  ${f.id}: "${f.text}"  -> ${f.why}${f.at ? ` at ${f.at}` : ''}`);
    add(more(r.facts.length - 12));
  }
  if (r.near.length) {
    out.push('', `FACTS TO CONFIRM (${r.near.length}): the logic they describe changed, nothing ties the change to what they say`);
    for (const f of r.near.slice(0, 5)) out.push(`  ${f.id}: "${f.text}"  -> ${f.why}`);
    add(more(r.near.length - 5, `: ${[...new Set(r.near.slice(5).map((f) => f.id))].slice(0, 6).join(', ')}`));
  }
  if (r.drift) out.push('', `${r.drift} other fact(s) sit on touched code that only gained lines, comments or formatting.`);
  if (r.owners.length) out.push('', `Owners: ${r.owners.slice(0, 6).join(', ')}${r.owners.length > 6 ? `, ${r.owners.length - 6} more` : ''}${r.rules.length ? `   Rules: ${r.rules.slice(0, 5).join(', ')}${r.rules.length > 5 ? `, ${r.rules.length - 5} more` : ''} (read <id> for one you need)` : ''}`);
  return out.join('\n');
}

export function reviewJson(r) {
  return { base: r.base, files: r.files.map((f) => f.file), breaks: r.breaks.map(({ target, ...x }) => ({ ...x, target: target && { file: target.file, line: target.line, name: target.name, sig: target.sig?.text } })),
    changed: r.changed.map((x) => ({ mark: x.mark, file: x.file, line: x.s.line, name: x.s.name, kind: x.s.kind, was: x.was?.sig?.text, sig: x.s.sig?.text, callers: r.callers.get(x.s.name) || [] })),
    not_checked: r.toCheck, other_calls_not_checked: r.otherUnchecked, not_read: r.others, facts: r.facts, facts_to_confirm: r.near, drift: r.drift, owners: r.owners, rules: r.rules,
    startup: { changed: r.changed.filter((x) => x.boot).map((x) => `${x.file}:${x.s.line} ${x.s.name}`), broken: r.startup.broken, env: r.bootEnv, config: r.startupFiles, error: r.bootError || undefined } };
}
