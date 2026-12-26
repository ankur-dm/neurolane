// What the code itself says: every function, class, method, route and table in the repo's files,
// with its line, the comment above it, what it calls and a hash of its body. The neurons say what
// a part of the system is for; this says where each piece lives and whether it changed since a note
// about it was written. Cached in brain/.index/code.json (never committed) and rescanned per file
// when its size or mtime changes, so a lookup after an edit only reads that file again.
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { hash, globMatch } from './store.mjs';
import { repoFiles } from './layout.mjs';
import { parseWeighted, lightStem, tokens } from './graph.mjs';
import { redact } from './redact.mjs';

// The scanner's own source decides the cache format: a change to how code is read rescans every file.
const FORMAT = hash(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8'));
const MAX_BYTES = 400_000; // generated or minified files say nothing useful and cost a lot to scan
const CODE_EXT = /\.(m?[jt]sx?|cjs|py|java|kt|kts|scala|groovy|dart|go|rs|rb|php|cs|swift|c|cc|cpp|h|hpp|sql|gradle|sh|ya?ml|properties|toml)$/i;
// Config files: their keys are indexed (app.jwt.expiry-ms), never their values.
const CONFIG_EXT = /\.(ya?ml|properties|toml)$/i;

const LANGS = [['js', /\.(m?[jt]sx?|cjs)$/i], ['py', /\.py$/i], ['jvm', /\.(java|kts?|scala|groovy)$/i], ['go', /\.go$/i], ['dart', /\.dart$/i],
  ['rs', /\.rs$/i], ['cs', /\.cs$/i], ['swift', /\.swift$/i], ['rb', /\.rb$/i], ['php', /\.php$/i], ['c', /\.(c|cc|cpp|h|hpp)$/i]];
export const langOf = (file) => LANGS.find(([, re]) => re.test(file))?.[0] || null;

// Words that look like a call or a definition but never are.
const KEYWORDS = new Set('if for while switch catch return function typeof new else do try throw await yield super this import export from case delete void sizeof synchronized assert print println elif lambda with match'.split(' '));

// Definition patterns, most specific first. Each returns [name, kind] or null for one line.
const DEFS = [
  // JS/TS
  [/^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/, 'function'],
  [/^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, 'class'],
  [/^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/, 'function'],
  [/^\s*(?:export\s+)?(?:interface|type|enum|typedef)\s+(_?[A-Z][\w$]*)/, 'type'],
  // Python
  [/^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/, 'function'],
  [/^\s*class\s+([A-Za-z_]\w*)\s*[(:]/, 'class'],
  // Go
  [/^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*[([]/, 'function'],
  [/^type\s+([A-Z]\w*)\s+(?:struct|interface)\b/, 'type'],
  // Rust, Kotlin, Swift
  [/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/, 'function'],
  // Ruby
  [/^\s*def\s+(?:self\.)?([a-z_]\w*[?!=]?)\s*$/, 'function'],
  // Shell: name() {  or  function name {
  [/^\s*(?:function\s+)?([A-Za-z_][\w-]*)\s*\(\)\s*\{/, 'function'],
  [/^\s*(?:(?:public|private|protected|internal|open|override|suspend|inline|operator|static|final)\s+)*fun\s+(?:<[^>]*>\s*)?(?:[\w.]+\.)?([A-Za-z_]\w*)\s*\(/, 'function'],
  [/^\s*(?:(?:public|private|internal|open|fileprivate)\s+)*func\s+([A-Za-z_]\w*)/, 'function'],
  // Java, C#, Kotlin, Dart, Scala classes
  [/^\s*(?:@\w+(?:\([^)]*\))?\s+)*(?:(?:public|private|protected|internal|abstract|final|sealed|static|open|data|partial|base|interface|mixin|inline|value|enum|annotation)\s+)*(?:class|interface|@interface|enum|record|object|struct|mixin|trait|extension)\s+(_?[A-Z]\w*)/, 'class'],
  [/^\s*extension\s+(\w+)(?:<[^>]*>)?\s+on\b/, 'class'],
  // SQL
  [/^\s*create\s+(?:or\s+replace\s+)?(?:table|view|function|procedure)\s+(?:if\s+not\s+exists\s+)?[`"[]?([\w.]+)/i, 'table'],
];
// Typed languages (Java, Kotlin, Dart, C#, ...): constructors, getters, abstract and interface
// methods, and constants, which the patterns above don't see.
const TYPED = [
  // Dart factory and named constructors: factory Event.fromJson(, const Ev._(, Ev.empty(
  [/^\s*(?:const\s+)?factory\s+([A-Z]\w*(?:\.\w+)?)\s*\(/, 'constructor'],
  [/^\s{1,4}(?:const\s+)?([A-Z]\w*\.[a-z_]\w*)\s*\(/, 'constructor'],
  // Java/C#/Kotlin constructors (a modifier, then the class name): public OrderService(
  [/^\s{1,4}(?:@\w+\s+)*(?:public|private|protected|internal)\s+([A-Z]\w*)\s*\(/, 'constructor'],
  // Dart getters: double get textScale => ...;  List<X> get items {
  [/^\s*(?:static\s+)?(?:[\w<>?,\s]+\s+)?get\s+([A-Za-z_]\w*)\s*(?:=>|\{|async)/, 'method'],
  // Interface or abstract methods: ActionIntent intent();  abstract Future<void> save(Goal g);
  [/^\s{1,8}(?:(?:public|protected|abstract|default|static|override|Future<[^>]*>|Stream<[^>]*>|[A-Z][\w.]*(?:<[^()]*>)?(?:\[\])*\??|void|int|long|double|float|bool|boolean|String|num|dynamic)\s+)+([a-z_]\w*)\s*\([^=]*\)\s*(?:throws\s+[\w.,\s]+)?;\s*$/, 'method'],
  // Constants: static final int MAX = 3;  const val LIMIT = 5;  static const timeout = ...
  [/^\s*(?:(?:public|private|protected|internal)\s+)?(?:static\s+final|final\s+static|const\s+val|static\s+const)\s+(?:[\w<>\[\],?]+\s+)?([A-Za-z_]\w*)\s*=/, 'const'],
  // Dart top-level values (Riverpod providers and the like): final themeProvider = ...
  [/^(?:final|const|late\s+final)\s+(?:[\w<>?,]+\s+)?([a-z_]\w*)\s*=/, 'const'],
];
// JS/TS module-level values that aren't functions: export const AppShell = lazy(...), export const LIMITS = {...}
const JS_CONST = /^export\s+(?:const|let)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=/;

// A method in a C-like language: modifiers or a return type, then name(...), not ending in ";".
const METHOD = /^\s*(?:@\w+(?:\([^)]*\))?\s+)*(?:(?:public|private|protected|internal|static|final|abstract|override|async|synchronized|virtual|Future<[^>]*>|Stream<[^>]*>|[A-Za-z_][\w.]*(?:<[^()]*>)?(?:\[\])*\??)\s+)+([a-z_]\w*)\s*\([^;]*$/;
// A JS class method or object method: name(args) {
const JS_METHOD = /^\s+(?:static\s+)?(?:async\s+)?(?:get\s+|set\s+)?\*?([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{\s*$/;
// TypeScript shapes the one-line patterns miss: typed parameters and return types, generics, a
// parameter list over several lines, arrow functions with types, and class fields holding one.
const TS_MODS = '(?:(?:public|private|protected|static|async|override|readonly|declare|get|set)\\s+)*';
const TS_METHOD = new RegExp(`^\\s+${TS_MODS}\\*?(#?[A-Za-z_$][\\w$]*)\\s*(?:<[^()]*>)?\\(`);
const TS_ARROW = /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+(?:=>[^=]+)?)?=\s*(?:async\s*)?(?:<[^()]*>\s*)?\(/;
const TS_FIELD = new RegExp(`^\\s+${TS_MODS}(#?[A-Za-z_$][\\w$]*)\\s*(?::[^=]+)?=\\s*(?:async\\s*)?(?:<[^()]*>\\s*)?\\(`);
const ARROW_TAIL = /^\s*(?::[^=;]+?(?:=>[^=;]+?)?)?=>/, METHOD_TAIL = /^\s*(?::\s*[^;=]+?)?\{\s*(?:\}\s*)?$/;
// Whether what follows the parameter list opening at column k of line i, closed within 30 lines,
// looks like a definition's body.
function paramsTail(lines, i, k, tail) {
  let depth = 0;
  for (let j = i; j < Math.min(lines.length, i + 30); j++, k = 0) {
    const s = stripStrings(lines[j]);
    for (; k < s.length; k++) {
      if (s[k] === '(') depth++;
      else if (s[k] === ')' && --depth === 0) return tail.test(s.slice(k + 1));
    }
  }
  return false;
}
// A name followed by type parameters, which may run over several lines: create<
const TS_GENERIC = new RegExp(`^(?:(\\s*(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?function\\s*\\*?\\s*)|\\s+${TS_MODS}\\*?)(#?[A-Za-z_$][\\w$]*)\\s*<`);
// Where the parameter list opens after the type parameters starting at column k of line i:
// [line, column], or null when it's no generic definition (a comparison, a type).
function afterGenerics(lines, i, k) {
  let depth = 0;
  for (let j = i; j < Math.min(lines.length, i + 30); j++, k = 0) {
    const s = stripStrings(lines[j]).replace(/=>/g, '__').replace(/(^|\s)\/\/.*$/, '$1');
    for (; k < s.length; k++) {
      if (depth === 0 && /\S/.test(s[k]) && s[k] !== '<') return s[k] === '(' ? [j, k] : null;
      if (s[k] === '<') depth++;
      else if (s[k] === '>') depth--;
      else if (s[k] === ';' && !/[{,]/.test(s)) return null;
    }
  }
  return null;
}
// [name, kind], and for a generic definition where its parameters open, so a brace inside the
// type parameters isn't taken for the body.
function tsDef(lines, i) {
  const l = lines[i], g = l.match(TS_GENERIC);
  if (g && !KEYWORDS.has(g[2])) {
    const open = afterGenerics(lines, i, g[0].length - 1);
    if (!open) return null;
    if (g[1] !== undefined || paramsTail(lines, open[0], open[1], METHOD_TAIL)) return [g[2], g[1] !== undefined ? 'function' : 'method', open];
    return null;
  }
  const arrow = l.match(TS_ARROW), fld = !arrow && l.match(TS_FIELD), m = arrow || fld || l.match(TS_METHOD);
  if (!m || KEYWORDS.has(m[1])) return null;
  return paramsTail(lines, i, m[0].length - 1, arrow || fld ? ARROW_TAIL : METHOD_TAIL) ? [m[1], arrow ? 'function' : fld ? 'field' : 'method'] : null;
}
// Routes: Spring, JAX-RS, Express/Fastify/Koa, Flask/FastAPI, Gin/Echo.
// Each with the languages it belongs to, and a route path must start with "/" (a dict's
// r.get('monthly') is not a route).
const ROUTES = [
  [/@(Get|Post|Put|Delete|Patch|Request)Mapping\s*\(\s*(?:value\s*=\s*|path\s*=\s*)?["']([^"']*)["']/, /\.(java|kt|kts|groovy|scala)$/i],
  [/\b(?:app|router|server|api|routes)\.(get|post|put|delete|patch|all)\s*\(\s*["'`]([^"'`]+)["'`]/i, /\.(m?[jt]sx?|cjs)$/i],
  [/@(?:app|router|bp|api|blueprint)\.(get|post|put|delete|patch|route)\s*\(\s*["']([^"']+)["']/i, /\.py$/i],
  [/\b(?:r|e|g|router|group|mux)\.(GET|POST|PUT|DELETE|PATCH|Handle|HandleFunc)\s*\(\s*"([^"]+)"/, /\.go$/i],
];

const lineComment = /^\s*(?:\/\/+|#(?!include|define|!)|\*|\/\*\*?|--|"""|''')\s?(.*?)\s*(?:\*\/)?$/;

function docAbove(lines, i) {
  const out = [];
  // The whole block, up to 80 lines: its first sentence says what the code is for.
  for (let j = i - 1; j >= 0 && out.length < 80; j--) {
    const l = lines[j];
    if (/^\s*@\w+/.test(l)) continue; // annotations / decorators sit between the comment and the definition
    const m = l.match(lineComment);
    if (!m || !l.trim()) break;
    if (m[1]) out.unshift(m[1].replace(/^\*\s?/, ''));
  }
  return out.join(' ').replace(/\s+/g, ' ').trim().slice(0, 240);
}

const indentOf = (l) => l.match(/^\s*/)[0].replace(/\t/g, '    ').length;
// camelCase and PascalCase apart; a letter before a number too (section80C -> section 80C), but a
// number keeps a trailing capital (80C, 2FA) and splits only before a word (Http2Client -> Http 2 Client).
const splitWords = (s) => s.replace(/([a-z])([A-Z0-9])/g, '$1 $2').replace(/([0-9])([A-Z][a-z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').replace(/[_$-]/g, ' ');

function defAt(line, ext) {
  for (const [re, kind] of DEFS) { const m = line.match(re); if (m && !KEYWORDS.has(m[1])) return [m[1], kind]; }
  if (/\.(java|cs|dart|kt|kts|scala|groovy|swift)$/i.test(ext)) {
    for (const [re, kind] of TYPED) { const m = line.match(re); if (m && !KEYWORDS.has(m[1])) return [m[1], kind]; }
  }
  if (/\.(java|cs)$/i.test(ext)) { // a package-private constructor: OrderService(Repo r) {
    const m = line.match(/^\s{1,4}(?:@\w+(?:\([^)]*\))?\s+)*([A-Z]\w*)\s*\([^;]*\)\s*(?:throws\s+[\w.,\s]+)?\{\s*$/);
    if (m) return [m[1], 'constructor'];
  }
  if (/\.(java|cs|dart|kt|scala|groovy)$/i.test(ext)) {
    const m = line.match(METHOD);
    if (m && !KEYWORDS.has(m[1]) && !/^\s*(return|new|else|throw|await)\b/.test(line) && !/[=]\s*[^=]/.test(line.split('(')[0])) return [m[1], 'method'];
  }
  if (/\.(m?[jt]sx?|cjs)$/i.test(ext)) {
    const m = line.match(JS_METHOD); if (m && !KEYWORDS.has(m[1])) return [m[1], 'method'];
    const c = line.match(JS_CONST); if (c) return [c[1], 'const'];
  }
  for (const [re, langs] of ROUTES) { if (!langs.test(ext)) continue; const m = line.match(re); if (m && (m[2] === '' || m[2].startsWith('/'))) return [`${m[1].toUpperCase().replace(/MAPPING$/, '')} ${m[2] || '/'}`, 'route']; }
  return null;
}

// The code of these lines without comments or whitespace: what a body hash is taken over. String
// contents are kept (a changed rate inside quotes is a changed behaviour); they are only blanked
// on a copy, to find where comments start. Whitespace outside strings is dropped, so re-indenting
// or wrapping a call over two lines leaves the hash alone.
export const HASH_V = 2; // bump when what the hash covers changes: older stamps read as unverified
// Where indentation is syntax (Python), each line keeps its indent relative to the first.
function codeOnly(body, indented = false) {
  const out = [], base = indented ? indentOf(body[0] || '') : 0;
  let block = false;
  for (const orig of body) {
    let mask = stripStrings(orig), start = 0;
    if (block) { const e = mask.indexOf('*/'); if (e < 0) continue; start = e + 2; block = false; }
    mask = ' '.repeat(start) + mask.slice(start).replace(/\/\*.*?\*\//g, (m) => '\0'.repeat(m.length));
    let cut = mask.length;
    const b = mask.indexOf('/*', start);
    if (b >= 0) { block = true; cut = b; }
    const lc = mask.slice(0, cut).match(/(^|\s)(\/\/|#(?![\w{[(!]|include|define)|--\s)/);
    if (lc) cut = Math.min(cut, lc.index + lc[1].length);
    let l = '';
    for (let k = start; k < cut; k++) if (mask[k] !== '\0' && !/\s/.test(mask[k])) l += orig[k];
    if (l) out.push(indented ? `${Math.max(0, indentOf(orig) - base)}|${l}` : l);
  }
  return out;
}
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

// String contents blanked (quotes kept), so braces and comment markers inside them don't count.
// The hash keeps their text: only brace counting and comment finding use this. Same length as l.
const STR = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g;
function stripStrings(l) { return l.replace(STR, (m) => `${m[0]}${'_'.repeat(Math.max(0, m.length - 2))}${m[0]}`); }

// In JavaScript a regex literal's brackets don't count either: strings and regexes blanked in one
// pass, so a slash inside a string never starts a regex.
const STR_OR_REGEX = new RegExp(`${STR.source}|(?<=(?:^|[(,=:[!&|?{};+>]|\\breturn)\\s*)/(?![*/])(?:[^/\\\\[]|\\\\.|\\[(?:[^\\]\\\\]|\\\\.)*\\])+/`, 'g');
const stripLiterals = (l) => l.replace(STR_OR_REGEX, (m) => `${m[0]}${'_'.repeat(Math.max(0, m.length - 2))}${m[0]}`);

// The line (1-based) where a definition starting on line i ends, from its brackets: a block body
// ends where its braces balance, an arrow or expression body (`=> expr;`) at its closing `;`.
// Braces inside the parameter list (Dart named parameters, JS destructuring) don't count. 0 when
// neither shows within the first lines (a declaration, or a language without braces).
// from: the column to start at on line i.
function braceEnd(lines, i, js = false, from = 0) {
  let paren = 0, brace = 0, flat = 0, opened = false, arrow = false, block = false;
  for (let j = i; j < lines.length; j++) {
    let l = j === i && from ? ' '.repeat(from) + lines[j].slice(from) : lines[j];
    if (block) { const e = l.indexOf('*/'); if (e < 0) continue; l = l.slice(e + 2); block = false; }
    l = (js ? stripLiterals(l) : stripStrings(l)).replace(/\/\*.*?\*\//g, '').replace(/(^|[\s;{}(),])\/\/.*$/, '$1'); // not the // of a regex literal like /\/\//
    const b = l.indexOf('/*');
    if (b >= 0) { block = true; l = l.slice(0, b); }
    for (let k = 0; k < l.length; k++) {
      const c = l[k];
      if (c === '(' || c === '[') paren++;
      else if (c === ')' || c === ']') paren = Math.max(0, paren - 1);
      else if (c === '{') { if (paren === 0 && !arrow) opened = true; brace++; }
      else if (c === '}') { brace--; if (opened && brace <= 0) return j + 1; }
      else if (c === '=' && l[k + 1] === '>' && paren === 0 && brace <= 0 && !opened) {
        // `=> {` is a block body (JS); `=> expr` runs to the `;` that ends the statement.
        const rest = l.slice(k + 2).trim();
        if (!rest.startsWith('{')) arrow = true;
        k++;
      } else if (c === ';' && paren === 0 && brace <= 0 && !opened) return j + 1;
    }
    // JavaScript without semicolons: `=> expr` ends where its brackets are closed and the next
    // line starts something new.
    if (js && arrow && paren === 0 && brace <= 0 && !/(?:=>|[,=+*&|?:<([{-])\s*$/.test(l)) {
      const next = lines.slice(j + 1, j + 4).find((x) => x.trim());
      if (!next || !/^\s*(?:[.?:&|+*,)\]}]|=>|\/[/*])/.test(next) || indentOf(next) < indentOf(lines[i])) return j + 1;
    }
    // A long parameter list (one per line) isn't a sign of a declaration: count lines from where
    // the brackets close, so a constructor with 20 named parameters still finds its body.
    if (!opened && !arrow) { if (paren === 0) flat++; if (flat > 12 || j - i > 300) return 0; }
  }
  return opened || arrow ? lines.length : 0;
}

// Python: the first line after a signature starting on line i. `) -> None:` closing a parameter
// list stands at the def's own indent and doesn't end the function.
function signatureEnd(lines, i) {
  let depth = 0;
  for (let j = i; j < Math.min(lines.length, i + 80); j++) {
    for (const c of stripStrings(lines[j]).replace(/#.*$/, '')) { if ('([{'.includes(c)) depth++; else if (')]}'.includes(c)) depth--; }
    if (depth <= 0) return j + 1;
  }
  return i + 1;
}

// Keys of a config file, as dotted paths, each spanning its own line (never the value's text).
function configKeys(lines, file) {
  const out = [], stack = [];
  const yaml = /\.ya?ml$/i.test(file);
  lines.forEach((l, i) => {
    if (out.length >= 400 || !l.trim() || /^\s*[#;!]/.test(l) || /^\s*-/.test(l)) return;
    if (yaml) {
      const m = l.match(/^(\s*)([\w.-]+)\s*:(\s|$)/);
      if (!m) return;
      const ind = m[1].length;
      while (stack.length && stack[stack.length - 1][0] >= ind) stack.pop();
      stack.push([ind, m[2]]);
      if (l.slice(m[0].length).trim()) out.push({ name: stack.map((x) => x[1]).join('.'), kind: 'key', line: i + 1, indent: ind });
    } else {
      const sec = l.match(/^\s*\[([^\]]+)\]\s*$/);
      if (sec) { stack.length = 0; stack.push([0, sec[1]]); return; }
      const m = l.match(/^\s*([\w.-]+)\s*[=:]/);
      if (m) out.push({ name: [...stack.map((x) => x[1]), m[1]].join('.'), kind: 'key', line: i + 1, indent: 0 });
    }
  });
  return out;
}

// C and C++ are read as declarations, not line by line: a name with a parameter list and a body is
// a function whatever its case (Curl_open, DBImpl::Get), its return type (unsigned f, struct x *f)
// or its layout (type, parameters and brace on lines of their own), and a type that is only named
// in a parameter list is no definition.
const C_FILE = /\.(c|cc|cpp|h|hpp)$/i;
const C_LITERAL = /\/\/(?:\\\r?\n|[^\n])*|\/\*[\s\S]*?(?:\*\/|$)|\bR"([^()\\\s]{0,16})\([\s\S]*?\)\1"|"(?:[^"\\\n]|\\[\s\S])*"|(?<![\da-fA-F])'(?:[^'\\\n]|\\[\s\S])+'/g;
const C_ATTRIBUTE = /\b(?:__attribute__|__attribute|__declspec|_Alignas|alignas|noexcept|throw|decltype|__asm__|asm|requires|explicit)$/;
const C_WORDS = new Set('if for while switch catch return sizeof do else defined case new delete throw int char void long short unsigned signed float double bool const static struct union enum class'.split(' '));
const blankText = (s) => s.replace(/[^\n]/g, ' ');

// The function a header (the text before a body's brace) defines: [name, its column, qualified].
function cFunction(head) {
  let depth = 0, open = -1, macro = null;
  for (let k = 0; k < head.length; k++) {
    if (head[k] === '(' && depth++ === 0) open = k;
    if (head[k] !== ')' || --depth !== 0) continue;
    const before = head.slice(0, open).trimEnd(), inner = head.slice(open + 1, k), after = head.slice(k + 1);
    if (C_ATTRIBUTE.test(before)) continue;
    const op = before.match(/\boperator\s*([^\w\s(]{1,3}|(?:new|delete)\s*(?:\[\s*\])?|""\s*\w+|[A-Za-z_][\w:<>*&\s]*)?$/);
    if (op && (op[1] || !/^\s*\(/.test(after))) return [`operator${/^\w/.test(op[1] || '') ? ' ' : ''}${(op[1] || '()').trim()}`, op.index, /::\s*$/.test(before.slice(0, op.index))];
    if (op) return ['operator()', op.index, /::\s*$/.test(before.slice(0, op.index))];
    const m = before.match(/((?:[A-Za-z_]\w*\s*(?:<[^()]*>)?\s*::\s*)*)((?:~\s*)?[A-Za-z_]\w*)(?:\s*<[^()]*>)?$/);
    if (!m) continue;
    const name = m[2].replace(/\s/g, ''), typed = m[1] || /\S/.test(before.slice(0, m.index));
    // int (*handler(int sig))(int): the name sits inside the first parentheses.
    const ptr = inner.match(/^\s*\*+\s*(\w+)\s*\(/);
    if (ptr && /^\s*\(/.test(after)) return [ptr[1], open + 1 + inner.indexOf(ptr[1]), false];
    if (C_WORDS.has(name)) return null;
    // API(int) name(args): a macro around the return type, and the name follows.
    if ((/^[A-Z][A-Z_\d]*$/.test(name) || !typed) && /^\s*(?!const\b|noexcept\b|override\b|final\b|throw\b|requires\b|try\b)[A-Za-z_*&][\w:<>\s*&]*\(/.test(after)) { macro ||= [name, m.index, false]; continue; }
    // TEST(Suite, Case) and DEFINE_THING(name): named by what the macro is given.
    const given = !typed && /^[A-Z][A-Z_\d]+$/.test(name) && inner.match(/^\s*([A-Za-z_]\w*)\s*(?:,\s*([A-Za-z_]\w*)\s*)?(?:,|$)/);
    if (given) return [/TEST/.test(name) && given[2] ? `${given[1]}.${given[2]}` : given[1], m.index, false];
    return [name, m.index + m[0].indexOf(m[2]), !!m[1]];
  }
  return macro;
}

// Every function and type with a body: { name, kind, line, top (first line of its header), end }.
function cDefs(text) {
  // A string keeps its quotes, so extern "C" can still be told; everything keeps its place.
  let code = text.replace(C_LITERAL, (m) => (m[0] === '"' ? `"${blankText(m.slice(1, -1))}"` : blankText(m)));
  const marks = [];
  code = code.replace(/^[ \t]*#(?:\\\r?\n|[^\n])*/gm, (m, at) => { marks.push([at, m.match(/#\s*(\w*)/)[1], at + m.length]); return blankText(m); });
  const starts = [0];
  for (let k = code.indexOf('\n'); k >= 0; k = code.indexOf('\n', k + 1)) starts.push(k + 1);
  const lineOf = (at) => { let a = 0, b = starts.length - 1; while (a < b) { const c = (a + b + 1) >> 1; if (starts[c] <= at) a = c; else b = c - 1; } return a + 1; };
  const out = [], branches = [];
  // Open braces. inside: declarations can stand there (a namespace, a class). from: where the
  // current declaration starts. values: braces inside it that hold values, not a body.
  let scopes = [], from = 0, paren = 0, next = 0, values = [];
  const declares = () => !scopes.length || scopes[scopes.length - 1].inside;
  const tokens = /[{}();]/g;
  for (let m = tokens.exec(code); m; m = tokens.exec(code)) {
    const at = m.index;
    // Each branch of an #if starts from the braces that were open before it, so a brace opened in
    // both branches counts once.
    for (; next < marks.length && marks[next][0] < at; next++) {
      const [, word, after] = marks[next];
      if (word.startsWith('if')) branches.push([scopes.slice(), paren]);
      else if (word === 'endif') branches.pop();
      else if (word.startsWith('el') && branches.length) { const [s, p] = branches[branches.length - 1]; scopes = s.slice(); paren = p; if (declares()) from = Math.max(from, after); }
    }
    if (m[0] === '}') {
      const s = scopes.pop();
      if (s?.def) s.def.end = lineOf(at);
      if (s?.typedef) { const n = code.slice(at + 1, at + 200).match(/^\s*\**\s*([A-Za-z_]\w*)/); if (n) out.push({ ...s.typedef, name: n[1], end: lineOf(at) }); }
      if (s?.value) values.push([s.value, at + 1]);
      else if (declares()) from = at + 1;
      if (declares()) values = values.filter((v) => v[0] >= from);
      continue;
    }
    if (!declares()) { if (m[0] === '{') scopes.push({}); continue; }
    if (m[0] === '(') { paren++; continue; }
    if (m[0] === ')') { paren = Math.max(0, paren - 1); continue; }
    if (m[0] === ';') { if (!paren) from = at + 1; continue; }
    if (paren) { scopes.push({ value: at }); continue; }
    // The header with every run of whitespace as one space (blanked comments and macros can be
    // thousands of characters) and values in braces left out; where[k] is column k's place in the file.
    let raw = '';
    const where = [];
    for (let k = from, skip = 0; k < at; k++) {
      while (skip < values.length && values[skip][1] <= k) skip++;
      if (skip < values.length && k >= values[skip][0]) { k = values[skip][1] - 1; continue; }
      const space = /\s/.test(code[k]);
      if (space && (!raw || raw.endsWith(' '))) continue;
      raw += space ? ' ' : code[k]; where.push(k);
    }
    const head = raw.replace(/\b(?:public|private|protected)\s*:(?!:)/g, blankText).replace(/\btemplate\s*<(?:[^<>]|<(?:[^<>]|<[^<>]*>)*>)*>/g, blankText);
    const top = lineOf(where[head.length - head.trimStart().length] ?? at);
    if (/(?:\bnamespace\b[^()=]*|\bextern\s*"\s*"\s*)$/.test(head)) { scopes.push({ inside: true }); from = at + 1; continue; }
    const flat = head.replace(/\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/g, blankText); // without parameter lists
    // int a[] = { ... }, and the a{1} in a constructor's `: a{1}, b(2) {`, are values.
    const value = /(?<!\boperator\s*[^\w\s]{0,2})=\s*$|(?<!\boperator\s*\[\s*|new|delete)\]\s*$/.test(flat) || /(?<!operator\s*[<>=!+\-*/%&|^]?)=(?!=)/.test(flat) || /\)[^:;]*[^:]:(?!:)[^;]*[\w>]\s*$/.test(head) && /:(?!:)[^;]*[\w>]\s*$/.test(flat.trimEnd()) && head.includes('(');
    if (value) { scopes.push({ value: at || 1 }); continue; }
    const type = head.trimEnd().endsWith(')') ? null : head.match(/\b(class|struct|union|enum)\b(?:\s+(?:class|struct)\b)?(?:\s*(?:\[\[[^\]]*\]\]|(?:__attribute__|__declspec|alignas)\s*\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)|[A-Z][A-Z_\d]*(?:\([^()]*\))?(?=\s+[A-Za-z_])))*\s*((?:[A-Za-z_]\w*\s*(?:<[^{}()]*>)?\s*::\s*)*[A-Za-z_]\w*)?\s*(?:<[^{}()]*>)?\s*(?:final\s*)?(?::(?!:)[^()]*)?$/);
    if (type) {
      const def = { kind: 'class', line: lineOf(where[type.index]), top, end: 0 };
      const named = type[2] && { ...def, name: type[2].split('::').pop().trim() };
      if (named) out.push(named);
      const inside = type[1] !== 'enum';
      scopes.push({ inside, def: named, typedef: !named && /\btypedef\b/.test(head) && def });
      if (inside) from = at + 1;
      continue;
    }
    const fn = cFunction(head);
    if (!fn) { scopes.push({}); continue; }
    const def = { name: fn[0], kind: fn[2] || scopes.some((s) => s.def) ? 'method' : 'function', line: lineOf(where[fn[1]]), top, end: 0 };
    out.push(def);
    scopes.push({ def });
  }
  for (const d of out) if (!d.end) d.end = starts.length; // a brace the scan couldn't match
  return out.sort((a, b) => a.line - b.line);
}

// Functions without a name of their own: a callback, a lambda, a closure, a block. They get the
// name of what holds them (`handler = func(...)`, `onClose: (e) => ...`, `export default`), or of
// the call they are given to and its label: it "adds an item", emitter.on "close". Inside a named
// function their code is that function's, so only those with a name or a label are listed there.
const BLOCK_WORDS = /^(if|for|while|switch|when|catch|return|synchronized|with|using|elsif|until|match|unless|guard|else|do|try)$/;
function unnamedFunctions(text, file, found) {
  const lang = langOf(file);
  if (!lang || /\.[ch]$/i.test(file) && !/[=(,]\s*\[[^[\]\n]*\]\s*[({]/.test(text)) return []; // C has none, and most headers don't
  const code = maskCode(text, lang), n = code.length;
  const starts = [0];
  for (let k = code.indexOf('\n'); k >= 0; k = code.indexOf('\n', k + 1)) starts.push(k + 1);
  const search = (list, at) => { let a = 0, b = list.length - 1; while (a < b) { const c = (a + b + 1) >> 1; if (list[c] <= at) a = c; else b = c - 1; } return a; };
  const lineOf = (at) => search(starts, at) + 1;
  // Every bracket with its partner and the bracket around it, in one pass.
  const pair = new Map(), around = new Map(), places = [], open = [];
  for (const m of code.matchAll(/[()[\]{}]/g)) {
    const at = m.index;
    places.push(at);
    if ('([{'.includes(m[0])) { around.set(at, open.length ? open[open.length - 1] : -1); open.push(at); continue; }
    const want = m[0] === ')' ? '(' : m[0] === ']' ? '[' : '{';
    let k = open.length - 1;
    while (k >= 0 && code[open[k]] !== want) k--;
    if (k < 0) continue;
    pair.set(at, open[k]); pair.set(open[k], at); open.length = k;
  }
  const holder = (at) => { // the bracket open around a place
    if (!places.length || places[0] >= at) return -1;
    const b = places[search(places, at - 1)];
    return '([{'.includes(code[b]) ? b : pair.has(b) ? around.get(pair.get(b)) : -1;
  };
  const back = (at) => { while (at > 0 && /\s/.test(code[at - 1])) at--; return at; };
  const tail = (at, size = 300) => code.slice(Math.max(0, at - size), at);
  // Where an expression body ends: at the comma, semicolon or bracket that closes it, or at a line
  // end the next line doesn't carry on from.
  const exprEnd = (at) => {
    for (let k = at; k < n; k++) {
      const c = code[k];
      if ('([{'.includes(c)) { if (!pair.has(k)) return k; k = pair.get(k); continue; }
      if (',;)]}'.includes(c)) return k - 1;
      if (c === '\n' && /\S/.test(code.slice(at, k)) && !/(?:=>|->|[=+*&|?:<([{.\-\\])\s*$/.test(code.slice(Math.max(at, k - 80), k)) && !/^\s*(?:[.?:&|+*,)\]}]|\/[/*])/.test(code.slice(k, k + 200))) return k - 1;
    }
    return n - 1;
  };
  const bodyEnd = (at) => { while (at < n && /\s/.test(code[at])) at++; return code[at] === '{' && pair.has(at) ? pair.get(at) : exprEnd(at); };
  const list = []; // [start, end]
  const each = (re, f) => { for (const m of code.matchAll(re)) f(m, m.index + m[0].length); };
  // (args) => body, x -> body: from where its parameters start.
  const arrows = (re) => each(re, (m, body) => {
    let at = back(m.index);
    if (lang === 'js' && code[at - 1] !== ')' || lang === 'js' && /\)\s*:\s*$/.test(tail(pair.get(at - 1) ?? 0, 60))) { // a return type: (a): Promise<X> =>
      const t = tail(pair.get(at - 1) !== undefined ? pair.get(at - 1) : at).match(/\)\s*:\s*[\w$.<>[\]|&\s,'"]*$/);
      if (t) at = at - (at - (pair.get(at - 1) !== undefined ? pair.get(at - 1) : at)) - t[0].length + 1;
    }
    let start;
    if (code[at - 1] === ')') { start = pair.get(at - 1); if (start === undefined) return; } else { const w = tail(at, 80).match(/[A-Za-z_$][\w$]*$/); if (!w) return; start = at - w[0].length; }
    const g = tail(start, 80).match(/<[^<>()]*>\s*$/); if (g && lang === 'js') start -= g[0].length;
    const w = tail(start, 40).match(/(^|[^\w$])(async|static|fn|case|return)?\s*$/);
    if (!w && code[start] === '(') return; // name(args) => body: it has a name
    if (w?.[2] === 'case') return;
    if (w?.[2] && w[2] !== 'return') start -= w[0].length - w[1].length;
    list.push([start, bodyEnd(body)]);
  });
  if (['js', 'cs', 'dart', 'php'].includes(lang) || /\.scala$/i.test(file)) arrows(/=>/g);
  if (/\.(java|groovy)$/i.test(file)) arrows(/->/g);
  if (lang === 'js' || lang === 'php') {
    each(/\bfunction\b\s*[&*]?\s*(\w*)\s*\(/g, (m, after) => {
      const close = pair.get(after - 1);
      if (close === undefined) return;
      const b = code.slice(close + 1, close + 300).match(/^[^{;]*\{/);
      if (b && pair.has(close + b[0].length)) list.push([m.index - (tail(m.index, 12).match(/(?:async|static)\s+$/)?.[0].length || 0), pair.get(close + b[0].length), m[1]]);
    });
  }
  if (lang === 'go') each(/\bfunc\s*\(/g, (m, after) => {
    const close = pair.get(after - 1);
    if (close === undefined || /(^|\n)$/.test(tail(m.index, 1))) return;
    const b = code.slice(close + 1, close + 300).match(/^[ \t]*(?:\((?:[^()]|\([^()]*\))*\)|(?:[\w.*[\]]|<-|(?:interface|struct)\{\})+(?:[ \t]+[\w.*[\]]+)*)?[ \t]*\{/);
    if (b && pair.has(close + b[0].length)) list.push([m.index, pair.get(close + b[0].length)]);
  });
  if (lang === 'cs') each(/\bdelegate\s*(?:\([^()]*\))?\s*\{/g, (m, after) => { if (pair.has(after - 1)) list.push([m.index, pair.get(after - 1)]); });
  if (lang === 'dart') each(/\)\s*(?:async\*?|sync\*)?\s*\{/g, (m, after) => {
    const start = pair.get(m.index);
    if (start !== undefined && /(?:[(,=:[{?]|=>|\breturn)\s*$/.test(tail(start, 20)) && pair.has(after - 1)) list.push([start, pair.get(after - 1)]);
  });
  if (lang === 'c') each(/(?<=(?:[=(,{?:]|\breturn)\s*)\[[^[\]\n]*\]\s*(?:\((?:[^(){};]|\([^()]*\))*\)\s*)?(?:(?:mutable|noexcept|constexpr)\s*|->\s*[\w:<>*&]+\s*)*\{/g, (m, after) => { if (pair.has(after - 1)) list.push([m.index, pair.get(after - 1)]); });
  if (lang === 'rs') each(/(?<==\s*)(?:move\s*)?\|[^|\n]*\|\s*(?:->\s*[\w<>:&]+\s*)?/g, (m, body) => list.push([m.index, bodyEnd(body)]));
  if (lang === 'py') each(/\blambda\b[^:\n]*:/g, (m, body) => list.push([m.index, exprEnd(body)]));
  // val f = { ... }, and a block after a labelled call: test("adds an item") { ... }
  if (/\.(kts?|swift|groovy|gradle|scala)$/i.test(file)) each(/(=\s*|"\s*|\)\s*)\{/g, (m, after) => {
    if (!pair.has(after - 1) || m[1][0] === '=' && /\.scala$/i.test(file)) return;
    if (m[1][0] === '=') { list.push([after - 1, pair.get(after - 1)]); return; }
    let from = m.index; // where the label's call opens
    if (m[1][0] === ')') { from = pair.get(m.index); if (from === undefined || !/^\s*"/.test(code.slice(from + 1, from + 40))) return; }
    const call = m[1][0] === ')' && tail(from, 80).match(/([A-Za-z_][\w.]*)\s*$/)?.[1];
    if (m[1][0] === ')' ? call && !BLOCK_WORDS.test(call) : /(?:^|\n)[ \t]*"[^"\n]*$/.test(tail(m.index))) list.push([after - 1, pair.get(after - 1), '', call || '', m[1][0] === ')' ? from + 1 : tail(m.index).lastIndexOf('\n') + 1 + Math.max(0, m.index - 300)]);
  });
  const out = [];
  const label = (at) => { const m = text.slice(at, at + 200).match(/^\s*(?:[\w$]+\s*[:=]\s*)?(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/); return m && m[2].trim() ? m[2].trim().slice(0, 80) : ''; };
  const words = (callee, l) => [callee, l && `"${l}"`].filter(Boolean).join(' ');
  if (lang === 'rb') {
    // Blocks end at the `end` that stands under their first line.
    const lines = code.split('\n'), orig = text.split('\n');
    lines.forEach((l, i) => {
      const m = l.match(/^(\s*)([A-Za-z_][\w.:]*[?!]?)\b.*\bdo\b\s*(?:\|[^|]*\|)?\s*$/), held = l.match(/^\s*(?:scope\s+:)?([A-Za-z_@][\w.]*)\s*(?:=|,)\s*(?:->|lambda\b|proc\b|Proc\.new\b)/);
      if (held) { const at = starts[i] + l.search(/->|lambda\b|proc\b|Proc\.new\b/), b = code.indexOf('{', at); const end = b >= 0 && b < starts[i] + l.length && pair.has(b) ? lineOf(pair.get(b)) : i + 1; out.push({ name: held[1].replace(/^@+/, ''), kind: 'function', line: i + 1, end }); return; }
      if (!m || BLOCK_WORDS.test(m[2])) return;
      let end = i + 1;
      while (end < lines.length && !(/^\s*end\b/.test(lines[end]) && indentOf(lines[end]) <= m[1].length)) end++;
      const l1 = label(starts[i] + m[1].length + m[2].length + (orig[i][m[1].length + m[2].length] === '(' ? 1 : 0)) || orig[i].slice(m[1].length + m[2].length).match(/^[ (]+:?([A-Z][\w:]*|:\w+)/)?.[1] || '';
      if (l1) out.push({ name: words(m[2], l1), kind: 'callback', line: i + 1, end: Math.min(lines.length, end + 1) });
    });
  }
  for (const [start, end, own, call, labelAt] of list) {
    const last = lineOf(end), before = tail(start), put = (name, kind, at = start) => out.push({ name, kind, line: lineOf(at), end: last });
    if (labelAt !== undefined) { const l = label(labelAt); if (l) put(words(call, l), 'callback', labelAt); continue; }
    if (own && !(lang === 'js' && /(^|\n)\s*$|export\s+(default\s+)?$/.test(before))) { put(own, 'function'); continue; }
    if (own) continue; // a plain declaration, found by its line
    // Held by a name: x = ..., x := ..., a.b.c = ..., const x: Type = ..., btn.Click += ...
    let m = before.match(/(?<![=!<>])(?::|\+)?=\s*$/);
    if (m) {
      const left = before.slice(0, m.index).split(/[;{}]\s*|\n\s*\n/).pop();
      const name = (left.match(/\b(?:const|let|var|val|static|final|private|public|internal|lazy)\s+(?:mut\s+)?([A-Za-z_$][\w$]*)\s*:(?!:)/) || left.match(/^\s*([A-Za-z_$][\w$]*)\s*:(?!:)\s*[^\n]*$/) || left.match(/([A-Za-z_$][\w$]*(?:(?:\.|->|::)[A-Za-z_$][\w$]*)*)\s*$/) || [])[1];
      if (name) put(/^(module\.)?exports$/.test(name) && lang === 'js' ? 'default' : lang === 'cs' && /\+/.test(m[0]) ? name : name.split(/\.|->|::/).pop().replace(/^\$/, ''), 'function');
      continue;
    }
    if (/\bexport\s+default\s*$/.test(before)) { put('default', 'function'); continue; }
    // Held by a key: onClose: ..., "add": ..., 'add' => ...
    m = before.match(/(?:^|[{,([\n])\s*(?:([A-Za-z_$][\w$]*)|(["'])[^"'\n]*\2)\s*(?::|=>)\s*$/);
    if (m && ['js', 'py', 'go', 'dart', 'php'].includes(lang)) {
      const key = m[1] || text.slice(start - before.length + m.index, start).match(/(["'])([^"'\n]*)\1/)?.[2];
      if (key) put(key, 'function');
      continue;
    }
    // Given to a call.
    const h = holder(start);
    if (h < 0 || code[h] !== '(') continue;
    const callee = tail(h, 120).match(/([A-Za-z_$][\w$]*(?:(?:\.|::|->|\?\.)[A-Za-z_$][\w$]*)*)\s*(?:<[^()]*>)?\s*$/)?.[1];
    if (!callee || BLOCK_WORDS.test(callee) || callee === 'function') continue;
    const l = label(h + 1);
    if (l) out.push({ name: words(callee, l), kind: 'callback', line: lineOf(h), end: last, call: lineOf(h) });
    else if (last - lineOf(start) >= 2) out.push({ name: `${callee} callback`, kind: 'callback', line: lineOf(start), end: last, call: lineOf(h), plain: true });
  }
  const funcs = found.filter((s) => ['function', 'method', 'constructor'].includes(s.kind) && !(lang === 'dart' && s.name === 'main'));
  const taken = new Map(found.map((s) => [s.line, s])), keep = [];
  for (const u of out.sort((a, b) => a.line - b.line || b.end - a.end)) {
    const route = taken.get(u.call ?? u.line);
    if (route?.kind === 'route') { route.end = Math.max(route.end, u.end); continue; } // the route's own handler
    if (taken.has(u.line)) continue;
    const nested = funcs.some((o) => o.line <= u.line && o.end >= u.end);
    if (nested && (u.plain || u.line === u.end)) continue;
    const s = { name: u.name, kind: u.kind, line: u.line, end: u.end, indent: 0 };
    if (nested) s.nested = true;
    taken.set(u.line, s); keep.push(s);
  }
  return keep;
}

// The definitions in one file's text.
export function scanText(text, file) {
  const lines = text.split('\n');
  if (CONFIG_EXT.test(file)) {
    const keys = configKeys(lines, file);
    for (const k of keys) { k.end = k.line; k.hash = hash(lines[k.line - 1].trim()); k.doc = redact(docAbove(lines, k.line - 1), file); k.calls = []; k.words = []; delete k.indent; }
    keys.unshift({ name: path.basename(file), kind: 'file', line: 1, end: lines.length, hash: hash(text), doc: '', calls: [], words: [] });
    return keys;
  }
  const found = [], js = /\.(m?[jt]sx?|cjs)$/i.test(file), c = C_FILE.test(file);
  if (c) for (const d of cDefs(text)) found.push({ ...d, indent: indentOf(lines[d.line - 1]) });
  for (let i = c ? lines.length : 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.length > 400 || !l.trim() || lineComment.test(l) && !/^\s*create\s/i.test(l)) continue;
    let d = defAt(l, file);
    if (js && (!d || d[1] === 'const')) d = tsDef(lines, i) || d;
    // describe('x', function () { is a call given a function, not a method called describe.
    if (js && d?.[1] === 'method' && /(?:\bfunction\b[\s*]*\w*\s*\([^()]*\)|=>)\s*\{\s*$/.test(l) && !/^\s*[\w$#\s]+=/.test(l)) d = null;
    if (d) found.push({ name: d[0], kind: d[1], line: i + 1, indent: indentOf(l), open: d[2] });
  }
  // A constructor-shaped line counts only when its class is defined in the same file (Dart
  // widget trees are full of `Text(` lines at shallow indents).
  const classes = new Set(found.filter((x) => x.kind === 'class').map((x) => x.name));
  for (let k = found.length - 1; k >= 0; k--) if (found[k].kind === 'constructor' && !classes.has(found[k].name.split('.')[0])) found.splice(k, 1);
  // Where a definition ends. Brace languages: where its braces balance again, counted from its
  // first line (strings and comments left out), so `}) {` closing a parameter list doesn't end it.
  // Python, or a definition with no brace in its first lines: when the code returns to its indent.
  const py = /\.py$/i.test(file);
  for (let k = 0; k < found.length; k++) {
    const s = found[k];
    let end = lines.length;
    if (c) end = s.end;
    else if (s.kind === 'route' || s.kind === 'key' || s.kind === 'table' && !/\(/.test(lines[s.line - 1])) end = s.line;
    else if (!py && (end = s.open ? braceEnd(lines, s.open[0], js, s.open[1]) : braceEnd(lines, s.line - 1, js)) > 0) { /* found */ }
    else if (/;\s*$/.test(lines[s.line - 1]) && !py) end = s.line;
    else {
      end = lines.length;
      for (let j = py ? signatureEnd(lines, s.line - 1) : s.line; j < lines.length; j++) {
        const l = lines[j];
        if (!l.trim() || indentOf(l) > s.indent || lineComment.test(l) && indentOf(l) >= s.indent) continue;
        if (!py && /^\s*[}\])]/.test(l)) { end = j + 1; break; }
        if (/^\s*(else|elif|except|finally|catch)\b/.test(l)) continue;
        end = j; break;
      }
    }
    while (end > s.line && !lines[end - 1].trim()) end--;
    s.end = end;
  }
  // Inside a method, a line shaped like a constructor is a call to one (Dart's `const _AddOption(`
  // in a widget tree), not a definition.
  const inBody = (s) => found.some((o) => o !== s && (o.kind === 'method' || o.kind === 'function') && !classes.has(o.name) && o.line < s.line && o.end >= s.line);
  for (let k = found.length - 1; k >= 0; k--) {
    const s = found[k];
    if ((s.kind === 'constructor' || s.kind === 'method' && classes.has(s.name)) && inBody(s)) found.splice(k, 1);
  }
  // `name = (...) => ...` is a method only as a field of a class, not an assignment in a function.
  for (let k = found.length - 1; k >= 0; k--) {
    const s = found[k];
    if (s.kind !== 'field') continue;
    const around = found.filter((o) => o !== s && o.line < s.line && o.end >= s.line).sort((a, b) => b.line - a.line)[0];
    if (around?.kind === 'class') s.kind = 'method'; else found.splice(k, 1);
  }
  // A helper defined inside another function is rarely what a question is about.
  for (const s of found) {
    if (found.some((o) => o !== s && o.line < s.line && o.end >= s.line && o.kind !== 'class' && s.kind !== 'method')) s.nested = true;
  }
  found.push(...unnamedFunctions(text, file, found));
  found.sort((a, b) => a.line - b.line);
  for (const s of found) {
    const body = lines.slice(s.line - 1, s.end);
    // The hash is of the code alone: a comment edit doesn't make a fact about it stale.
    s.hash = hash(codeOnly(body, py).join(py ? '\n' : ''));
    s.doc = redact(docAbove(lines, (s.top || s.line) - 1), '.md');
    if (s.kind === 'callback') s.name = redact(s.name);
    const calls = new Set(), words = new Set();
    for (const b of body.length > 1 ? body.slice(1) : body) {
      if (lineComment.test(b)) continue;
      for (const m of b.matchAll(/([A-Za-z_$][\w$]*)\s*\(/g)) if (!KEYWORDS.has(m[1]) && m[1] !== s.name) calls.add(m[1]);
      for (const m of b.matchAll(/[A-Za-z_$][\w$]{3,}/g)) for (const w of tokens(splitWords(m[0]))) if (w.length > 2) words.add(lightStem(w));
    }
    s.calls = [...calls].slice(0, 16);
    s.words = [...words].slice(0, 40);
  }
  for (const s of found) { delete s.indent; delete s.open; delete s.top; }
  // The file itself, for code outside any definition (scripts, configs, migrations): found by its
  // name and the comment at its top.
  const head = [];
  for (const l of lines.slice(0, 30)) { if (/^#!/.test(l) || !l.trim() && !head.length) continue; const m = l.match(lineComment); if (!m) break; if (m[1]) head.push(m[1]); }
  const inDefs = new Set();
  for (const s of found) for (let i = s.line; i <= s.end; i++) inDefs.add(i);
  const words = new Set();
  lines.forEach((l, i) => { if (inDefs.has(i + 1) || lineComment.test(l)) return; for (const m of l.matchAll(/[A-Za-z_$][\w$]{3,}/g)) for (const w of tokens(splitWords(m[0]))) if (w.length > 2) words.add(lightStem(w)); });
  found.unshift({ name: path.basename(file), kind: 'file', line: 1, end: lines.length, hash: hash(text), doc: head.join(' ').replace(/\s+/g, ' ').slice(0, 300), calls: [], words: [...words].slice(0, 60) });
  return found;
}

const cacheFile = (brain) => path.join(brain.dir, '.index', 'code.json');

// brain/.index/, which ignores itself: brains made before it existed have no .gitignore line for it,
// and a generated index must never be committed.
export function indexDir(brain) {
  const dir = path.join(brain.dir, '.index');
  fs.mkdirSync(dir, { recursive: true });
  const gi = path.join(dir, '.gitignore');
  if (!fs.existsSync(gi)) fs.writeFileSync(gi, '# generated by neurolane: never commit\n*\n');
  return dir;
}

// The repo's code index, rescanning only files that changed. { files: { rel: { size, mtime, syms } } }
// quick: re-check only the files already indexed (no listing of the repo: git ls-files across
// submodules costs ~100 ms on a big repo). For the prompt hook; new files join at the next full load.
export function loadCodeIndex(brain, { files, quick = false } = {}) {
  if (brain._code) return brain._code;
  let cache;
  try { cache = JSON.parse(fs.readFileSync(cacheFile(brain), 'utf8')); } catch { cache = null; }
  if (!cache || cache.format !== FORMAT) cache = { format: FORMAT, files: {} };
  const list = (files || (quick && Object.keys(cache.files).length ? Object.keys(cache.files) : codeFiles(brain))).filter((f) => CODE_EXT.test(f));
  const keep = {};
  // Names that left the code, with when this checkout noticed: kept a few hours, so a hook that
  // runs after some other command already rescanned still sees what the last edit removed.
  const now = Date.now(), removedAt = Object.create(null);
  for (const [k, t] of Object.entries(cache.removed || {})) if (now - t < 6 * 3600_000) removedAt[k] = t;
  const removed = { add: (k) => { removedAt[k] = now; } };
  let dirty = false;
  for (const rel of new Set(list)) {
    let st;
    try { st = fs.statSync(path.join(brain.root, rel)); } catch { continue; }
    if (!st.isFile() || st.size > MAX_BYTES) continue;
    const prev = cache.files[rel];
    if (prev && prev.size === st.size && prev.mtime === Math.floor(st.mtimeMs)) { keep[rel] = prev; continue; }
    let syms = [];
    try { syms = scanText(fs.readFileSync(path.join(brain.root, rel), 'utf8'), rel); } catch { /* unreadable: no symbols */ }
    keep[rel] = { size: st.size, mtime: Math.floor(st.mtimeMs), syms };
    if (prev) for (const x of prev.syms) if (!syms.some((y) => y.name === x.name)) removed.add(x.name);
    dirty = true;
  }
  for (const [rel, prev] of Object.entries(cache.files)) if (!keep[rel]) { removed.add(rel); for (const x of prev.syms) removed.add(x.name); }
  if (Object.keys(cache.files).length !== Object.keys(keep).length) dirty = true;
  const out = { format: FORMAT, gen: dirty || !cache.gen ? hash(`${Date.now()}:${Math.random()}`) : cache.gen, files: keep, removed: removedAt };
  if (!cache.gen) dirty = true;
  if (dirty) {
    try { indexDir(brain); fs.writeFileSync(cacheFile(brain), JSON.stringify(out)); } catch { /* read-only checkout: work from memory */ }
  }
  Object.defineProperty(brain, '_code', { value: out, writable: true, configurable: true, enumerable: false });
  return out;
}

export const hasCodeIndex = (brain) => fs.existsSync(cacheFile(brain));

// Build the index in a detached process (`neurolane index`), once: hooks never wait for a cold build.
export function buildCodeIndexInBackground(brain) {
  try {
    const lock = path.join(indexDir(brain), 'building');
    if (fs.existsSync(lock) && Date.now() - fs.statSync(lock).mtimeMs < 10 * 60e3) return;
    fs.writeFileSync(lock, String(process.pid));
    const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'neurolane.mjs');
    spawn(process.execPath, [cli, 'index', '--quiet'], { cwd: brain.root, detached: true, stdio: 'ignore', env: { ...process.env, NEUROLANE_BRAIN: brain.dir } }).unref();
  } catch { /* the lines just appear later */ }
}

// The repo's files (repoFiles: the product, submodules included). repoFiles leaves brain/ out (it
// is the brain, not the product), but a neuron may own code there, as neurolane's own engine does:
// those files count when a neuron's paths name them. One git call when there are no submodules.
function codeFiles(brain) {
  const globs = [];
  for (const n of brain.loadNodes().values()) for (const p of n.receptors?.paths || []) { const g = parseWeighted(p, 1).term; if (g.startsWith('brain/')) globs.push(g); }
  const files = repoFiles(brain);
  if (!globs.length) return files;
  const own = (brain.git(['ls-files', '--cached', '--others', '--exclude-standard', 'brain']) || '').split('\n').filter((f) => f && globs.some((g) => globMatch(g, f)));
  return files.concat(own);
}

// Every symbol as a flat list: { name, kind, file, line, end, doc, calls, words, hash }.
export function allSymbols(code) {
  if (code._all) return code._all;
  const all = [];
  for (const [file, f] of Object.entries(code.files)) for (const s of f.syms) all.push({ ...s, file });
  Object.defineProperty(code, '_all', { value: all, enumerable: false });
  return all;
}

export function symbolsNamed(code, name) {
  if (!code._byName) {
    const m = new Map();
    for (const s of allSymbols(code)) { if (!m.has(s.name)) m.set(s.name, []); m.get(s.name).push(s); }
    Object.defineProperty(code, '_byName', { value: m, enumerable: false });
  }
  return code._byName.get(name) || [];
}

// Which live neurons own a file: their path receptors and file refs. Rules are compiled once,
// exact paths go in a map, and a glob is tried only on paths that start with its literal prefix:
// a prompt on a 6,000-file repo used to spend 1.5 s here.
function ownerRules(idx) {
  if (!idx._owners) {
    const rules = [], exact = new Map(), byId = new Map();
    const add = (g, id) => {
      g = String(g).replace(/\\/g, '/');
      const cut = g.search(/[*?[{]/);
      if (cut < 0) (exact.get(g) || exact.set(g, new Set()).get(g)).add(id);
      const r = { g, id, prefix: cut < 0 ? g : g.slice(0, cut) };
      rules.push(r);
      (byId.get(id) || byId.set(id, []).get(id)).push(r);
    };
    for (const n of Object.values(idx.nodes)) {
      if (['obsolete', 'archived'].includes(n.lifecycle)) continue;
      for (const p of n.receptors?.paths || []) add(parseWeighted(p, 1).term, n.id);
      for (const r of n.refs || []) { const p = String(r).split('#')[0]; if (p && !/^[a-z]+:\/\//i.test(p) && !p.startsWith('eco:')) add(p, n.id); }
    }
    Object.defineProperty(idx, '_owners', { value: { rules, exact, byId, memo: new Map(), files: new Map() }, enumerable: false });
  }
  return idx._owners;
}
const ruleHits = (r, rel) => rel.startsWith(r.prefix) && (r.g === rel || globMatch(r.g, rel));
export function ownersOf(idx, rel) {
  const o = ownerRules(idx);
  if (!o.memo.has(rel)) o.memo.set(rel, [...new Set(o.rules.filter((r) => ruleHits(r, rel)).map((r) => r.id))]);
  return o.memo.get(rel);
}
// The indexed files one neuron owns: only its own rules, tried on each file.
export function filesOwnedBy(idx, code, id) {
  const o = ownerRules(idx);
  if (!o.files.has(id)) {
    const mine = o.byId.get(id) || [];
    o.files.set(id, new Set(mine.length ? Object.keys(code.files).filter((f) => mine.some((r) => ruleHits(r, f))) : []));
  }
  return o.files.get(id);
}

// The text a symbol is found by: its name (split into words, twice), its file's name, its
// comment, and the words its body uses.
export function symbolParts(s) {
  const base = path.basename(s.file).replace(/\.[^.]+$/, '');
  return [[splitWords(s.name), 3], [splitWords(base), 1], [s.doc || '', 1], [s.words.join(' '), 0.15]];
}
export { splitWords };
// Source the index reads definitions from (config files, whose keys it also reads, are text).
export const isCodeFile = (f) => CODE_EXT.test(f) && !CONFIG_EXT.test(f);
