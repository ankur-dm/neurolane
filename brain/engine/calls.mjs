// Real links between the code's functions: which definition a call reaches, worked out from the
// file's imports, the class it sits in and the types it names, not from the name alone. Every link
// says how it was found: "exact" (an import, the same file, self, or a known type leads there) or
// "name" (the only definition of that name in the repo, so probably right). A call that fits
// neither is left out: no link is better than a wrong one.
// Read by `ask` and `learn`, and after an edit when the repo has rules to follow along links; never by
// the prompt hook. brain/.index/calls.json keeps what each file says
// (keyed by the file's hash) and the links, worked out again when any code changed.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hash } from './store.mjs';
import { indexDir, allSymbols } from './codeindex.mjs';

const FORMAT = hash(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8'));
const LANGS = [['js', /\.(m?[jt]sx?|cjs)$/i], ['py', /\.py$/i], ['jvm', /\.(java|kts?|scala|groovy)$/i], ['go', /\.go$/i], ['dart', /\.dart$/i],
  ['rs', /\.rs$/i], ['cs', /\.cs$/i], ['swift', /\.swift$/i], ['rb', /\.rb$/i], ['php', /\.php$/i], ['c', /\.(c|cc|cpp|h|hpp)$/i]];
const langOf = (file) => LANGS.find(([, re]) => re.test(file))?.[0] || null;
// A bare call inside a class can mean its own method.
const BARE_SELF = new Set(['jvm', 'cs', 'dart', 'swift', 'c', 'rb']);
// Every file of a folder sees the others' top-level names.
const SAME_FOLDER = new Set(['go', 'jvm', 'cs', 'swift']);
const SELF = /^(self|this|cls|@|\$this)$/;

const NOT_CALLS = new Set('if for while switch catch return function typeof new else do try throw await yield super import from case delete void sizeof synchronized assert print println elif lambda with match in is not and or as when guard unless until func fun fn def class interface struct enum type var let const val static async export default extends implements'.split(' '));
// Method names every language's own strings, lists, maps and promises have. With an unknown
// receiver, `x.replace(` is almost always one of those, even if the repo defines one `replace`.
const COMMON = new Set(('get set add has put pop push shift map filter reduce find some every keys values items entries join split strip trim replace format encode decode lower upper '
  + 'append extend insert remove delete clear copy sort reverse index count update close open read write send start stop run exec call apply bind then catch finally emit on off once '
  + 'test match search slice splice concat includes contains startswith endswith startsWith endsWith indexOf forEach toString equals hashCode compareTo length size isEmpty of from next iter '
  + 'callback fetch header headers blob arrayBuffer formData abort arguments load dump loads dumps save create build parse print log info debug warn error warning exception group groups sub text json name path key value data result wait done cancel submit '
  + 'String Error Len Close Read Write Get Set Add Do Run Start Stop New Name Reset unwrap clone into iter collect ok expect isArray loadClass getClass getName toList toArray').split(' '));

// The text with comments and string contents blanked, line breaks kept. Code inside a template
// literal's ${} stays.
export function maskCode(text, lang) {
  const out = text.split(''), n = text.length, py = lang === 'py', hashy = py || lang === 'rb' || lang === 'php';
  const blank = (a, b) => { for (let k = a; k < b && k < n; k++) if (out[k] !== '\n') out[k] = ' '; };
  const stack = []; // open template literals: brace depth where each ${ began
  let i = 0, depth = 0, last = '';
  const template = (from) => { // from: first character inside the literal
    let k = from;
    while (k < n) {
      if (text[k] === '\\') { k += 2; continue; }
      if (text[k] === '`') { blank(from, k); return k + 1; }
      if (text[k] === '$' && text[k + 1] === '{') { blank(from, k + 1); stack.push(depth); depth++; return k + 2; }
      k++;
    }
    blank(from, n); return n;
  };
  while (i < n) {
    const c = text[i], two = text.substr(i, 2);
    if (hashy && c === '#' || !py && two === '//' && lang !== 'rb') { let e = text.indexOf('\n', i); if (e < 0) e = n; blank(i, e); i = e; continue; }
    if (!py && two === '/*') { let e = text.indexOf('*/', i + 2); e = e < 0 ? n : e + 2; blank(i, e); i = e; continue; }
    const triple = (c === '"' || c === "'") && text[i + 1] === c && text[i + 2] === c && !['js', 'go', 'c', 'rs'].includes(lang);
    if (triple) { let e = text.indexOf(c.repeat(3), i + 3); e = e < 0 ? n : e + 3; blank(i + 1, e - 1); i = e; last = c; continue; }
    if (c === '`' && (lang === 'js' || lang === 'go')) {
      if (lang === 'go') { let e = text.indexOf('`', i + 1); if (e < 0) e = n; blank(i + 1, e); i = e + 1; } else i = template(i + 1);
      last = '`'; continue;
    }
    if (c === '"' || c === "'" && !(lang === 'rs' && !/^'(\\.[^']*|[^'\\])'/.test(text.substr(i, 12)))) {
      let k = i + 1;
      while (k < n && text[k] !== c && text[k] !== '\n') k += text[k] === '\\' ? 2 : 1;
      blank(i + 1, k); i = k + 1; last = c; continue;
    }
    if (c === '/' && lang === 'js' && (/[(,=:[!&|?{};+\n]/.test(last) || !last || /\b(return|typeof|case)\s*$/.test(text.slice(Math.max(0, i - 8), i)))) {
      const m = text.slice(i, i + 400).match(/^\/(?:[^/\\\n[]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\/[a-z]*/);
      if (m) { blank(i, i + m[0].length); i += m[0].length; last = '/'; continue; }
    }
    if (c === '{') depth++;
    if (c === '}') { depth--; if (stack.length && stack[stack.length - 1] === depth) { stack.pop(); i = template(i + 1); last = '`'; continue; } }
    if (!/\s/.test(c)) last = c;
    i++;
  }
  return out.join('');
}

const nameList = (s) => s.split(',').map((x) => x.trim()).filter(Boolean);
// What a file brings in: [local name, name there, module]. '*' as the name there means the module
// itself (import * as x); '*' as the local name means all its names are in scope.
function importsOf(text, code, lang) {
  const out = [], exp = [];
  const live = (m) => code.substr(m.index, m[0].length).trim().length > 3; // not inside a comment or string
  const each = (re, f) => { for (const m of text.matchAll(re)) if (live(m)) f(m); };
  if (lang === 'js') {
    each(/\bimport\s+(?:type\s+)?([\w$*{}\s,]+?)\s+from\s*['"]([^'"]+)['"]/g, (m) => {
      const [, what, mod] = m;
      const braces = what.match(/\{([^}]*)\}/);
      if (braces) for (const x of nameList(braces[1])) { const [a, b] = x.replace(/^type\s+/, '').split(/\s+as\s+/); out.push([b || a, a, mod]); }
      const rest = what.replace(/\{[^}]*\}/, '');
      for (const x of nameList(rest)) { const ns = x.match(/^\*\s*as\s+(\S+)/); out.push(ns ? [ns[1], '*', mod] : [x, 'default', mod]); }
    });
    each(/\b(?:const|let|var)\s+(\{[^}]*\}|[\w$]+)\s*=\s*(?:await\s+)?(?:require|import)\s*\(\s*['"]([^'"]+)['"]\s*\)(?:\.([\w$]+))?/g, (m) => {
      if (m[1][0] === '{') for (const x of nameList(m[1].slice(1, -1))) { const [a, b] = x.split(/\s*:\s*/); out.push([b || a, a, m[2]]); }
      else out.push([m[1], m[3] || '*', m[2]]);
    });
    each(/\bexport\s+(?:type\s+)?(\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s*from\s*['"]([^'"]+)['"]/g, (m) => {
      if (m[1] === '*') exp.push(['*', '*', m[2]]);
      else if (m[1][0] === '*') exp.push([m[1].split(/\s+as\s+/)[1], '*', m[2]]);
      else for (const x of nameList(m[1].slice(1, -1))) { const [a, b] = x.replace(/^type\s+/, '').split(/\s+as\s+/); exp.push([b || a, a, m[2]]); }
    });
    each(/\bexport\s+\{([^}]*)\}(?!\s*from)/g, (m) => { for (const x of nameList(m[1])) { const [a, b] = x.replace(/^type\s+/, '').split(/\s+as\s+/); exp.push([b || a, a, '']); } });
    each(/\bexport\s+default\s+(?:async\s+)?(?:(?:function|class)\s*\*?\s*)?([A-Za-z_$][\w$]*)/g, (m) => exp.push(['default', m[1], '']));
    each(/\bmodule\.exports\s*=\s*([A-Za-z_$][\w$]*)\s*;?\s*$/gm, (m) => exp.push(['default', m[1], '']));
  } else if (lang === 'py') {
    each(/^[ \t]*from\s+([.\w]+)\s+import\s+(\([^)]*\)|[^\n]+)/gm, (m) => {
      const names = m[2].replace(/#[^\n]*/g, '').replace(/[()\\]/g, ' ');
      for (const x of nameList(names)) { const [a, b] = x.split(/\s+as\s+/); if (a === '*') out.push(['*', '*', m[1]]); else out.push([b || a, a, m[1]]); }
    });
    each(/^[ \t]*import\s+([\w., \t]+)/gm, (m) => { for (const x of nameList(m[1])) { const [a, b] = x.split(/\s+as\s+/); out.push([b || a, '*', a]); } });
  } else if (lang === 'jvm') {
    each(/^[ \t]*import\s+(static\s+)?([\w.]+?)(\.\*|\._|\.\{[^}]*\})?(?:\s+as\s+(\w+))?\s*;?[ \t]*$/gm, (m) => {
      if (m[3] && m[3][1] === '{') for (const x of nameList(m[3].slice(2, -1))) out.push([x, x, m[2]]);
      else if (m[3]) out.push(['*', '*', m[2]]);
      else { const at = m[2].lastIndexOf('.'); const n = m[2].slice(at + 1); out.push([m[4] || n, n, m[2].slice(0, Math.max(0, at))]); }
    });
  } else if (lang === 'cs') {
    each(/^[ \t]*using\s+([\w.]+)\s*;/gm, (m) => out.push(['*', '*', m[1]]));
  } else if (lang === 'go') {
    const add = (alias, mod) => out.push([alias || mod.replace(/\/v\d+$/, '').split('/').pop(), '*', mod]);
    each(/^import\s+(?:([\w.]+)\s+)?"([^"]+)"/gm, (m) => add(m[1], m[2]));
    each(/^import\s*\(([^)]*)\)/gm, (m) => { for (const x of m[1].matchAll(/^\s*(?:([\w.]+)\s+)?"([^"]+)"/gm)) add(x[1], x[2]); });
  } else if (lang === 'dart') {
    each(/^[ \t]*(import|export)\s+['"]([^'"]+)['"](?:\s+as\s+(\w+))?/gm, (m) => (m[1] === 'export' ? exp.push(['*', '*', m[2]]) : out.push([m[3] || '*', '*', m[2]])));
  } else if (lang === 'c') {
    each(/^[ \t]*#\s*include\s*"([^"]+)"/gm, (m) => out.push(['*', '*', m[1]]));
  } else if (lang === 'rs') {
    each(/^[ \t]*(?:pub\s+)?use\s+([\w:]+?)(?:::\{([^}]*)\})?(?:\s+as\s+(\w+))?\s*;/gm, (m) => {
      const parts = m[1].split('::');
      if (m[2]) for (const x of nameList(m[2])) { const [a, b] = x.split(/\s+as\s+/); out.push([b || a, a, m[1]]); }
      else out.push([m[3] || parts[parts.length - 1], parts[parts.length - 1], parts.slice(0, -1).join('::')]);
    });
  }
  return { imports: out, exports: exp };
}

// "Optional[Foo]", "Foo | None", "*pkg.Foo", "Foo<T>" -> Foo; a list or map of them isn't one.
function typeName(t) {
  if (!t) return null;
  const s = t.replace(/^(?:Optional|Promise|Future|Awaitable|Annotated|Readonly|Partial|Type|type)[<[]\s*/, '').replace(/^["'*&\s]+/, '').replace(/\bNone\s*\|\s*/, '');
  const m = s.match(/^([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*(\[\])?/);
  return m && !m[2] && /[A-Z]/.test(m[1]) && !/^(List|Dict|Map|Set|Tuple|Array|Record|String|Object|Any|Integer|Boolean|Callable|Union|Iterable|Number)$/.test(m[1]) ? m[1] : null;
}

// One file, read once: its imports, class parents, types of names, and every call site with the
// definition it sits in. syms: this file's symbols from the code index.
export function scanLinks(text, file, syms) {
  const lang = langOf(file);
  if (!lang) return null;
  const code = maskCode(text, lang), lines = code.split('\n');
  const { imports, exports } = importsOf(text, code, lang);
  const defs = syms.filter((s) => !['file', 'route', 'key', 'table'].includes(s.kind));
  // Which definition each line belongs to: the innermost one that isn't a helper inside another.
  const owner = new Array(lines.length + 2).fill(0), klass = new Array(lines.length + 2).fill('');
  for (const s of defs) if (['class', 'type'].includes(s.kind)) for (let i = s.line; i <= s.end; i++) klass[i] = s.name;
  for (const s of [...defs].filter((x) => !x.nested).sort((a, b) => (b.end - b.line) - (a.end - a.line))) for (let i = s.line; i <= s.end; i++) owner[i] = s.line;
  if (lang === 'rs') { // impl Foo { ... }
    let cur = '';
    lines.forEach((l, i) => { const m = l.match(/^impl(?:<[^>]*>)?\s+(?:[\w:<>, ]+\s+for\s+)?(\w+)/); if (m) cur = m[1]; if (cur) klass[i + 1] = cur; if (/^\}/.test(l)) cur = ''; });
  }
  const map = () => Object.create(null);
  const inClass = {}, bases = map(), fields = map(), types = {}, returns = {};
  const field = (c, f, t) => { if (c && t) (fields[c] ||= map())[f] ||= t; };
  for (const s of defs) {
    // Header: from the definition to its body, up to 12 lines.
    let head = '';
    for (let i = s.line - 1; i < Math.min(lines.length, s.line + 11); i++) { head += `${lines[i]} `; if (/[{;]\s*$|:\s*$|=>/.test(lines[i])) break; }
    if (lang === 'go') { const m = head.match(/^func\s+\(\s*(\w+)?\s*\*?(\w+)/); if (m) { inClass[s.line] = m[2]; if (m[1]) (types[s.line] ||= map())[m[1]] = m[2]; } }
    else if (!['class', 'type'].includes(s.kind) && klass[s.line]) inClass[s.line] = klass[s.line];
    if (s.kind === 'class' || s.kind === 'type') {
      const ps = lang === 'py' ? head.match(/class\s+\w+\s*(?:\[[^\]]*\])?\s*\(([^)]*)\)/)?.[1]
        : head.match(/\b(?:extends|implements|with)\s+([^{]+)/)?.[1] || (['jvm', 'cs', 'swift', 'c'].includes(lang) ? head.match(/\)?\s*:\s*(?:public\s+)?([^{]+)/)?.[1] : null);
      if (ps) bases[s.name] = nameList(ps.replace(/<[^<>]*>|\([^()]*\)|\b(implements|extends|with|public|private|virtual|override)\b/g, ',')).map((x) => x.split(/[\s=[]/)[0]).filter((x) => /^[A-Za-z_][\w.]*$/.test(x)).slice(0, 6);
    } else {
      const r = lang === 'py' ? head.match(/\)\s*->\s*([^:]+):/) : lang === 'go' ? head.match(/\)\s*\(?\s*(\*?[\w.]+)[^()]*\)?\s*\{/) : lang === 'jvm' && /\.java$/.test(file) || lang === 'cs' || lang === 'dart'
        ? head.match(new RegExp(`([A-Z][\\w.]*)(?:<[^()]*>)?\\s+${s.name.replace(/\W/g, '\\$&')}\\s*\\(`)) : head.match(/\)\s*(?::|->)\s*([\w$.*<[\]>| ]+)/);
      const t = r && typeName(r[1]);
      if (t) returns[s.line] = t;
    }
  }
  const locals = new Set(imports.map((x) => x[0]));
  const top = new Set(defs.filter((s) => !s.nested).map((s) => s.name));
  const sites = [], seen = new Set();
  const site = (ln, recv, name, kind) => {
    const at = owner[ln] || 0, k = `${at}|${recv}|${name}`;
    if (NOT_CALLS.has(name) || seen.has(k)) return;
    seen.add(k); sites.push([at, recv, name, ln, kind]);
  };
  const defAtLine = new Map(defs.map((s) => [s.line, s.name]));
  lines.forEach((raw, i) => {
    const ln = i + 1, own = owner[ln], c = klass[ln] || inClass[own] || '';
    if (!raw.trim() || raw.length > 2000 || /^\s*(?:import|from|package|using|#\s*include|use)\b/.test(raw) && !/[=(]\s*$/.test(raw)) return;
    const l = raw.replace(/\?\.(?=[\w$])|!\.(?=[\w$])|::|->(?=\s*\w+\s*\()/g, '.').replace(/\$this\b/g, 'this');
    const t = own ? (types[own] ||= map()) : (types[0] ||= map());
    const type = (name, ty) => { if (ty && !t[name]) t[name] = ty; };
    // Types: x = Foo(...), x = new Foo(...), x := Foo{...}, x: Foo, Foo x
    for (const m of l.matchAll(/(?:^|[\s(,;])((?:self|this)\.)?([A-Za-z_$][\w$]*)\s*(?::\s*[\w$.<>[\]| ?]+?)?\s*:?=\s*(?:await\s+)?(new\s+)?&?([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*(?:<[^<>()]*>)?\s*([({])/g)) {
      if (m[5] === '{' && lang !== 'go') continue;
      const cls = m[3] || m[5] === '{' || /^[A-Z]/.test(m[4].split('.').pop());
      const ty = cls && !(lang === 'go' && m[5] === '(') ? m[4] : `${m[4]}()`;
      if (m[1]) field(c, m[2], ty); else { type(m[2], ty); if (c && !inClass[own]) field(c, m[2], ty); }
    }
    for (const m of l.matchAll(/((?:self|this)\.)?([A-Za-z_$][\w$]*)\??\s*:\s*((?:Optional\[|Promise<)?["']?[A-Za-z_$][\w$.]*(?:\s*\|\s*None)?(?:\[\])?)/g)) {
      const ty = typeName(m[3]);
      if (!ty) continue;
      if (m[1]) field(c, m[2], ty); else { type(m[2], ty); if (c && (!inClass[own] || /\b(private|public|protected|readonly|val|var)\b/.test(l))) field(c, m[2], ty); }
    }
    if (['jvm', 'cs', 'dart', 'c'].includes(lang)) for (const m of l.matchAll(/(?:^|[\s(,])([A-Z][\w.]*)(?:<[^()=;]*>)?[?*&]*\s+([a-z_]\w*)\s*(?=[=;,)])/g)) { const ty = typeName(m[1]); if (ty) { type(m[2], ty); if (c && !inClass[own]) field(c, m[2], ty); } }
    if (lang === 'go') {
      for (const m of l.matchAll(/(?:^|[\s(,])([a-zA-Z_]\w*)\s+\*?((?:\w+\.)?[A-Z]\w*)\s*(?=[,)`"]|$)/g)) { const st = klass[ln]; if (st) field(st, m[1], m[2]); else type(m[1], m[2]); }
    }
    // self.x = x, where x's type is known
    for (const m of l.matchAll(/\b(?:self|this)\.([\w$]+)\s*=\s*([\w$]+)\s*;?\s*$/g)) if (t[m[2]]) field(c, m[1], t[m[2]]);
    // Calls: receiver.name( or name(. The receiver keeps its last two parts; a call as receiver
    // is kept as "f()", anything harder is "?".
    const defName = defAtLine.get(ln);
    for (const m of l.matchAll(/((?:[A-Za-z_$@][\w$]*(?:\([^()]*\))?\s*\.\s*)*)([A-Za-z_$][\w$]*)\s*(?:<[\w$,.\s[\]]*>)?\(/g)) {
      const before = l.slice(0, m.index).trimEnd();
      let recv = m[1].replace(/\s+/g, '').replace(/\([^()]*\)/g, '()').replace(/\.$/, '').split('.').slice(-3).join('.');
      if (!recv && (/[.)\]]$/.test(before) && /\.$/.test(before) || !before && /^\s*\./.test(l))) recv = '?';
      if (/^\s*\.\s*$/.test(l.slice(0, m.index)) && m[1] === '') recv = '?';
      if (!recv && m[2] === defName && !/[=(]/.test(before)) continue; // the definition itself
      if (!recv && /\b(?:function|def|func|fun|fn)\s*\*?$/.test(before)) continue;
      site(ln, recv, m[2], 'call');
      // the calls and names along the chain count on their own: a.b().c()
      for (const x of m[1].matchAll(/([A-Za-z_$][\w$]*)\([^()]*\)\s*\.\s*/g)) if (m[1].indexOf(x[0]) === 0) site(ln, '', x[1], 'call');
    }
    if (lang === 'js') for (const m of l.matchAll(/<([A-Z][\w$]*(?:\.[A-Z][\w$]*)?)(?=[\s/>])/g)) { const [a, b] = m[1].split('.'); if (locals.has(a) || top.has(a)) site(ln, b ? a : '', b || a, 'call'); }
    // Names used without a call: handlers passed along, decorators, classes. Only ones this file
    // brings in or defines, so each leads somewhere known.
    for (const m of l.matchAll(/(?<![\w$.])((?:self|this)\.)?([A-Za-z_$][\w$]*)(?:\.([A-Za-z_$][\w$]*))?(?!\s*[\w$(=:])/g)) {
      if (m[1]) { if (!m[3] && top.has(m[2])) site(ln, 'self', m[2], 'ref'); continue; }
      if (m[2] === defName) continue;
      if (m[3] ? locals.has(m[2]) : locals.has(m[2]) || top.has(m[2]) && m[2].length > 2 && !t[m[2]]) site(ln, m[3] ? m[2] : '', m[3] || m[2], 'ref');
    }
  });
  for (const k of Object.keys(types)) if (!Object.keys(types[k]).length) delete types[k];
  const pkg = lang === 'jvm' ? text.match(/^\s*package\s+([\w.]+)/m)?.[1] || '' : undefined;
  return { imports, exports, inClass, bases, fields, types, returns, sites, pkg };
}

// ---------- resolution ----------
const noExt = (f) => f.replace(/(\.d)?\.[^./]+$/, '');
function resolver(code, scans) {
  const files = Object.keys(scans), bySuffix = new Map(), byDir = new Map(), byPkg = new Map(), tops = new Map(), members = new Map(), classes = new Map(), names = new Map();
  const push = (m, k, v) => { const a = m.get(k); if (a) a.push(v); else m.set(k, [v]); };
  const testy = (f) => /(^|\/)(t|tests?|specs?|__tests__|testing|fixtures?|examples?|docs?|build|scripts|bench\w*)\/|[._-](test|spec)\.\w+$/i.test(f);
  for (const f of files) {
    const sc = scans[f], lang = langOf(f);
    let stem = noExt(f);
    if (/\/(index|__init__|mod)$/.test(`/${stem}`)) stem = stem.replace(/\/?(index|__init__|mod)$/, '');
    const parts = stem.split('/');
    for (let k = 0; k < parts.length; k++) push(bySuffix, `${lang}|${parts.slice(k).join('/')}`, f);
    push(byDir, `${lang}|${path.posix.dirname(f)}`, f);
    if (sc.pkg !== undefined) push(byPkg, sc.pkg, f);
    const t = new Map();
    for (const s of code.files[f].syms) {
      if (['file', 'route', 'key', 'table'].includes(s.kind)) continue;
      const sym = { file: f, line: s.line, end: s.end, name: s.name, kind: s.kind, nested: s.nested, cls: sc.inClass[s.line] };
      if (sym.cls) push(members, `${f}|${sym.cls}|${s.name.split('.').pop()}`, sym);
      else if (!s.nested && !t.has(s.name)) t.set(s.name, sym);
      if (['class', 'type'].includes(s.kind)) push(classes, `${lang}|${s.name}`, sym);
      if (!testy(f) && !s.nested && s.kind !== 'constructor') push(names, `${lang}|${s.name}`, sym);
    }
    tops.set(f, t);
  }
  // Go: a method's type may be defined in another file of the package.
  const goClassFiles = (f) => (langOf(f) === 'go' ? byDir.get(`go|${path.posix.dirname(f)}`) || [f] : [f]);
  const memo = new Map();
  // The file(s) a module string means, from file f. null: outside the repo.
  const moduleFiles = (f, mod) => {
    const lang = langOf(f), key = `${lang === 'py' && mod[0] === '.' || /^\.|^['"]?[\w]+\.h/.test(mod) ? path.posix.dirname(f) : lang}|${mod}`;
    if (memo.has(key)) return memo.get(key);
    let hit = null;
    const exact = (stem) => (bySuffix.get(`${lang}|${stem}`) || []).filter((x) => noExt(x).replace(/\/?(index|__init__)$/, '') === stem);
    const suffix = (stem) => { const c = bySuffix.get(`${lang}|${stem}`) || []; const e = exact(stem); const r = e.length ? e : c; return r.length && r.length <= 3 ? [near(r, f)] : null; };
    if (lang === 'js') {
      if (mod[0] === '.') { const p = path.posix.normalize(path.posix.join(path.posix.dirname(f), mod)).replace(/\/$/, ''); const e = exact(p); hit = e.length ? e : exact(p.replace(/\.(m?[jt]sx?|cjs)$/, '')); if (!hit.length) hit = exact(p.replace(/\/index(\.\w+)?$/, '')); if (!hit.length) hit = null; }
      else if (/^[@~#]?\//.test(mod)) hit = suffix(mod.replace(/^[@~#]?\//, '')) || null;
      else if (/^@/.test(mod)) hit = suffix(`${mod.split('/')[1]}/src${mod.split('/').length > 2 ? `/${mod.split('/').slice(2).join('/')}` : ''}`);
      else if (mod.includes('/')) { const e = exact(mod); hit = e.length ? e : null; }
    } else if (lang === 'py') {
      if (mod[0] === '.') { const up = mod.match(/^\.+/)[0].length; let d = path.posix.dirname(f); for (let k = 1; k < up; k++) d = path.posix.dirname(d); const rest = mod.slice(up).replace(/\./g, '/'); const p = d === '.' ? rest : rest ? `${d}/${rest}` : d; const e = exact(p); hit = e.length ? e : null; }
      else { const p = mod.replace(/\./g, '/'); const c = bySuffix.get(`py|${p}`) || []; const e = exact(p); hit = e.length ? e : c.filter((x) => p.includes('/') || /^(src|lib)\//.test(x) || path.posix.dirname(x) === path.posix.dirname(f)); hit = hit.length ? [near(hit, f)] : null; }
    } else if (lang === 'go') {
      const parts = mod.split('/');
      for (let k = 0; k < parts.length && !hit; k++) { const d = byDir.get(`go|${parts.slice(k).join('/')}`); if (d && (k > 0 || parts.length === 1) && (k > 2 || parts.slice(0, k).length)) hit = parts[0].includes('.') ? d : null; }
    } else if (lang === 'dart') {
      const p = mod.replace(/^package:[^/]+\//, 'lib/').replace(/\.dart$/, '');
      hit = mod.startsWith('dart:') ? null : mod.startsWith('package:') ? suffix(p) : exact(path.posix.normalize(path.posix.join(path.posix.dirname(f), p)));
    } else if (lang === 'jvm') hit = byPkg.get(mod) || null;
    else if (lang === 'c') hit = suffix(noExt(mod));
    else if (lang === 'rs') hit = suffix(mod.replace(/^(crate|super|self)::/, '').replace(/::/g, '/'));
    memo.set(key, hit && hit.length ? hit : null);
    return memo.get(key);
  };
  // The definition called `name` that file f offers to others, following re-exports.
  const offered = (f, name, depth = 0) => {
    const t = tops.get(f);
    if (!t || depth > 4) return null;
    if (t.has(name)) return t.get(name);
    const sc = scans[f];
    for (const [out, orig, mod] of sc.exports) {
      if (out !== name && out !== '*') continue;
      if (!mod) { if (t.has(orig)) return t.get(orig); const im = sc.imports.find((x) => x[0] === orig); if (im) return viaImport(f, im, depth + 1); continue; }
      for (const g of moduleFiles(f, mod) || []) { const r = offered(g, out === '*' ? name : orig, depth + 1); if (r) return r; }
    }
    if (langOf(f) === 'py') { // names an __init__ imports are offered too
      const im = sc.imports.find((x) => x[0] === name); if (im) return viaImport(f, im, depth + 1);
      for (const x of sc.imports) if (x[0] === '*') for (const g of moduleFiles(f, x[2]) || []) { const r = offered(g, name, depth + 1); if (r) return r; }
    }
    if (name === 'default' && t.size === 1) return [...t.values()][0];
    return null;
  };
  const viaImport = (f, [, orig, mod], depth = 0) => {
    if (orig === '*') return null;
    const lang = langOf(f);
    if (lang === 'jvm') {
      for (const g of moduleFiles(f, mod) || []) { const r = offered(g, orig); if (r) return r; }
      const cls = mod.split('.').pop(), pk = mod.split('.').slice(0, -1).join('.'); // import static a.b.C.m, or a nested class
      for (const g of byPkg.get(pk) || []) { const m = members.get(`${g}|${cls}|${orig}`); if (m) return m[0]; }
      return null;
    }
    for (const g of moduleFiles(f, mod) || []) { const r = offered(g, orig, depth); if (r) return r; }
    return null;
  };
  // What a bare name means in file f. { sym } when it leads to a definition here, { out: true }
  // when it comes from outside the repo, null when unknown.
  const scope = new Map();
  const bare = (f, name) => {
    const k = `${f}|${name}`;
    if (scope.has(k)) return scope.get(k);
    let r = null;
    const t = tops.get(f), sc = scans[f], lang = langOf(f);
    if (t.has(name)) r = { sym: t.get(name) };
    if (!r) { const im = sc.imports.find((x) => x[0] === name); if (im) { const s = viaImport(f, im); r = s ? { sym: s } : im[1] === '*' ? { mod: im } : { out: !moduleFiles(f, im[2]) }; } }
    if (!r && SAME_FOLDER.has(lang)) for (const g of (sc.pkg ? byPkg.get(sc.pkg) : byDir.get(`${lang}|${path.posix.dirname(f)}`)) || []) if (tops.get(g).has(name)) { r = { sym: tops.get(g).get(name) }; break; }
    if (!r) for (const x of sc.imports) { if (x[0] !== '*' || lang === 'cs') continue; for (const g of moduleFiles(f, x[2]) || []) { const s = offered(g, name); if (s) { r = { sym: s }; break; } } if (r) break; }
    if (!r && /^[A-Z]/.test(name)) { const c = classes.get(`${lang}|${name}`) || []; if (c.length === 1 && !['js', 'py', 'go'].includes(lang)) r = { sym: c[0] }; }
    scope.set(k, r);
    return r;
  };
  const isClass = (s) => s && ['class', 'type'].includes(s.kind);
  // The class a written type means in file f: Foo, or mod.Foo.
  const classOf = (f, ty) => {
    if (!ty) return null;
    const parts = ty.split('.');
    let r = bare(f, parts[0]);
    if (parts.length > 1) { if (r?.mod) r = { sym: (moduleFiles(f, r.mod[2]) || []).map((g) => offered(g, parts[parts.length - 1])).find(Boolean) }; else r = bare(f, parts[parts.length - 1]); }
    return isClass(r?.sym) ? r.sym : null;
  };
  // A method of a class, or of the classes it extends.
  const member = (cls, name, skipOwn = false, depth = 0) => {
    if (!cls || depth > 6) return null;
    if (!skipOwn) for (const g of goClassFiles(cls.file)) { const m = members.get(`${g}|${cls.name}|${name}`); if (m) return m[0]; }
    for (const b of own(scans[cls.file].bases, cls.name) || []) { const p = classOf(cls.file, b); if (p && p !== cls) { const m = member(p, name, false, depth + 1); if (m) return m; } }
    return null;
  };
  const fieldType = (cls, name, depth = 0) => {
    if (!cls || depth > 6) return null;
    const t = own(own(scans[cls.file].fields, cls.name), name);
    if (t) return typed(cls.file, t, depth + 1, cls);
    for (const b of own(scans[cls.file].bases, cls.name) || []) { const p = classOf(cls.file, b); if (p && p !== cls) { const r = fieldType(p, name, depth + 1); if (r) return r; } }
    return null;
  };
  // The class a recorded type leads to: "Foo", or "make()" through what make returns.
  const typed = (f, ty, depth = 0, cls = null) => {
    if (depth > 5) return null;
    if (!ty.endsWith('()')) return classOf(f, ty);
    const parts = ty.slice(0, -2).split('.'), name = parts.pop();
    const s = parts.length ? viaReceiver(f, 0, cls, parts.join('.'), name, depth + 1)?.sym : bare(f, name)?.sym;
    if (isClass(s)) return s;
    const ret = s && scans[s.file].returns[s.line];
    return ret ? classOf(s.file, ret) : null;
  };
  const viaReceiver = (f, at, cls, recv, name, depth = 0) => {
    const sc = scans[f], parts = recv.split('.');
    if (depth > 5) return null;
    const pick = (c) => { const m = member(c, name); return m ? { sym: m } : c ? { known: true } : null; };
    if (SELF.test(parts[0])) {
      if (!cls) return { known: true }; // its own object, but not one the index knows: no guess
      if (parts.length === 1) return pick(cls);
      return pick(fieldType(cls, parts[1].replace(/\(\)$/, ''), depth + 1));
    }
    if (parts[0] === 'super()' || parts[0] === 'super') { const m = cls && member(cls, name, true); return m ? { sym: m } : { known: true }; }
    if (parts.length === 1) {
      if (recv.endsWith('()')) { const s = bare(f, recv.slice(0, -2))?.sym; return s ? pick(isClass(s) ? s : classOf(s.file, scans[s.file].returns[s.line])) : null; }
      const ty = own(sc.types[at], recv) || own(sc.types[0], recv);
      if (ty) { const c = typed(f, ty, depth + 1, cls); if (c) return pick(c); }
      if (cls && BARE_SELF.has(langOf(f))) { const c = fieldType(cls, recv, depth + 1); if (c) return pick(c); }
    }
    if (parts.length === 2) { // req.headers.get(: the field of a name whose type is known
      const ty = own(sc.types[at], parts[0]) || own(sc.types[0], parts[0]), c = ty && typed(f, ty, depth + 1, cls);
      const t = c && fieldType(c, parts[1], depth + 1);
      if (t) return pick(t);
    }
    const b = bare(f, parts[0]);
    if (b?.mod) {
      const g = moduleFiles(f, b.mod[2]);
      if (!g) return { out: true };
      for (const x of g) { const s = offered(x, parts.length > 1 ? parts[1] : name); if (s) return parts.length > 1 ? pick(isClass(s) ? s : null) || { sym: s } : { sym: s }; }
      return null;
    }
    // Python: from pkg import module; module.f()
    const im = sc.imports.find((x) => x[0] === parts[0]);
    if (im && langOf(f) === 'py' && !b?.sym) { const g = moduleFiles(f, `${im[2]}${/\.$/.test(im[2]) ? '' : '.'}${im[1]}`); if (g) { const s = offered(g[0], name); if (s) return { sym: s }; } }
    if (b?.out) return { out: true };
    if (isClass(b?.sym)) return pick(b.sym);
    return null;
  };
  const resolve = (f, [at, recv, name, , kind]) => {
    const sc = scans[f], lang = langOf(f);
    const clsName = at ? sc.inClass[at] || code.files[f].syms.find((s) => s.line === at && isClass(s))?.name : null;
    const cls = clsName ? goClassFiles(f).map((g) => tops.get(g)?.get(clsName)).find(isClass) || (classes.get(`${lang}|${clsName}`) || []).find((c) => c.file === f) : null;
    let r = null;
    if (!recv) {
      if (cls && BARE_SELF.has(lang)) { const m = member(cls, name); if (m) return { sym: m, how: 'exact' }; }
      r = bare(f, name);
      if (r?.sym) return { sym: r.sym, how: 'exact' };
      if (r) return null;
    } else {
      r = recv === '?' ? null : viaReceiver(f, at, cls, recv, name);
      if (r?.sym) return { sym: r.sym, how: 'exact' };
      if (r?.out || r?.known) return null;
    }
    // One plain word (code, size, handle) is too likely someone else's method to guess at.
    if (kind === 'ref' || COMMON.has(name) || !/[a-z\d][A-Z]|[a-z\d]_[a-z]/.test(name)) return null;
    // Nothing says where it leads: the only definition of that name, or none. A bare name with an
    // unknown origin can't be a method; a called member can't be a top-level function.
    const c = (names.get(`${lang}|${name}`) || []).filter((s) => (recv ? s.cls || s.kind === 'method' : !s.cls));
    if (c.length !== 1 || !recv && ['js', 'py'].includes(lang)) return null;
    return { sym: c[0], how: 'name' };
  };
  return { resolve, classOf, member, isClass, tops };
}
// Names from code are keys: a class called "constructor" must not find Object's own.
const own = (o, k) => (o && Object.hasOwn(o, k) ? o[k] : undefined);
const near = (list, f) => { // the candidate sharing the longest path with f
  const a = f.split('/'); const share = (x) => { const b = x.split('/'); let k = 0; while (k < a.length && a[k] === b[k]) k++; return k; };
  return [...list].sort((x, y) => share(y) - share(x))[0];
};

const cacheFile = (brain) => path.join(brain.dir, '.index', 'calls.json');

// All links: [from file, from line, to file, to line, how, kind, at line]. A from line of 0 is code
// outside any definition (a script, or tests written as unnamed functions).
export function loadCalls(brain, code) {
  if (code._calls) return code._calls;
  let cache = null;
  try { cache = JSON.parse(fs.readFileSync(cacheFile(brain), 'utf8')); } catch { /* build it */ }
  const format = `${FORMAT}.${code.format}`; // the scan reads the symbols too, so it follows their format
  if (cache?.format !== format) cache = { scans: {} };
  let edges = cache.gen === code.gen ? cache.edges : null, scans = cache.scans;
  if (!edges) {
    const stamps = {};
    scans = {};
    for (const [f, e] of Object.entries(code.files)) {
      if (!langOf(f) || !e.syms.length) continue;
      const h = e.syms[0].hash;
      if (cache.stamps?.[f] === h) { scans[f] = cache.scans[f]; stamps[f] = h; continue; }
      try { scans[f] = scanLinks(fs.readFileSync(path.join(brain.root, f), 'utf8'), f, e.syms); stamps[f] = h; } catch { /* unreadable: no links */ }
    }
    edges = resolveLinks(code, scans);
    try { indexDir(brain); fs.writeFileSync(cacheFile(brain), JSON.stringify({ format, gen: code.gen, stamps, scans, edges })); } catch { /* read-only: keep it in memory */ }
  }
  const at = new Map(), out = new Map(), into = new Map();
  for (const s of allSymbols(code)) { const k = `${s.file}:${s.kind === 'file' ? 0 : s.line}`; if (!at.has(k)) at.set(k, s); }
  const add = (m, k, v) => { const a = m.get(k); if (a) a.push(v); else m.set(k, [v]); };
  for (const [ff, fl, tf, tl, how, kind, line] of edges) {
    const from = at.get(`${ff}:${fl}`), to = at.get(`${tf}:${tl}`);
    if (!from || !to) continue;
    add(out, from, { sym: to, how, kind, line }); add(into, to, { sym: from, how, kind, line });
  }
  const links = {
    from: (s) => out.get(s) || [], to: (s) => into.get(s) || [], count: edges.length,
    // The class a method belongs to: tells apart methods of the same name.
    classOf: (s) => scans[s.file]?.inClass[s.line] || null,
  };
  Object.defineProperty(code, '_calls', { value: links, enumerable: false, configurable: true });
  return links;
}

export function resolveLinks(code, scans) {
  const r = resolver(code, scans), edges = [], seen = new Set();
  const add = (e) => { const k = e.slice(0, 4).join('|'); if (!seen.has(k)) { seen.add(k); edges.push(e); } };
  for (const [f, sc] of Object.entries(scans)) {
    for (const s of sc.sites) {
      const hit = r.resolve(f, s);
      if (hit && !(hit.sym.file === f && hit.sym.line === s[0])) add([f, s[0], hit.sym.file, hit.sym.line, hit.how, s[4], s[3]]);
    }
    // A class and its parents, and each method that replaces a parent's.
    for (const [name, bs] of Object.entries(sc.bases)) {
      const cls = r.tops.get(f).get(name);
      if (!r.isClass(cls)) continue;
      for (const b of bs) { const p = r.classOf(f, b); if (p && p !== cls) add([f, cls.line, p.file, p.line, 'exact', 'extends', cls.line]); }
      for (const s of code.files[f].syms) if (sc.inClass[s.line] === name) { const m = r.member(cls, s.name, true); if (m) add([f, s.line, m.file, m.line, 'exact', 'overrides', s.line]); }
    }
  }
  return edges;
}
