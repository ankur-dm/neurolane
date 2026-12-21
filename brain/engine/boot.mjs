// How the system starts: its entry points (a main, a server start, an app factory, the command a
// Dockerfile, Procfile or package.json runs), the chain of definitions those call on the way up,
// the environment variables and config that chain reads, and the services a compose file starts.
// A change on that chain can stop the service from booting (a real-world regression no agent
// caught: a startup function called with the old arguments). `review` ranks such changes first.
// Read from the code each time, like `review`: nothing to keep in sync.
import fs from 'node:fs';
import path from 'node:path';
import { discoverLaunch, launcherKind, mayHoldCommands } from './launch.mjs';
import { hash, today } from './store.mjs';
import { stampFact } from './ask.mjs';
import { loadCodeIndex, allSymbols, symbolsNamed, stripStrings, imports, importStatements, multilineStrings, CODE_EXT } from './codeindex.mjs';

const CALL = /(?<![\w$])([A-Za-z_$][\w$]*)\(/g;
const NOISE = new Set('if for while switch catch return function typeof new print println len str int list dict set get require import super self this'.split(' '));
const VENDORED = /(^|\/)(vendor|node_modules|third_party|site-packages|\.venv|venv)\//;
const CALLABLE = new Set(['function', 'method', 'constructor', 'class']);

// Lines matching one of these mark a file as an entry point, with why.
const ENTRY_LINES = [
  [/^if\s+__name__\s*==\s*['"]__main__['"]\s*:/, 'python __main__ block', /\.py$/],
  [/^func\s+main\s*\(\s*\)/, 'go main', /\.go$/],
  [/\bstatic\s+void\s+main\s*\(/, 'java main', /\.(java|kt|scala|groovy)$/],
  [/^\s*fun\s+main\s*\(/, 'kotlin main', /\.kts?$/],
  [/@SpringBootApplication\b/, 'spring boot application', /\.(java|kt)$/],
  [/^\s*(?:app|application|server)\s*=\s*(?:FastAPI|Flask|Quart|Starlette|Sanic|Litestar)\s*\(/, 'web app object', /\.py$/],
  [/^\s*def\s+create_app\s*\(/, 'app factory', /\.py$/],
  [/\buvicorn\.run\s*\(|\bapp\.run\s*\(|\bweb\.run_app\s*\(/, 'server start', /\.py$/],
  [/\b(?:app|server|httpServer|fastify)\.listen\s*\(/, 'server listen', /\.(m?[jt]sx?|cjs)$/],
  [/^\s*(?:pub\s+)?(?:async\s+)?fn\s+main\s*\(/, 'rust main', /\.rs$/],
  [/^\s*(?:int|void)\s+main\s*\(/, 'c main', /\.(c|cc|cpp)$/],
  [/\bstatic\s+(?:async\s+)?(?:void|int|Task(?:<int>)?)\s+Main\s*\(/, 'c# main', /\.cs$/],
  [/^(?:Future<void>|void)\s+main\s*\(/, 'dart main', /\.dart$/],
  [/^@main\b/, 'swift main', /\.swift$/],
  [/\b(?:http\.ListenAndServe|\.ListenAndServe|\.Run)\s*\(\s*["':]/, 'server listen', /\.go$/],
];

// Entry points: [{ file, line, why }], plus what starts them (Dockerfile, Procfile, package.json).
function entryPoints(brain, files) {
  const known = new Set(files), out = [], seen = new Set();
  const add = (file, line, why) => { const k = `${file}:${line}`; if (!seen.has(k)) { seen.add(k); out.push({ file, line, why }); } };
  const read = (f) => { try { return fs.readFileSync(path.join(brain.root, f), 'utf8'); } catch { return ''; } };
  // Every file in the repo that holds commands, and brain/boot.yaml, followed to code.
  const launch = discoverLaunch(brain.root, files, known);
  for (const e of launch.entries) { out.push(e); seen.add(`${e.file}:${e.line}`); }
  for (const f of files.filter((x) => !/(^|\/)(test|tests|testing|examples?|docs?)\//.test(x))) {
    const base = path.basename(f);
    if (base === 'manage.py' || base === 'wsgi.py' || base === 'asgi.py' || base === '__main__.py') add(f, 1, base);
  }
  const proseCache = new Map();
  const prose = (f) => { if (!proseCache.has(f)) proseCache.set(f, multilineStrings(read(f).split('\n'), f)); return proseCache.get(f); };
  const TESTISH = /(^|\/)(test|tests|testing|examples?|docs?)\//;
  // Code lines that start something (git grep: one call, no file reads).
  const re = 'fn\\s+main\\s*\\(|int\\s+main\\s*\\(|Main\\s*\\(|^@main|__name__\\s*==|func\\s+main\\s*\\(|void\\s+main\\s*\\(|fun\\s+main\\s*\\(|@SpringBootApplication|=\\s*(FastAPI|Flask|Quart|Starlette|Sanic|Litestar)\\(|def\\s+create_app\\(|uvicorn\\.run\\(|app\\.run\\(|run_app\\(|\\.listen\\(|ListenAndServe|\\.Run\\(';
  for (const l of (brain.git(['grep', '-n', '-I', '--untracked', '-E', re]) || '').split('\n').filter(Boolean)) {
    const m = l.match(/^(.*?):(\d+):(.*)$/);
    if (!m || !CODE_EXT.test(m[1]) || /(^|\/)(test|tests|testing|examples?|docs?|scripts\/bench)\/|_test\.|\.test\.|Test\./.test(m[1]) || m[1].startsWith('brain/')) continue;
    for (const [rx, why, ext] of ENTRY_LINES) if (ext.test(m[1]) && rx.test(m[3])) { if (!prose(m[1]).has(Number(m[2]))) add(m[1], Number(m[2]), why); break; }
  }
  out.launch = launch;
  return out;
}

// Calls made by a range of lines (strings blanked).
export function callsIn(lines, from, to, prose = new Set()) {
  const out = new Set();
  for (let i = from; i <= to && i <= lines.length; i++) {
    const l = lines[i - 1];
    if (!l || prose.has(i) || /^\s*(?:\/\/|#|\*)/.test(l)) continue;
    for (const m of stripStrings(l).matchAll(CALL)) if (!NOISE.has(m[1])) out.add(m[1]);
  }
  return out;
}

// What a name called from `file` means: a definition in the same file, else in a file it imports
// the name from, else the one definition of that (distinctive) name in the repo.
export function resolve(code, file, lines, name) {
  const all = symbolsNamed(code, name).filter((s) => CALLABLE.has(s.kind) && !VENDORED.test(s.file));
  if (!all.length) return [];
  const here = all.filter((s) => s.file === file);
  if (here.length) return here;
  const imported = all.filter((s) => imports(lines, name, s.file));
  if (imported.length) return imported;
  const pkg = /\.(go|java|kt|cs|scala)$/.test(file) ? all.filter((s) => path.dirname(s.file) === path.dirname(file)) : [];
  if (pkg.length) return pkg;
  return all.length === 1 && name.length >= 6 && /_|[a-z][A-Z]/.test(name) ? all : [];
}

// The repo files a module imports: Python dotted modules (from app.api import x, import app.db as d,
// relative from .x import y) and JS/TS relative paths ('./routes', '../db/index').
function moduleImports(file, lines, known) {
  const out = new Set(), dir = path.dirname(file);
  const tryFiles = (base) => { for (const c of [base, ...['.py', '.ts', '.tsx', '.js', '.mjs', '.cjs', '.mts'].map((e) => base + e), ...['/__init__.py', '/index.ts', '/index.js', '/index.mjs'].map((e) => base + e)]) if (known.has(c)) return c; return null; };
  const bySuffix = (rel) => { const hit = tryFiles(rel); if (hit) return hit; for (const k of known) for (const e of ['.py', '/__init__.py']) if (k.endsWith(`/${rel}${e}`)) return k; return null; };
  for (const st of importStatements(lines)) {
    if (/\.py$/i.test(file)) {
      const from = st.match(/^\s*from\s+(\.*)([\w.]*)\s+import\s+(.+)$/);
      const imp = st.match(/^\s*import\s+([\w.]+(?:\s*,\s*[\w.]+)*)/);
      if (from) {
        const up = from[1].length, mod = from[2].replace(/\./g, '/');
        const base = up ? path.join(dir, ...Array(Math.max(0, up - 1)).fill('..'), mod) : mod;
        const m = up ? tryFiles(path.normalize(base)) : bySuffix(base);
        if (m) out.add(m);
        // from pkg import module: each imported name may itself be a module file
        for (const n of from[3].replace(/[()]/g, '').split(',').map((x) => x.trim().split(/\s+as\s+/)[0]).filter(Boolean)) { const sub = up ? tryFiles(path.normalize(path.join(base, n))) : bySuffix(`${base ? `${base}/` : ''}${n}`); if (sub) out.add(sub); }
      } else if (imp) for (const mod of imp[1].split(',').map((x) => x.trim())) { const m = bySuffix(mod.replace(/\./g, '/')); if (m) out.add(m); }
    } else {
      for (const m of st.matchAll(/(?:from\s+|require\s*\(\s*|import\s+)['"](\.{1,2}\/[^'"]+)['"]/g)) { const hit = tryFiles(path.normalize(path.join(dir, m[1])).replace(/\.(js|mjs|cjs)$/, '')) || tryFiles(path.normalize(path.join(dir, m[1]))); if (hit) out.add(hit); }
    }
  }
  out.delete(file);
  return out;
}

// Environment variables and config keys read in these lines: [{ name, required, bare, line }].
// required: the read itself fails when the variable is missing, or the lines after it stop the
// program. bare: read with no default, and nothing seen that stops: the value is just empty.
const DIES = true, BARE = null, FALLBACK = false;
const ENV_RES = [
  // Python
  [/os\.environ\[\s*['"]([A-Za-z_]\w+)['"]\s*\]/g, DIES],
  [/os\.(?:environ\.get|getenv)\(\s*['"]([A-Za-z_]\w+)['"]\s*\)/g, BARE],
  [/os\.(?:environ\.get|getenv)\(\s*['"]([A-Za-z_]\w+)['"]\s*,/g, FALLBACK],
  // JavaScript: a missing variable is undefined, never an error by itself.
  [/(?:process|import\.meta|Bun)\.env\.([A-Z][A-Z0-9_]+)(?![A-Z0-9_])(?!\s*(?:\?\?|\|\|))/g, BARE],
  [/(?:process|import\.meta|Bun)\.env\.([A-Z][A-Z0-9_]+)\s*(?:\?\?|\|\|)/g, FALLBACK],
  [/process\.env\[\s*['"]([A-Z][A-Z0-9_]+)['"]\s*\]/g, BARE],
  [/Deno\.env\.get\(\s*['"]([A-Z][A-Z0-9_]+)['"]\s*\)/g, BARE],
  // JVM: null, unless something insists on it. Kotlin's !! does.
  [/System\.getenv\(\s*"([A-Z][A-Z0-9_]+)"\s*\)(?!\s*(?:!!|\?:))/g, BARE],
  [/System\.getenv\(\s*"([A-Z][A-Z0-9_]+)"\s*\)\s*!!/g, DIES],
  [/System\.getenv\(\s*"([A-Z][A-Z0-9_]+)"\s*\)\s*\?:/g, FALLBACK],
  [/requireNonNull\(\s*System\.getenv\(\s*"([A-Z][A-Z0-9_]+)"/g, DIES],
  // Go, C, C++, PHP, C#, Swift, Lua, Elixir, Ruby, Rust
  [/os\.(?:Getenv|LookupEnv)\(\s*"([A-Z][A-Z0-9_]+)"\s*\)/g, BARE],
  [/(?<![\w.])getenv\(\s*["']([A-Z][A-Z0-9_]+)["']\s*\)/g, BARE],
  [/Environment\.GetEnvironmentVariable\(\s*"([A-Za-z_]\w+)"\s*\)(?!\s*\?\?)/g, BARE],
  [/Environment\.GetEnvironmentVariable\(\s*"([A-Za-z_]\w+)"\s*\)\s*\?\?(?!\s*throw)/g, FALLBACK],
  [/Environment\.GetEnvironmentVariable\(\s*"([A-Za-z_]\w+)"\s*\)\s*\?\?\s*throw/g, DIES],
  [/ProcessInfo\.processInfo\.environment\[\s*"([A-Z][A-Z0-9_]+)"\s*\]/g, BARE],
  [/System\.fetch_env!\(\s*"([A-Z][A-Z0-9_]+)"/g, DIES],
  [/System\.get_env\(\s*"([A-Z][A-Z0-9_]+)"\s*\)/g, BARE],
  [/ENV\.fetch\(\s*['"]([A-Z][A-Z0-9_]+)['"]\s*\)(?!\s*(?:\{|do\b))/g, DIES],
  [/ENV\.fetch\(\s*['"]([A-Z][A-Z0-9_]+)['"]\s*(?:,|\)\s*(?:\{|do\b))/g, FALLBACK],
  [/ENV\[\s*['"]([A-Z][A-Z0-9_]+)['"]\s*\]/g, BARE],
  [/env::var(?:_os)?\(\s*"([A-Z][A-Z0-9_]+)"\s*\)\s*(?:\.\s*(?:unwrap|expect)\(|\?)/g, DIES],
  [/env::var(?:_os)?\(\s*"([A-Z][A-Z0-9_]+)"\s*\)\s*\.\s*(?:unwrap_or|unwrap_or_else|unwrap_or_default|ok)\b/g, FALLBACK],
  [/env::var(?:_os)?\(\s*"([A-Z][A-Z0-9_]+)"\s*\)(?!\s*(?:\.|\?))/g, BARE],
  // Spring/compose placeholders inside a quoted string ("${DB_URL}", "${PORT:8080}" has a default);
  // a JS template literal (`${NAME}`) is not an env read.
  [/(?<!`[^`]*)["']\$\{([A-Z][A-Z0-9_]+)\}/g, DIES],
  [/["']\$\{([A-Z][A-Z0-9_]+):[^}]*\}/g, FALLBACK],
];
// Lines that end the program or refuse to go on, in any of these languages.
const STOPS = /\b(?:panic|log\.Fatal\w*|os\.Exit|process\.exit|sys\.exit|abort|exit|die|fatalError|error)!?\s*\(|\b(?:throw|raise)\b|\breturn\b.*\b(?:err(?:or)?s?\.|Err\(|fmt\.Errorf|new Error)/;
export function envReads(lines, from = 1, to = lines.length, prose = new Set()) {
  const out = [];
  for (let i = from; i <= to && i <= lines.length; i++) {
    const l = lines[i - 1] || '';
    if (prose.has(i) || /^\s*(?:\/\/|#|\*)/.test(l)) continue;
    // A read that is tested (if (X), X ? a : b, X !== 'off', a || X) has a fallback: not required.
    const guarded = (m) => { const before = l.slice(0, m.index), after = l.slice(m.index + m[0].length); return /(\bif\s*\(\s*|!|&&\s*|\|\|\s*|\?\s*|(?<!:):\s*)$/.test(before) && /^\s*(\)|\?|[!=]==?|&&|\|\||;|,)/.test(after) || /^\s*(\?(?!\.)|[!=]==?)/.test(after); };
    // The read is tested for being empty and the program stops there (within the next few lines).
    const stopsAfter = (name) => {
      const v = l.match(/([A-Za-z_]\w*)\s*(?:,\s*(\w+)\s*)?(?::[\w\s<>?|]+)?:?=(?!=)/), near = lines.slice(i - 1, i + 5);
      const names = [name, v?.[1], v?.[2]].filter(Boolean).map((x) => x.replace(/\$/g, '\\$'));
      const t = near.findIndex((x) => /\b(?:if|unless|guard|when)\b/.test(x) && names.some((n) => new RegExp(`(?<![\\w])${n}(?![\\w])`).test(x)));
      // A stop behind a second condition (if (!x) { ...; if (strict) throw }) is not every start's.
      const under = t < 0 ? [] : near.slice(t, t + 3), again = under.findIndex((x, k) => k && /\bif\b/.test(x));
      return (again < 0 ? under : under.slice(0, again)).some((x) => STOPS.test(x)) || names.slice(1).some((n) => near.some((x) => new RegExp(`\\bassert\\b.*\\b${n}\\b`).test(x)));
    };
    for (const [re, kind] of ENV_RES) for (const m of l.matchAll(re)) {
      const dies = kind === DIES && !guarded(m) || kind !== FALLBACK && stopsAfter(m[1]);
      out.push({ name: m[1], required: dies, bare: !dies && kind === BARE && !guarded(m), line: i });
    }
  }
  return out;
}

// Services a compose file starts, with their image and what they wait for.
function composeServices(brain, files) {
  const out = [];
  for (const f of files.filter((x) => /(^|\/)(docker-)?compose[\w.-]*\.ya?ml$/i.test(x))) {
    let text = ''; try { text = fs.readFileSync(path.join(brain.root, f), 'utf8'); } catch { continue; }
    let inServices = false, cur = null, ind = -1, inDeps = false;
    for (const l of text.split('\n')) {
      if (/^services:\s*$/.test(l)) { inServices = true; continue; }
      if (inServices && /^\S/.test(l)) inServices = false;
      if (!inServices || !l.trim() || /^\s*#/.test(l)) continue;
      const k = l.match(/^(\s+)([\w.-]+):\s*(.*)$/);
      if (k && (ind < 0 || k[1].length <= ind)) { ind = k[1].length; cur = { file: f, name: k[2], image: '', depends: [] }; out.push(cur); inDeps = false; continue; }
      if (!cur) continue;
      const img = l.match(/^\s+image:\s*['"]?([^'"\s]+)/); if (img) cur.image = img[1];
      if (/^\s+depends_on:/.test(l)) { inDeps = true; const inline = l.match(/\[(.*)\]/); if (inline) cur.depends.push(...inline[1].split(',').map((x) => x.trim()).filter(Boolean)); continue; }
      if (inDeps) { const d = l.match(/^\s+-\s*([\w.-]+)/) || l.match(/^\s{6,}([\w.-]+):\s*$/); if (d) cur.depends.push(d[1]); else if (/^\s+\w+:/.test(l) && !/^\s{6,}/.test(l)) inDeps = false; }
    }
  }
  return out;
}

// Fields of settings classes (pydantic BaseSettings), which read the environment by name: a field
// with no default is a required variable. [{ name, required, line }]
export function settingsEnv(lines, defs) {
  const out = [], prose = lines.prose || new Set();
  for (const c of defs.filter((x) => x.kind === 'class' && /\(\s*[\w.]*BaseSettings\b/.test(lines[x.line - 1] || ''))) {
    for (let i = c.line + 1; i <= c.end; i++) { const m = (lines[i - 1] || '').match(/^\s+([A-Z][A-Z0-9_]+)\s*:\s*([^=#]+?)\s*(=.*)?$/); if (m && !prose.has(i)) out.push({ name: m[1], required: !m[3] && !/\bNone\b|Optional/.test(m[2]), line: i }); }
  }
  return out;
}

// The startup map: { entries, chain: [{ s, depth, via }], env: [{ name, required, file, line }],
// infra, files: Set of files on the boot path, keys: Set of `file\0name` on it }.
export function bootMap(brain, { depth = 4, max = 400 } = {}) {
  const code = loadCodeIndex(brain);
  const files = Object.keys(code.files);
  let all = files;
  const extra = (brain.git(['ls-files', '--cached', '--others', '--exclude-standard']) || '').split('\n').filter((f) => f && (launcherKind(f, brain.root) || mayHoldCommands(f) || /(^|\/)(manage|wsgi|asgi|__main__)\.py$/.test(f)));
  all = [...new Set([...files, ...extra])];
  const entries = entryPoints(brain, all);
  const texts = new Map();
  const linesOf = (f) => { if (!texts.has(f)) { let t = ''; try { t = fs.readFileSync(path.join(brain.root, f), 'utf8'); } catch { /* gone */ } const ls = t.split('\n'); ls.prose = multilineStrings(ls, f); texts.set(f, ls); } return texts.get(f); };
  const syms = (f) => allSymbols(code).filter((s) => s.file === f && s.kind !== 'file');
  const chain = new Map(), queue = [];
  const env = [], capped = new Set(entries.launch?.limits || []);
  const push = (s, d, via) => { const k = `${s.file}\0${s.name}\0${s.line}`; if (chain.has(k)) return; if (chain.size >= max) { capped.add(`the startup chain stopped at ${max} definitions`); return; } chain.set(k, { s, depth: d, via }); queue.push(chain.get(k)); };
  // Which entries start the service, and which are one-off scripts (release tools, seeders): the
  // chain starts from the service's when there are any.
  const SCRIPT = (e) => /python __main__ block/.test(e.why) && !/started by|npm|bin /.test(e.why) || /(^|\/)(scripts?|tools|hack|ci|bin)\//.test(e.file);
  const launcherFiles = new Set(entries.launch?.launcherFiles || []);
  const codeEntries = entries.filter((x) => CODE_EXT.test(x.file) && !/\.(ya?ml|json|toml)$/.test(x.file) && !launcherFiles.has(x.file));
  const service = codeEntries.filter((e) => !SCRIPT(e));
  const roots = service.length ? service : codeEntries;
  const scripts = service.length ? codeEntries.filter(SCRIPT) : [];
  // A module runs its top-level code when it is loaded (Python and JS imports): that code's calls
  // and env reads are on the path, and so are the repo modules it imports.
  const loaded = new Map();
  const loadModule = (file, d, via) => {
    if (loaded.has(file) || VENDORED.test(file)) return;
    if (d > depth) { capped.add(`calls and imports are followed ${depth} levels deep`); return; }
    if (loaded.size > 200) { capped.add('module loading stopped at 200 modules'); return; }
    loaded.set(file, { depth: d, via });
    const lines = linesOf(file), defs = syms(file);
    const inDef = (i) => defs.some((x) => x.kind !== 'class' && x.kind !== 'file' && x.line <= i && x.end >= i);
    // JS/TS: only statements at the top indent run on load; an indented line sits in a callback
    // (a route handler, a listener) that runs later, per request.
    const jsTop = /\.(m?[jt]sx?|cjs|mts|cts)$/i.test(file) ? (i) => !/^\s/.test(lines[i - 1] || '') : () => true;
    const defLine = new Set(defs.map((x) => x.line));
    for (let i = 1; i <= lines.length; i++) if (!inDef(i) && jsTop(i) && !defLine.has(i)) {
      for (const name of callsIn(lines, i, i, lines.prose)) for (const t of resolve(code, file, lines, name)) push(t, d + 1, `${file} (module code)`);
      for (const r of envReads(lines, i, i, lines.prose)) env.push({ ...r, file });
    }
    // Settings classes read the environment by field name (pydantic BaseSettings): a field with no
    // default is a required variable.
    for (const v of settingsEnv(lines, defs)) env.push({ ...v, file });
    if (/\.(py|m?[jt]sx?|cjs|mts|cts)$/i.test(file)) for (const m of moduleImports(file, lines, known)) loadModule(m, d + 1, file);
  };
  const known = new Set(files);
  for (const e of roots) {
    const defs = syms(e.file);
    const named = e.sym && defs.find((x) => x.name === e.sym && CALLABLE.has(x.kind));
    const around = named || defs.filter((x) => x.kind !== 'class' && x.line <= e.line && x.end >= e.line).pop();
    if (around) push(around, 0, `entry: ${e.why}`);
    loadModule(e.file, 0, `entry: ${e.why}`);
  }
  while (queue.length) {
    const { s, depth: d } = queue.shift();
    loadModule(s.file, d, s.name);
    const lines = linesOf(s.file);
    for (const r of envReads(lines, s.line, s.end, lines.prose)) env.push({ ...r, file: s.file });
    if (d >= depth) continue;
    const names = s.kind === 'class' ? new Set(syms(s.file).filter((x) => x.line > s.line && x.end <= s.end && /^(__init__|constructor|init)$/.test(x.name)).flatMap((x) => [...callsIn(lines, x.line, x.end, lines.prose)])) : callsIn(lines, s.line + 1, s.end, lines.prose);
    for (const name of names) for (const t of resolve(code, s.file, lines, name)) push(t, d + 1, s.name);
  }
  const seenEnv = new Map();
  // A variable some read in the same file tests first (if (X) use(X)) has a fallback there.
  const tested = new Set(env.filter((v) => !v.required && !v.bare).map((v) => `${v.file}\0${v.name}`));
  for (const v of env) { if (v.required && tested.has(`${v.file}\0${v.name}`)) v.required = false; const k = v.name; if (!seenEnv.has(k) || v.required && !seenEnv.get(k).required || v.bare && !seenEnv.get(k).required && !seenEnv.get(k).bare) seenEnv.set(k, v); }
  const list = [...chain.values()];
  return { launch: entries.launch, capped: [...capped], entries, scripts, modules: [...loaded.keys()], chain: list, env: [...seenEnv.values()], infra: composeServices(brain, all), files: new Set([...list.map((c) => c.s.file), ...roots.map((e) => e.file), ...loaded.keys()]), keys: new Set(list.map((c) => `${c.s.file}\0${c.s.name}`)) };
}

// What the launch search could not settle, as lines: each is work for whoever builds the brain.
function bootGaps(L) {
  const out = [], rest = (n) => (n > 0 ? [`  ... ${n} more`] : []);
  if (!L) return out;
  if (L.untraced.length) out.push('', 'NOT TRACED: start commands that reach no code this repo shows (read these yourself; they may start the service)', ...L.untraced.slice(0, 10).map((u) => `  ${u.file}:${u.line} ${u.name}: ${u.cmd}${u.via ? `  (via ${u.via}${u.partly ? '; earlier steps were followed' : ''})` : ''}`), ...rest(L.untraced.length - 10));
  if (L.others.length) out.push('', 'ALSO RUN REPO CODE, under names that don\'t say they start it (check whether one does)', ...L.others.slice(0, 8).map((u) => `  ${u.file}:${u.line} ${u.name}: ${u.cmd}  -> ${u.runs}`), ...rest(L.others.length - 8));
  if (L.unread.length) out.push('', 'HOLD COMMANDS THIS COULD NOT FOLLOW (open them)', ...L.unread.slice(0, 10).map((u) => `  ${u.file}:${u.line} ${u.cmd}`), ...rest(L.unread.length - 10));
  if (L.thirdParty?.length) out.push('', `Left out: ${L.thirdParty.length} compose command(s) on third-party images (${L.thirdParty.slice(0, 5).join(', ')}).`);
  return out;
}

export function formatBoot(b, { limit = 30 } = {}) {
  const out = [`boot: ${b.entries.length - (b.scripts?.length || 0)} entry point(s), ${b.chain.length} definition(s) on the startup chain, ${b.env.length} env var(s), ${b.infra.length} service(s)`];
  const gaps = bootGaps(b.launch);
  if (!b.entries.length) { out.push('No entry point found: no main, server start or app factory this knows in the code, and no command that reaches code.', ...gaps, 'Work out how it starts from these (or ask), then record it with `boot add "<command or file>" --why "..."`.'); return out.join('\n'); }
  out.push('', 'ENTRY');
  for (const e of b.entries.slice(0, 12)) out.push(`  ${e.file}:${e.line}  ${e.why}`);
  if (b.entries.length > 12) out.push(`  ... ${b.entries.length - 12} more`);
  if (b.scripts?.length) out.push(`  (and ${b.scripts.length} script(s) run by hand, left off the chain: ${b.scripts.slice(0, 4).map((e) => e.file).join(', ')}${b.scripts.length > 4 ? ', ...' : ''})`);
  const L = b.launch;
  if (L) {
    const kinds = Object.entries(L.kinds).map(([k, n]) => `${k} ${n}`).join(', ');
    out.push('', `LAUNCHERS READ: ${kinds || 'none'} (${L.starts} start command(s), ${L.traced} followed all the way to code)`, ...gaps);
    out.push('', 'This map covers what the repo shows. A start set outside it (cloud console, a deploy repo, a manual step) is unknown: record it with `boot add "<command or file>" --why "..."`.');
  }
  if (b.modules?.length > 1) out.push('', `MODULES LOADED AT START (${b.modules.length}): ${b.modules.slice(0, 10).join(', ')}${b.modules.length > 10 ? ', ...' : ''}`);
  out.push('', 'STARTUP CHAIN (depth, definition, called from)');
  for (const c of [...b.chain].sort((x, y) => x.depth - y.depth).slice(0, limit)) out.push(`  ${c.depth} ${c.s.file}:${c.s.line} ${c.s.name}  <- ${c.via}`);
  if (b.chain.length > limit) out.push(`  ... ${b.chain.length - limit} more (--limit N)`);
  if (b.capped?.length) out.push(`  Stopped early: ${b.capped.join('; ')}.`);
  if (b.env.length) {
    out.push('', 'ENV READ ON THE WAY (required: the start fails without it; no default: read bare, empty when missing)');
    for (const v of [...b.env].sort((x, y) => Number(y.required) - Number(x.required) || Number(Boolean(y.bare)) - Number(Boolean(x.bare))).slice(0, 25)) out.push(`  ${v.name}${v.required ? ' required' : v.bare ? ' no default' : ''}  at ${v.file}:${v.line}`);
    if (b.env.length > 25) out.push(`  ... ${b.env.length - 25} more`);
  }
  if (b.infra.length) {
    out.push('', 'INFRA (compose services)');
    for (const s of b.infra.slice(0, 15)) out.push(`  ${s.name}${s.image ? ` (${s.image})` : ''}${s.depends.length ? `  waits for ${s.depends.join(', ')}` : ''}  in ${s.file}`);
  }
  return out.join('\n');
}

// What a boot map says, in a form that changes only when the way the system starts changes.
export function bootSignature(b) {
  const parts = [
    ...b.entries.map((e) => `${e.file}:${e.why.replace(/:\s.*$/, '')}`),
    ...b.env.filter((v) => v.required).map((v) => `env ${v.name}`),
    ...b.infra.map((s) => `svc ${s.name}`),
    ...(b.launch?.untraced || []).map((u) => `untraced ${u.file} ${u.cmd}`),
    ...(b.launch?.unread || []).map((u) => `unread ${u.file}`),
  ];
  return hash([...new Set(parts)].sort().join('\n'));
}

// The boot sequence as a brain neuron (facet.boot), written when the brain is built and refreshed
// with `boot --write`: its on_fire says how the system starts, its paths are the launchers and
// entry files (so an edit there fires it), and its facts anchor the startup definitions so a change
// to them is flagged like any other fact. `check` says when the repo's boot map no longer matches.
export const BOOT_ID = 'facet.boot';
export function writeBoot(brain, b = bootMap(brain)) {
  const prev = brain.get(BOOT_ID);
  const root = [...brain.loadNodes().values()].find((n) => n.kind === 'vision');
  const service = b.entries.filter((e) => !(b.scripts || []).includes(e));
  const codeStarts = service.filter((e) => CODE_EXT.test(e.file) && !(b.launch?.launcherFiles || []).includes(e.file) && !/\.(ya?ml|json|toml)$/.test(e.file));
  const launchers = service.filter((e) => (b.launch?.launcherFiles || []).includes(e.file));
  const req = b.env.filter((v) => v.required);
  const short = (s, n) => (s.length > n ? `${s.slice(0, n - 3)}...` : s);
  const onFire = [
    codeStarts.length ? `Starts at ${[...new Set(codeStarts.map((e) => e.file))].slice(0, 4).join(', ')}` : 'No code entry point found',
    launchers.length ? `launched by ${[...new Set(launchers.map((e) => short(`${e.file}:${e.line} ${e.why}`, 70)))].slice(0, 3).join('; ')}` : '',
    b.modules?.length ? `${b.modules.length} modules load at start` : '',
    req.length ? `required env: ${req.slice(0, 8).map((v) => v.name).join(', ')}${req.length > 8 ? ', ...' : ''}` : 'no required env found',
    b.infra.length ? `services: ${b.infra.slice(0, 6).map((s) => s.name).join(', ')}` : '',
    b.launch?.untraced.length ? `${b.launch.untraced.length} start command(s) not traced to code (see body; resolve them and record with boot add)` : '',
    b.launch?.unread.length ? `${b.launch.unread.length} file(s) hold commands not followed (${b.launch.unread.slice(0, 3).map((u) => u.file).join(', ')})` : '',
  ].filter(Boolean).join('. ') + '. Changes on this path can stop the service starting: review lists them under STARTUP PATH.';
  const files = [...new Set([...service.map((e) => e.file), ...(b.launch?.launcherFiles || []).filter((f) => service.some((e) => e.file === f))])].filter((f) => f !== 'brain/boot.yaml');
  const n = prev || {
    id: BOOT_ID, kind: 'facet', title: 'Boot sequence: how the system starts', parent: root?.id, lifecycle: 'active', version: 0, created: today(),
    summary: 'How this system starts: the launchers (Dockerfile, Makefile, scripts, compose, CI, manifests), the entry code they run, the definitions and modules on the way up, the env it needs and the services it waits for. Read before changing startup code or config.',
    receptors: { terms: ['boot', 'startup', 'start up', 'server start', 'entry point', 'entrypoint', 'does not start', 'won\'t start', 'crash on start', 'env var', 'environment variable', 'dockerfile', 'makefile', 'deploy'], symbols: [], paths: [] },
    refs: [], tags: [], facets: [], body: '',
  };
  n.on_fire = onFire;
  n.receptors = { ...n.receptors, paths: files.slice(0, 40) };
  // Facts on the first definitions of the chain, so a change to them is flagged.
  const code = loadCodeIndex(brain);
  const facts = [];
  for (const c of b.chain.filter((x) => x.depth <= 1).slice(0, 6)) facts.push(`startup runs ${c.s.name} (${c.depth === 0 ? c.via.replace(/^entry: /, '') : `from ${c.via}`}) @${c.s.name}`);
  const readers = new Map();
  for (const v of req) { const s = allSymbols(code).find((x) => x.file === v.file && x.line <= v.line && x.end >= v.line && CALLABLE.has(x.kind)); if (s && !readers.has(s.name)) readers.set(s.name, []); if (s) readers.get(s.name).push(v.name); }
  for (const [name, vars] of [...readers].slice(0, 4)) facts.push(`${name} needs ${vars.join(', ')} set at start (read with no default) @${name}`);
  n.facts = facts.length ? facts.map((t) => stampFact(brain, code, n, short(t, 200)).text) : undefined;
  const digest = formatBoot(b, { limit: 20 });
  n.body = `## Digest\n\n${n.on_fire}\n\n## Boot map\n\n\`\`\`\n${digest}\n\`\`\`\n\n## Body\n\nGenerated by \`neurolane boot --write\` from the repo's launchers and code. Ways it starts that the repo can't show live in brain/boot.yaml (\`boot add\`). The map, on_fire and facts are rewritten on refresh; edit the summary freely.\n`;
  n.boot_signature = bootSignature(b);
  n.version = (n.version || 0) + 1;
  n.updated = today();
  if (prev) n.changelog = [...(n.changelog || []), `${today()} v${n.version}: boot sequence refreshed`];
  brain.saveNode(n);
  return n;
}
