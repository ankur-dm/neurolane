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

// The scanner's own source decides the cache format: a change to how code is read rescans every file.
const FORMAT = hash(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8'));
const MAX_BYTES = 400_000; // generated or minified files say nothing useful and cost a lot to scan
export const CODE_EXT = /\.(m?[jt]sx?|cjs|py|java|kt|kts|scala|groovy|dart|go|rs|rb|php|cs|swift|c|cc|cpp|h|hpp|sql|gradle|sh|bash|exs?|lua|vue|svelte|astro|ya?ml|properties|toml)$/i;
// Files that hold no code: data, docs, assets, locks. Any other type the scanner can't read is
// counted and reported by `index` and `ask`, so a gap is never mistaken for "not in the repo".
const NOT_SOURCE = /\.(md|mdx|markdown|rst|txt|adoc|json|jsonc|json5|jsonl|lock|sum|mod|csv|tsv|xml|html?|css|s[ac]ss|less|svg|png|jpe?g|gif|webp|ico|bmp|pdf|woff2?|ttf|otf|eot|mp[34]|wav|zip|gz|tar|jar|keystore|pem|crt|key|snap|map|log|patch|diff|editorconfig|cfg|conf|ini|env|example|template|tmpl|po|pot|mo|arb|plist|bin|dat|db|sqlite)$/i;
// Components with a <script> block: that block is read as TypeScript, the markup is left out.
const SCRIPT_BLOCK = /\.(vue|svelte|astro)$/i;
// Config files: their keys are indexed (app.jwt.expiry-ms), never their values.
const CONFIG_EXT = /\.(ya?ml|properties|toml)$/i;

// Words that look like a call or a definition but never are.
const KEYWORDS = new Set('if for while switch catch return function typeof new else do try throw await yield super this import export from case delete void sizeof synchronized assert print println elif lambda with match'.split(' '));

const SHELL_DEF = /^\s*(?:function\s+)?([A-Za-z_][\w-]*)\s*\(\)\s*\{/;
// Definition patterns, most specific first. Each returns [name, kind] or null for one line.
const DEFS = [
  // JS/TS
  [/^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*(?:<[^()]*>)?\s*\(/, 'function'],
  [/^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, 'class'],
  [/^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/, 'function'],
  [/^\s*(?:export\s+)?(?:interface|type|enum|typedef)\s+(_?[A-Z][\w$]*)/, 'type'],
  // Python
  [/^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/, 'function'],
  [/^\s*class\s+([A-Za-z_]\w*)\s*[(:]/, 'class'],
  // Go
  [/^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*[([]/, 'function'],
  [/^\s*type\s+([A-Za-z_]\w*)(?:\[[^\]]*\])?\s+(?:struct|interface|func)\b/, 'type'],
  // Rust, Kotlin, Swift
  [/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:default\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?(?:extern\s+(?:"[^"]*"\s+)?)?fn\s+([A-Za-z_]\w*)/, 'function'],
  // Shell: name() {  or  function name {
  [SHELL_DEF, 'function'], // only in shell scripts: elsewhere `Name() {` is a constructor or method
  [/^\s*(?:(?:public|private|protected|internal|open|override|suspend|inline|operator|static|final|abstract|tailrec|infix|external|actual|expect)\s+)*fun\s+(?:<[^>]*>\s*)?(?:[\w.]+\.)?([A-Za-z_]\w*)\s*\(/, 'function'],
  [/^\s*(?:@\w+(?:\([^)]*\))?\s+)*(?:(?:public|private|internal|open|fileprivate|static|class|final|override|mutating|nonmutating|isolated|nonisolated|async|infix|prefix|postfix)\s+)*func\s+([A-Za-z_]\w*)/, 'function'],
  // Java, C#, Kotlin, Dart, Scala classes
  [/^\s*(?:@\w+(?:\([^)]*\))?\s+)*(?:(?:public|private|protected|internal|abstract|final|sealed|static|open|data|partial|base|interface|mixin|inline|value|enum|annotation|fun|readonly|public|unsafe|actual|expect|indirect|fileprivate)\s+)*(?:class|interface|@interface|enum|record|object|struct|mixin|trait|extension|protocol|actor)\s+(_?[A-Z]\w*)/, 'class'],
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
  [/^\s{1,8}(?:(?:public|protected|abstract|default|static|override|Future<[^>]*>|Stream<[^>]*>|[A-Z][\w.]*(?:<[^()]*>)?(?:\[\])*\??|<[^()]*>|void|int|long|double|float|bool|boolean|String|num|dynamic)\s+)+([a-z_]\w*)\s*\([^=]*\)\s*(?:throws\s+[\w.,\s]+)?;\s*$/, 'method'],
  // Constants: static final int MAX = 3;  const val LIMIT = 5;  static const timeout = ...
  [/^\s*(?:(?:public|private|protected|internal)\s+)?(?:static\s+final|final\s+static|const\s+val|static\s+const)\s+(?:[\w<>\[\],?]+\s+)?([A-Za-z_]\w*)\s*=/, 'const'],
  // Dart top-level values (Riverpod providers and the like): final themeProvider = ...
  [/^(?:final|const|late\s+final)\s+(?:[\w<>?,]+\s+)?([a-z_]\w*)\s*=/, 'const'],
];
// JS/TS module-level values that aren't functions: export const AppShell = lazy(...), export const LIMITS = {...}
const JS_CONST = /^export\s+(?:const|let)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=/;

// A method in a C-like language: modifiers or a return type, then name(...), not ending in ";".
const METHOD = /^\s*(?:@\w+(?:\([^)]*\))?\s+)*(?:(?:public|private|protected|internal|static|final|abstract|override|async|synchronized|virtual|Future<[^>]*>|Stream<[^>]*>|<[^()]*>|[A-Za-z_][\w.]*(?:<[^()]*>)?(?:\[\])*\??)\s+)+([a-z_]\w*)\s*\([^;]*$/;
// C#, C and C++ name functions with a capital too; C# has expression bodies (=> x;).
const METHOD_ANY = /^\s*(?:\[[^\]]*\]\s*)*(?:(?:public|private|protected|internal|static|final|abstract|override|async|virtual|sealed|partial|extern|unsafe|new|inline|constexpr|const|unsigned|struct|[A-Za-z_][\w.:]*(?:<[^()]*>)?(?:\[,*\])*\??)[\s*&]+)+([A-Za-z_]\w*)\s*(?:<[^()]*>)?\s*\((?:[^;]*$|.*\)\s*(?:where\s[^{]*)?=>.*;\s*$)/;
// A C++ member defined outside its class: int Pay::charge(int x) {
const CPP_MEMBER = /^(?:[\w:<>,*&\s]+[\s*&]+)?(?:\w+(?:<[^()]*>)?::)+(~?\w+)\s*\([^;]*$/;
// Languages whose definitions look like no other's: tried first, and alone, for their files.
const OWN = [
  [/\.rb$/i, [[/^\s*def\s+(?:self\.|[A-Za-z_]\w*\.)?([A-Za-z_]\w*[?!=]?)(?=[\s(;]|$)/, 'function'], [/^\s*(?:class|module)\s+(?:\w+::)*([A-Z]\w*)/, 'class'], [/^\s*([A-Z][A-Z0-9_]+)\s*=(?!=)/, 'const']]],
  [/\.exs?$/i, [[/^\s*def(?:p|macrop?|guardp?)?\s+([a-z_]\w*[?!]?)/, 'function'], [/^\s*def(?:module|protocol|impl)\s+(?:\w+\.)*([A-Z]\w*)/, 'class']]],
  [/\.lua$/i, [[/^\s*(?:local\s+)?function\s+(?:\w+[.:])*([A-Za-z_]\w*)\s*\(/, 'function'], [/^\s*(?:local\s+)?(?:\w+\.)*([A-Za-z_]\w*)\s*=\s*function\s*\(/, 'function']]],
  [/\.php$/i, [[/^\s*(?:(?:public|private|protected|static|final|abstract)\s+)*function\s+&?\s*([A-Za-z_]\w*)\s*\(/, 'function'], [/^\s*(?:(?:final|abstract|readonly)\s+)*(?:class|interface|trait|enum)\s+([A-Za-z_]\w*)/, 'class'], [/^\s*(?:(?:public|private|protected|final)\s+)*const\s+(?:\w+\s+)?([A-Z_]\w*)\s*=/, 'const']]],
  [/\.rs$/i, [[/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:unsafe\s+)?(?:auto\s+)?(?:struct|enum|trait|union)\s+([A-Za-z_]\w*)/, 'class'], [/^\s*macro_rules!\s*([A-Za-z_]\w*)/, 'function'], [/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:const|static)\s+([A-Z][A-Z0-9_]*)\s*:/, 'const']]],
];
OWN.push([/\.py$/i, [[/^([A-Z][A-Z0-9_]+)\s*(?::[^=]+)?=(?!=)/, 'const']]], [/\.scala$/i, [[/^\s*(?:(?:override|private|protected|final|implicit|inline|lazy)(?:\[\w+\])?\s+)*def\s+([A-Za-z_]\w*)/, 'function']]],
  [/\.(c|cc|cpp|h|hpp)$/i, [[/^\s*(?:typedef\s+)?(?:struct|class|union|enum(?:\s+class)?)\s+([A-Za-z_]\w*)\s*(?:final\s*)?(?::[^;]*)?\{?\s*$/, 'class']]]);
// Of those, the languages whose files need none of the shared patterns.
const ONLY_OWN = /\.(rb|exs?|lua|php)$/i;
const NO_BRACES = /\.(py|rb|exs?|lua)$/i;
// A JS class method or object method: name(args) {
// TypeScript adds modifiers, generics, a return type, and parameter lists over several lines, so the
// brackets are followed to their end: what comes after them says whether this is a definition.
const JS_FAMILY = /\.(m?[jt]sx?|cjs|cts)$/i;
const JS_MEMBER = /^(\s+)(?:(?:public|private|protected|static|async|override|abstract|readonly|declare|accessor|get|set)\s+)*\*?\s*#?([A-Za-z_$][\w$]*)\s*\??\s*(?:<[^()]*>)?\s*\(/;
const JS_FIELD_FN = /^(\s+)(?:(?:public|private|protected|static|override|readonly|declare)\s+)*#?([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:<[^()]*>\s*)?(?:\(|[A-Za-z_$][\w$]*\s*=>)/;
const JS_CONST_FN = /^\s*(?:export\s+)?(?:default\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:<[^()]*>\s*)?\(/;
// What follows a closed parameter list: 'body' ({, or a return type then {), 'arrow' (=>),
// 'decl' (a return type then ; or the line's end) or '' (an ordinary call).
function afterParams(rest) {
  let t = rest.replace(/^\s+/, '');
  if (t.startsWith('{')) return 'body';
  if (t.startsWith('=>')) return 'arrow';
  if (!t.startsWith(':')) return '';
  let depth = 0, seen = false;
  t = stripStrings(t);
  for (let k = 1; k < t.length; k++) {
    const c = t[k];
    if (c === '=' && t[k + 1] === '>') { if (depth === 0 && seen && !/\)\s*$/.test(t.slice(1, k))) return 'arrow'; k++; continue; }
    if (c === '{' && depth === 0 && seen && !/[|&:<,]\s*$/.test(t.slice(0, k))) return 'body';
    if ('([{<'.includes(c)) { depth++; seen = true; continue; }
    if (')]}>'.includes(c)) { depth--; if (depth < 0) return ''; continue; }
    if (depth === 0 && c === ';') return seen ? 'decl' : '';
    if (depth === 0 && c === '\n' && seen && !/[|&:]\s*$/.test(t.slice(0, k)) && !/^\s*[|&{]/.test(t.slice(k + 1))) return 'decl';
    if (/\S/.test(c)) seen = true;
  }
  return seen && depth === 0 ? 'decl' : '';
}
function jsDef(lines, i) {
  const l = lines[i];
  const from = (m, name, kind) => {
    const at = m[0].length - 1;
    if (l[at] !== '(') return { name, kind, how: 'arrow' }; // x => ...
    const text = lines.slice(i, i + 60).join('\n'), inner = bracketed(text, at);
    return inner == null ? null : { name, kind, how: afterParams(text.slice(at + inner.length + 2)) };
  };
  let m = l.match(JS_CONST_FN);
  if (m) { const d = from(m, m[1], 'function'); if (d?.how === 'arrow') return d; }
  m = l.match(JS_MEMBER);
  if (m && !KEYWORDS.has(m[2])) { const d = from(m, m[2], 'method'); if (d && (d.how === 'body' || d.how === 'decl')) return d; }
  m = l.match(JS_FIELD_FN);
  if (m && !KEYWORDS.has(m[2])) { const d = from(m, m[2], 'method'); if (d?.how === 'arrow') return { ...d, how: 'field' }; }
  return null;
}
// Routes: Spring, JAX-RS, Express/Fastify/Koa, Flask/FastAPI, Gin/Echo.
// Each with the languages it belongs to, and a route path must start with "/" (a dict's
// r.get('monthly') is not a route).
const ROUTES = [
  [/@(Get|Post|Put|Delete|Patch|Request)Mapping\s*\(\s*(?:value\s*=\s*|path\s*=\s*)?["']([^"']*)["']/, /\.(java|kt|kts|groovy|scala)$/i],
  [/\b(?:app|router|server|api|routes)\.(get|post|put|delete|patch|all)\s*\(\s*["'`]([^"'`]+)["'`]/i, /\.(m?[jt]sx?|cjs)$/i],
  [/@(?:app|router|bp|api|blueprint)\.(get|post|put|delete|patch|route)\s*\(\s*["']([^"']+)["']/i, /\.py$/i],
  // NestJS, ASP.NET, Rust (Actix, Rocket), Symfony attributes; Laravel and Rails route files.
  [/^\s*@(Get|Post|Put|Delete|Patch|All)\(\s*(?:["'`]([^"'`]*)["'`])?\s*\)/, /\.tsx?$/i, true],
  [/^\s*\[(?:Http)?(Get|Post|Put|Delete|Patch|Route)\s*\(\s*"([^"]*)"/, /\.cs$/i, true],
  [/\.Map(Get|Post|Put|Delete|Patch)\s*\(\s*"([^"]*)"/, /\.cs$/i, true],
  [/^\s*#\[(get|post|put|delete|patch)\s*\(\s*"([^"]*)"/, /\.rs$/i],
  [/^\s*#\[(Route)\s*\(\s*(?:path:\s*)?["']([^"']*)["']/, /\.php$/i],
  [/\bRoute::(get|post|put|delete|patch|any)\s*\(\s*["']([^"']*)["']/, /\.php$/i, true],
  [/^\s*(get|post|put|delete|patch)\s+["']([^"']+)["']\s*(?:,|=>)/, /routes[\w/]*\.rb$/i, true],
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

function defAt(line, ext, lines = [line], i = 0) {
  const own = OWN.find(([re]) => re.test(ext));
  if (own) for (const [re, kind] of own[1]) { const m = line.match(re); if (m) return [m[1], kind]; }
  if (ONLY_OWN.test(ext)) return routeAt(line, ext);
  for (const [re, kind] of DEFS) { if (re === SHELL_DEF && !/\.(sh|bash|zsh)$/i.test(ext)) continue; const m = line.match(re); if (m && !KEYWORDS.has(m[1])) return [m[1], kind]; }
  if (/\.(java|cs|dart|kt|kts|scala|groovy|swift)$/i.test(ext)) {
    for (const [re, kind] of TYPED) { const m = line.match(re); if (m && !KEYWORDS.has(m[1])) return [m[1], kind]; }
  }
  if (/\.(java|cs)$/i.test(ext)) { // a package-private constructor: OrderService(Repo r) {
    const m = line.match(/^\s{1,4}(?:@\w+(?:\([^)]*\))?\s+)*([A-Z]\w*)\s*\([^;]*\)\s*(?:throws\s+[\w.,\s]+)?\{\s*$/);
    if (m) return [m[1], 'constructor'];
  }
  if (/\.(cpp|cc|hpp|h)$/i.test(ext)) { const m = line.match(CPP_MEMBER); if (m && !/^\s*(return|throw|new|delete|else|case)\b/.test(line) && !/=/.test(line.split('(')[0])) return [m[1], 'method']; }
  if (/\.(java|cs|dart|kt|scala|groovy|cpp|cc|c|hpp|h)$/i.test(ext)) {
    const m = line.match(/\.(cs|cpp|cc|c|hpp|h)$/i.test(ext) ? METHOD_ANY : METHOD);
    if (m && !KEYWORDS.has(m[1]) && !/^\s*(return|new|else|throw|await|using|goto|delete|case|typedef|namespace)\b/.test(line) && !/[=]\s*[^=]/.test(line.split('(')[0])) return [m[1], 'method'];
  }
  if (JS_FAMILY.test(ext)) {
    const d = jsDef(lines, i); if (d) return [d.name, d.kind, d.how];
    const c = line.match(JS_CONST); if (c) return [c[1], 'const'];
  }
  return routeAt(line, ext);
}
function routeAt(line, ext) {
  // `bare`: that framework writes paths without the leading slash, relative to a prefix.
  for (const [re, langs, bare] of ROUTES) { if (!langs.test(ext)) continue; const m = line.match(re); if (m && (!m[2] || bare || m[2].startsWith('/'))) return [`${m[1].toUpperCase().replace(/MAPPING$/, '')} ${m[2] ? (m[2].startsWith('/') ? m[2] : `/${m[2]}`) : '/'}`, 'route']; }
  return null;
}

// The code of these lines without comments or whitespace: what a body hash is taken over. String
// contents are kept (a changed rate inside quotes is a changed behaviour); they are only blanked
// on a copy, to find where comments start. Whitespace outside strings is dropped, so re-indenting
// or wrapping a call over two lines leaves the hash alone.
export const HASH_V = 3; // bump when what the hash covers changes: older stamps read as unverified (3: where definitions start and end)
// Where indentation is syntax (Python), each line keeps its indent relative to the first.
function codeOnly(body, indented = false) {
  const out = [], base = indented ? indentOf(body[0] || '') : 0;
  let block = false;
  for (const orig of body) {
    let mask = orig.replace(STR, blank), start = 0; // strings only: also blanking regexes would change stamped hashes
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
// String contents blanked (quotes kept), so braces and comment markers inside them don't count.
// The hash keeps their text: only brace counting and comment finding use this. Same length as l.
const STR = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g;
// A regex literal too: `/` where a value is expected can't be a division, so /[{(]/ or /['"]/ is one
// token (its brackets once ran a function to the end of the file, hiding every one after it).
// Template literals nest (`a ${b ? `c ${d}` : ''}`): three levels are read as one token.
const TEMPLATE = [1, 2].reduce((t) => `\`(?:[^\`\\\\$]|\\\\.|\\$(?!\\{)|\\$\\{(?:[^\`{}]|${t}|\\{[^{}]*\\})*\\})*\``, '`[^`]*`');
const STR_OR_REGEX = new RegExp(`${TEMPLATE}|${STR.source}|${/(?<=(?:^|[(,=:[!&|?{};>]|\breturn)\s*)\/(?![/*])(?:[^\\/[]|\\.|\[(?:[^\]\\]|\\.)*\])+\/\w*/.source}`, 'g');
const blank = (m) => `${m[0]}${'_'.repeat(Math.max(0, m.length - 2))}${m[0]}`;
export function stripStrings(l) { return l.replace(STR_OR_REGEX, blank); }

// A line up to its `//` comment, strings blanked (a `//` inside a block comment doesn't count).
function beforeLineComment(l) { const m = stripStrings(l), c = m.match(/^((?:[^/]|\/(?![/*])|\/\*.*?\*\/)*)\/\//); return c ? c[1] : m; }

// The line (1-based) where a definition starting on line i ends, from its brackets: a block body
// ends where its braces balance, an arrow or expression body (`=> expr;`) at its closing `;`.
// Braces inside the parameter list (Dart named parameters, JS destructuring) don't count. 0 when
// neither shows within the first lines (a declaration, or a language without braces).
function braceEnd(lines, i, noSemi = false) {
  let paren = 0, brace = 0, flat = 0, opened = false, arrow = false, block = false;
  for (let j = i; j < lines.length; j++) {
    let l = lines[j];
    if (block) { const e = l.indexOf('*/'); if (e < 0) continue; l = l.slice(e + 2); block = false; }
    l = stripStrings(l).replace(/\/\*.*?\*\//g, '').replace(/(^|[\s;{}(),])\/\/.*$/, '$1'); // not the // of a regex literal like /\/\//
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
      // Kotlin/Scala expression body: fun f(x: Int): Int = x + 1 (no ; to end it).
      else if (noSemi && c === '=' && !/[=!<>]/.test(l[k - 1] || '') && !/[=>]/.test(l[k + 1] || '') && paren === 0 && brace <= 0 && !opened) { if (!l.slice(k + 1).trim().startsWith('{')) arrow = true; }
    }
    if (noSemi && arrow && paren === 0 && brace <= 0 && !/[=(,.+\-*/&|?:]\s*$/.test(l.trim()) && !/^\s*[.?]/.test(lines[j + 1] || '')) return j + 1;
    // A long parameter list (one per line) isn't a sign of a declaration: count lines from where
    // the brackets close, so a constructor with 20 named parameters still finds its body.
    if (!opened && !arrow) { if (paren === 0) flat++; if (flat > 12 || j - i > 300) return 0; }
  }
  return opened || arrow ? lines.length : 0;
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

// The definitions in one file's text.
export function scanText(text, file) {
  if (SCRIPT_BLOCK.test(file)) {
    // Only the script (and Astro's --- block) is code; blank the rest, keeping line numbers.
    let on = false, fence = 0;
    const kept = text.split('\n').map((l, i) => {
      if (/\.astro$/i.test(file) && /^---\s*$/.test(l)) { fence++; on = fence === 1; return ''; }
      if (/<script\b[^>]*>/i.test(l)) { on = !/<\/script>/i.test(l); const m = l.match(/<script\b[^>]*>(.*?)(?:<\/script>|$)/i); return m[1]; }
      if (/<\/script>/i.test(l)) { on = false; return ''; }
      return on ? l : '';
    });
    const syms = scanText(kept.join('\n'), `${file}.ts`);
    syms[0].name = path.basename(file);
    return syms;
  }
  const lines = text.split('\n');
  if (CONFIG_EXT.test(file)) {
    const keys = configKeys(lines, file);
    for (const k of keys) { k.end = k.line; k.hash = hash(lines[k.line - 1].trim()); k.doc = docAbove(lines, k.line - 1); k.calls = []; k.words = []; delete k.indent; }
    keys.unshift({ name: path.basename(file), kind: 'file', line: 1, end: lines.length, hash: hash(text), doc: '', calls: [], words: [] });
    return keys;
  }
  const found = [];
  const cLike = !/\.(py|sh|bash|rb|sql|exs?|lua)$/i.test(file);
  let inBlock = false;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    // Inside a block comment (a javadoc line with no leading *), prose can look like a definition.
    const wasIn = inBlock;
    if (cLike && (inBlock || l.includes('/*'))) {
      // A `/*` after `//` opens nothing (a route like /files/* named in a line comment hid the rest of a file).
      const m = inBlock ? stripStrings(l) : beforeLineComment(l);
      for (let k = 0; ;) { const at = m.indexOf(inBlock ? '*/' : '/*', k); if (at < 0) break; inBlock = !inBlock; k = at + 2; }
    }
    if (wasIn) continue;
    if (l.length > 400 || !l.trim() || lineComment.test(l) && !/^\s*create\s/i.test(l)) continue;
    const d = defAt(l, file, lines, i);
    // Go methods: the receiver's variable and type (func (c *Command) Run(...)), so a call c.Run()
    // inside another method of Command can be tied to this one.
    const gr = /\.go$/i.test(file) && l.match(/^func\s*\(\s*(\w+)?\s*\*?\s*([A-Za-z_]\w*)/);
    if (d) found.push({ name: d[0], kind: d[1], line: i + 1, indent: indentOf(l), ...(d[2] ? { how: d[2] } : {}), ...(gr ? { member: true, recvType: gr[2], ...(gr[1] ? { recvVar: gr[1] } : {}) } : {}) });
  }
  // A constructor-shaped line counts only when its class is defined in the same file (Dart
  // widget trees are full of `Text(` lines at shallow indents).
  const classes = new Set(found.filter((x) => x.kind === 'class').map((x) => x.name));
  for (let k = found.length - 1; k >= 0; k--) if (found[k].kind === 'constructor' && !classes.has(found[k].name.split('.')[0])) found.splice(k, 1);
  // Where a definition ends. Brace languages: where its braces balance again, counted from its
  // first line (strings and comments left out), so `}) {` closing a parameter list doesn't end it.
  // Python, or a definition with no brace in its first lines: when the code returns to its indent.
  const py = /\.py$/i.test(file), noBraces = NO_BRACES.test(file);
  for (let k = 0; k < found.length; k++) {
    const s = found[k];
    let end = lines.length;
    if (s.kind === 'route' || s.kind === 'key' || s.kind === 'table' && !/\(/.test(lines[s.line - 1])) end = s.line;
    else if (s.how === 'decl') { const t = lines.slice(s.line - 1, s.line + 60).join('\n'), o = t.indexOf('('), inner = bracketed(t, o); end = s.line + (inner == null ? 0 : inner.split('\n').length - 1); }
    else if (!noBraces && (end = braceEnd(lines, s.line - 1, /\.(kt|kts|scala)$/i.test(file))) > 0) { /* found */ }
    else if (/;\s*$/.test(lines[s.line - 1]) && !noBraces) end = s.line;
    else {
      end = lines.length;
      // A header over several lines (def f(\n    a,\n) -> T:) ends where its brackets close.
      let from = s.line;
      if (py) {
        let depth = 0;
        for (let j = s.line - 1; j < Math.min(lines.length, s.line + 60); j++) {
          for (const ch of stripStrings(lines[j]).replace(/#.*$/, '')) { if ('([{'.includes(ch)) depth++; else if (')]}'.includes(ch)) depth--; }
          if (depth <= 0) { from = j + 1; break; }
        }
      }
      for (let j = from; j < lines.length; j++) {
        const l = lines[j];
        if (!l.trim() || indentOf(l) > s.indent || lineComment.test(l) && indentOf(l) >= s.indent) continue;
        if (!py && /^\s*[}\])]/.test(l)) { end = j + 1; break; }
        if (/^\s*(else|elif|except|finally|catch|elsif|rescue|ensure|after)\b/.test(l)) continue;
        if (noBraces && !py && /^\s*end\b/.test(l)) { end = j + 1; break; }
        end = j; break;
      }
    }
    while (end > s.line && !lines[end - 1].trim()) end--;
    s.end = end;
    const body = lines.slice(s.line - 1, s.end);
    // The hash is of the code alone: a comment edit doesn't make a fact about it stale.
    s.hash = hash(codeOnly(body, py).join(py ? '\n' : ''));
    s.doc = docAbove(lines, s.line - 1);
    const calls = new Set(), words = new Set();
    for (const b of body.slice(1)) {
      if (lineComment.test(b)) continue;
      for (const m of b.matchAll(/([A-Za-z_$][\w$]*)\s*\(/g)) if (!KEYWORDS.has(m[1]) && m[1] !== s.name) calls.add(m[1]);
      for (const m of b.matchAll(/[A-Za-z_$][\w$]{3,}/g)) for (const w of tokens(splitWords(m[0]))) if (w.length > 2) words.add(lightStem(w));
    }
    s.calls = [...calls].slice(0, 400);
    s.words = [...words].slice(0, 40);
    if (['function', 'method', 'constructor'].includes(s.kind)) { const g = signatureAt(lines, s.line - 1, s.name, file); if (g) s.sig = g; }
  }
  // Inside a method, a line shaped like a constructor is a call to one (Dart's `const _AddOption(`
  // in a widget tree), not a definition.
  const inBody = (s) => found.some((o) => o !== s && (o.kind === 'method' || o.kind === 'function') && !classes.has(o.name) && o.line < s.line && o.end >= s.line);
  for (let k = found.length - 1; k >= 0; k--) {
    const s = found[k];
    if ((s.kind === 'constructor' || s.kind === 'method' && classes.has(s.name)) && inBody(s)) found.splice(k, 1);
  }
  // A member with no body, or a field holding a function, is one only directly inside a class or
  // interface: elsewhere the same shape is a ternary, a label or an assignment.
  for (let k = found.length - 1; k >= 0; k--) {
    const s = found[k];
    if (s.how !== 'decl' && s.how !== 'field' || s.kind !== 'method') { delete s.how; continue; }
    const around = found.filter((o) => o !== s && o.line < s.line && o.end >= s.line).sort((a, b) => b.line - a.line)[0];
    if (!around || !(around.kind === 'class' || around.kind === 'type')) found.splice(k, 1); else { if (s.how === 'decl') s.decl = true; delete s.how; }
  }
  // Rust: a function in an impl or trait block is called through its type or a value of it.
  if (/\.rs$/i.test(file)) for (const s of found) if (s.kind === 'function' && s.indent > 0) s.member = true;
  // A helper defined inside another function is rarely what a question is about.
  for (const s of found) {
    if (found.some((o) => o !== s && o.line < s.line && o.end >= s.line && o.kind !== 'class' && s.kind !== 'method')) s.nested = true;
  }
  for (const s of found) { if (s.indent > 0) s.inner = true; delete s.indent; }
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

// ---------- signatures and call sites: does a call still fit what it calls? ----------
// A parameter list split at its top-level commas. `typed` languages also nest on <...> (Map<K, V> m).
function splitTop(s, typed) {
  const out = []; let depth = 0, cur = '';
  const m = stripStrings(s);
  for (let k = 0; k < m.length; k++) {
    const c = m[k];
    if ('([{'.includes(c) || typed && c === '<' && /[\w$]$/.test(m.slice(0, k).trimEnd())) depth++;
    else if (')]}'.includes(c) || typed && c === '>' && depth > 0 && m[k - 1] !== '=' && m[k - 1] !== '-') depth--;
    if (c === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += s[k];
  }
  if (cur.trim()) out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}
// The text between the bracket at `open` and the one that closes it, over up to 40 lines; null when
// it doesn't close (a regex can't see every construct: better silent than wrong).
export function bracketed(text, open) {
  const m = stripStrings(text);
  let depth = 0;
  for (let k = open; k < m.length && k < open + 6000; k++) {
    if (m[k] === '(' || m[k] === '[' || m[k] === '{') depth++;
    else if (m[k] === ')' || m[k] === ']' || m[k] === '}') { depth--; if (depth === 0) return text.slice(open + 1, k); }
  }
  return null;
}
const PY_SAFE_DECORATORS = /^@(?:staticmethod|classmethod|property|override|abstractmethod|overload|(?:functools\.)?(?:lru_cache|cache|cached_property|wraps)\b|typing\.)/;
// The parameters a definition takes: { min, max (null: any number), names (positional, in order),
// kw (keyword-only), req (required keyword-only), anyKw (**kwargs), text }. Regex-level, like the
// rest of the index: unknown shapes (decorators that wrap, macros) give no signature at all.
export function signatureAt(lines, i, name, file) {
  const ext = path.extname(file).toLowerCase();
  const py = ext === '.py', typed = /\.(java|kt|kts|cs|dart|scala|groovy|swift|ts|tsx|mts|cts|cpp|cc|h|hpp|c|go|rs)$/.test(ext);
  if (py) for (let j = i - 1; j >= 0 && /^\s*@/.test(lines[j]); j--) if (!PY_SAFE_DECORATORS.test(lines[j].trim())) return null;
  const text = lines.slice(i, i + 40).join('\n');
  // The parameter list right after the name on the definition line (name(, name<T>(, or a function
  // value: name = (a, b) =>, name = async function (, name: (a) =>); a one-parameter arrow (x =>) too.
  const short = name.split('.').pop().replace(/\$/g, '\\$');
  const m = lines[i].match(new RegExp(`(?:^|[^\\w$])${short}(\\??\\s*(?:<[^()]*>)?\\s*|\\s*[:=]\\s*(?:async\\s*)?(?:function\\s*\\*?\\s*)?)(\\(|[A-Za-z_$][\\w$]*\\s*=>)`));
  if (!m) return null;
  if (m[2] !== '(') return { min: 1, max: 1, names: [m[2].replace(/\s*=>$/, '')], kw: [], req: [], anyKw: false, text: m[2].replace(/\s*=>$/, '') };
  const open = m.index + m[0].length - 1;
  let inner = bracketed(text, open);
  if (inner == null) return null;
  // Comments inside the list (# type: ignore, // why) are no parameters.
  inner = inner.split('\n').map((l) => { const c = stripStrings(l).search(py ? /#/ : /\/\//); return c >= 0 ? l.slice(0, c) : l; }).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
  const sig = { min: 0, max: 0, names: [], kw: [], req: [], anyKw: false, text: inner.replace(/\s+/g, ' ').trim().slice(0, 120) };
  let kwOnly = false, optional = false;
  const parts = splitTop(inner, typed && !py);
  parts.forEach((raw, k) => {
    let p = raw.replace(/^\s*(?:@\w+(?:\([^)]*\))?\s+)*/, '').trim();
    if (ext === '.dart' && /^\{/.test(p)) { // Dart named parameters: { required int a, int b = 1 }
      for (const q of splitTop(p.slice(1, p.lastIndexOf('}')), true)) { const nm = q.replace(/=.*$/, '').trim().split(/\s+/).pop(); if (!nm) continue; sig.kw.push(nm); if (/^required\b/.test(q.trim())) sig.req.push(nm); }
      return;
    }
    if (ext === '.dart' && /^\[/.test(p)) { // Dart optional positional: [int a, int b]
      for (const q of splitTop(p.slice(1, p.lastIndexOf(']')), true)) { sig.names.push(q.replace(/=.*$/, '').trim().split(/\s+/).pop()); sig.max++; }
      return;
    }
    if (py) {
      if (p === '/') return;
      if (p === '*') { kwOnly = true; return; }
      if (/^\*\*/.test(p)) { sig.anyKw = true; return; }
      if (/^\*/.test(p)) { sig.max = null; kwOnly = true; return; }
      const nm = p.split(/[:=]/)[0].trim();
      if (k === 0 && (nm === 'self' || nm === 'cls')) return;
      const dflt = /=/.test(p.replace(/[=!<>]=/g, ''));
      if (kwOnly) { sig.kw.push(nm); if (!dflt) sig.req.push(nm); return; }
      sig.names.push(nm); if (sig.max !== null) sig.max++; if (!dflt) sig.min = sig.names.length; else optional = true;
      return;
    }
    if (/^(?:this\s*:)/.test(p)) return; // TS `this` parameter
    if (ext === '.rs' && /^&?\s*(?:'\w+\s+)?(?:mut\s+)?self\b/.test(p)) return; // x.method(...): the receiver is not an argument
    if (ext === '.cs' && k === 0 && /^this\s/.test(p)) return; // an extension method's receiver
    if (JS_FAMILY.test(ext)) p = p.replace(/^(?:(?:public|private|protected|readonly|override)\s+)+/, ''); // constructor(private x: T)
    if (/\.\.\.|^params\s|^vararg\s/.test(p)) { sig.max = null; return; } // ...rest, Type... xs, C# params, Kotlin vararg
    const dflt = /=(?!>)/.test(p.replace(/[=!<>]=/g, '')) || /^[\w$]+\?\s*:/.test(p);
    const nm = (ext === '.go' || /\.(kt|kts|ts|tsx|mts|cts|js|jsx|mjs|cjs|swift|rs|scala)$/.test(ext) ? p.split(/[\s:=]/)[0] : p.replace(/=.*$/, '').trim().split(/\s+/).pop()).replace(/^[&*]+/, '').replace(/\?$/, '');
    sig.names.push(nm); if (sig.max !== null) sig.max++;
    if (!dflt && !optional) sig.min = sig.names.length; else optional = true;
  });
  return sig;
}

// The arguments of a call whose "(" is at `open` in `text`: { pos, kw: [names], spread } or null.
export function callArgs(text, open, file) {
  const inner = bracketed(text, open);
  if (inner == null) return null;
  const ext = path.extname(file).toLowerCase();
  // Kotlin, Swift, Scala, Groovy: a block right after the parentheses is the last argument.
  const trailing = /\.(kt|kts|swift|scala|groovy)$/.test(ext) && /^\s*\{/.test(text.slice(open + inner.length + 2));
  const kwEq = /\.(py|kt|kts|scala)$/.test(ext), kwColon = /\.(dart|cs|swift)$/.test(ext);
  const out = { pos: 0, kw: [], spread: false };
  // Comments between the arguments (`x=1,  # why`, `// note`) are not arguments.
  const hash = /\.(py|rb|sh|r|pl|nim|cr|ex|exs)$/.test(ext);
  const uncomment = (t) => t.split('\n').map((l) => { let q = null; for (let i = 0; i < l.length; i++) { const ch = l[i]; if (q) { if (ch === '\\') i++; else if (ch === q) q = null; continue; } if (ch === '"' || ch === "'" || ch === '`') q = ch; else if (hash ? ch === '#' : ch === '/' && l[i + 1] === '/') return l.slice(0, i); } return l; }).join('\n').replace(hash ? /$^/ : /\/\*[\s\S]*?\*\//g, '');
  for (const a of splitTop(uncomment(inner), false).map((x) => x.trim()).filter(Boolean)) {
    if (/^(?:\*{1,2}|\.\.\.)\s*[\w$([{]/.test(a)) { out.spread = true; continue; }
    const m = kwEq ? a.match(/^([A-Za-z_]\w*)\s*=(?!=)/) : kwColon ? a.match(/^([A-Za-z_]\w*)\s*:(?!:)/) : null;
    if (m) out.kw.push(m[1]); else out.pos++;
    // Go: f(g()) hands every result of g to f, so one written argument may be several.
    if (ext === '.go' && /^[\w.]+(?:\[[^\]]*\])?\(/.test(a) && /\)$/.test(a)) out.multi = out.pos;
  }
  if (out.multi && out.pos === 1 && !out.kw.length) out.passes = true;
  delete out.multi;
  if (trailing) out.pos++;
  return out;
}

// Why a call doesn't fit a signature, or '' when it does (or can't be told: a spread argument).
export function misfit(sig, call) {
  if (!sig || !call || call.spread || call.passes && sig.max !== 0) return '';
  if (sig.max !== null && call.pos > sig.max) return `${call.pos} positional argument(s), takes at most ${sig.max}`;
  const given = new Set(call.kw);
  // Positional arguments fill the required slots that no keyword filled (Kotlin lets a positional
  // argument follow named ones in its own place).
  const missing = sig.names.slice(0, sig.min).filter((n) => !given.has(n)).slice(call.pos);
  if (missing.length) return `missing ${missing.join(', ')} (${call.pos + call.kw.length} given, needs ${sig.min}${sig.req.length ? ` + ${sig.req.join(', ')}` : ''})`;
  const known = new Set([...sig.names, ...sig.kw]);
  const unknown = call.kw.filter((k) => !known.has(k));
  if (unknown.length && !sig.anyKw && (sig.names.length || sig.kw.length)) return `no parameter named ${unknown.join(', ')}`;
  const reqMissing = sig.req.filter((n) => !given.has(n));
  if (reqMissing.length) return `missing keyword ${reqMissing.join(', ')}`;
  return '';
}

// Import statements of a file, each joined onto one line (import {\n a,\n b\n} from './x').
export function importStatements(lines) {
  const out = [];
  const open = (t) => (t.match(/[({]/g) || []).length > (t.match(/[)}]/g) || []).length;
  for (let i = 0; i < lines.length && out.length < 400; i++) {
    const l = lines[i];
    if (!(/^\s*(?:import|from|using|#include|use)\b/.test(l) || /\brequire\s*\(/.test(l))) continue;
    let st = l;
    for (let j = i + 1; j < Math.min(lines.length, i + 60) && open(st); j++) st += ' ' + lines[j];
    out.push(st);
  }
  return out;
}
// Does a file import this name, from a module that could be `from` (a file of the repo: its name
// or folder must appear in the statement)? Without `from`: any import of the name.
export function imports(lines, name, from = null) {
  const re = new RegExp(`(?<![\\w$])${name.replace(/\$/g, '\\$')}(?![\\w$])`);
  const stem = from && path.basename(from).replace(/\.[^.]+$/, '').replace(/^index$|^__init__$/, path.basename(path.dirname(from)));
  return importStatements(lines).some((l) => re.test(l.replace(new RegExp(`\\bas\\s+${name.replace(/\$/g, '\\$')}\\b`), '')) && (!stem || new RegExp(`(?<![\\w$])${stem.replace(/[.$]/g, '\\$&')}(?![\\w$])`).test(l)));
}

// Lines inside a string that spans lines (Python docstrings, template literals, Go raw strings,
// Kotlin/Java text blocks): their text is prose or a template, never a call.
export function multilineStrings(lines, file) {
  const out = new Set();
  const marks = /\.py$/i.test(file) ? /"""|'''/g : /\.(go|m?[jt]sx?|cjs)$/i.test(file) ? /`/g : /\.(kt|kts|java|scala|groovy|swift|dart)$/i.test(file) ? /"""/g : null;
  // Block comments (/** javadoc */) in C-like languages: prose that names methods. A line counts
  // when it starts inside one or starts one.
  if (!/\.(py|rb|sh|bash|exs?|lua|ya?ml|toml|properties)$/i.test(file)) {
    let inBlock = false;
    lines.forEach((l, i) => {
      const m = inBlock ? stripStrings(l) : beforeLineComment(l);
      if (inBlock || /^\s*\/\*/.test(m)) out.add(i + 1);
      for (let k = 0; ;) {
        const at = m.indexOf(inBlock ? '*/' : '/*', k);
        if (at < 0) break;
        inBlock = !inBlock; k = at + 2;
      }
    });
  }
  if (!marks) return out;
  let open = null;
  lines.forEach((l, i) => {
    const started = open;
    // An odd backtick in a `//` comment opens nothing.
    if (!open && /^\s*\/\//.test(l)) return;
    for (const h of [...l.replace(/\\./g, '__').matchAll(marks)].map((m) => m[0])) { if (!open) open = h; else if (h === open) open = null; }
    if (started || open) out.add(i + 1);
  });
  return out;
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
  const isQuick = !files && quick && Object.keys(cache.files).length > 0;
  const every = files || (isQuick ? Object.keys(cache.files) : codeFiles(brain));
  const list = every.filter((f) => CODE_EXT.test(f));
  // What this index can't show: file types it has no patterns for, and files too big to scan.
  const skipped = isQuick && cache.skipped ? cache.skipped : { types: {}, big: [] };
  if (!isQuick) for (const f of every) { const ext = path.extname(f).toLowerCase(); if (ext && ext.length < 9 && !path.basename(f).startsWith('.') && !CODE_EXT.test(f) && !NOT_SOURCE.test(f)) skipped.types[ext] = (skipped.types[ext] || 0) + 1; }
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
    if (!st.isFile()) continue;
    if (st.size > MAX_BYTES) { if (!isQuick && !/\.(ya?ml|toml|properties)$/i.test(rel)) skipped.big.push(rel); continue; }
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
  const out = { format: FORMAT, gen: dirty || !cache.gen ? hash(`${Date.now()}:${Math.random()}`) : cache.gen, files: keep, removed: removedAt, skipped };
  if (JSON.stringify(cache.skipped) !== JSON.stringify(skipped)) dirty = true;
  if (!cache.gen) dirty = true;
  if (dirty) {
    try { indexDir(brain); fs.writeFileSync(cacheFile(brain), JSON.stringify(out)); } catch { /* read-only checkout: work from memory */ }
  }
  Object.defineProperty(brain, '_code', { value: out, writable: true, configurable: true, enumerable: false });
  return out;
}

// One line on what the index could not read, or ''.
export function skippedText(code) {
  const t = Object.entries(code.skipped?.types || {}).sort((a, b) => b[1] - a[1]), big = code.skipped?.big || [];
  return [t.length ? `file types with no patterns: ${t.slice(0, 6).map(([e, n]) => `${e} (${n})`).join(', ')}${t.length > 6 ? `, ${t.length - 6} more` : ''}` : '',
    big.length ? `over ${MAX_BYTES / 1000} KB: ${big.slice(0, 4).join(', ')}${big.length > 4 ? `, ${big.length - 4} more` : ''}` : ''].filter(Boolean).join('; ');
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
