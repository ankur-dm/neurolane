// How the system starts: its entry points (a main, a server start, an app factory, the command a
// Dockerfile, Procfile or package.json runs), the chain of definitions those call on the way up,
// the environment variables and config that chain reads, and the services a compose file starts.
// A change on that chain can stop the service from booting (a real-world regression no agent
// caught: a startup function called with the old arguments). `review` ranks such changes first.
// Read from the code each time, like `review`: nothing to keep in sync.
import fs from 'node:fs';
import path from 'node:path';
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
  [/\b(?:http\.ListenAndServe|\.ListenAndServe|\.Run)\s*\(\s*["':]/, 'server listen', /\.go$/],
];

// The files a start command names: python a/b.py, node dist/x.js, uvicorn pkg.mod:app, gunicorn pkg.wsgi.
function filesFromCommand(cmd, known, dir = '') {
  const out = [];
  for (const tok of cmd.replace(/["'[\],]/g, ' ').split(/\s+/).filter(Boolean)) {
    const t = tok.replace(/^\.\//, '');
    if (known.has(t)) { out.push(t); continue; }
    const mod = t.match(/^([A-Za-z_][\w.]*)(?::[\w.()]+)?$/);
    if (mod && mod[1].includes('.') || mod && /:/.test(t)) {
      const base = mod[1].replace(/\./g, '/');
      for (const cand of [`${base}.py`, `${base}/__init__.py`, `src/${base}.py`, `${base}/__main__.py`]) if (known.has(cand)) { out.push(cand); break; }
    }
    // fastapi run / dev with no path: app/main.py or main.py beside the command's folder.
    if (/^(fastapi)$/.test(t) && /\b(run|dev)\b/.test(cmd) && !/\.py\b/.test(cmd)) for (const c of [`${dir}app/main.py`, `${dir}main.py`]) if (known.has(c)) out.push(c);
    // dist/x.js built from src/x.ts
    const built = t.match(/^(?:dist|build|lib|out)\/(.+)\.(?:c|m)?js$/);
    if (built) for (const ext of ['ts', 'tsx', 'js', 'mts']) for (const root of ['src', '']) { const c = path.join(root, `${built[1]}.${ext}`); if (known.has(c)) out.push(c); }
  }
  return out;
}

// Entry points: [{ file, line, why }], plus what starts them (Dockerfile, Procfile, package.json).
function entryPoints(brain, files) {
  const known = new Set(files), out = [], seen = new Set();
  const add = (file, line, why) => { const k = `${file}:${line}`; if (!seen.has(k)) { seen.add(k); out.push({ file, line, why }); } };
  const read = (f) => { try { return fs.readFileSync(path.join(brain.root, f), 'utf8'); } catch { return ''; } };
  for (const f of files.filter((x) => !/(^|\/)(test|tests|testing|examples?|docs?)\//.test(x))) {
    const base = path.basename(f);
    if (/^Dockerfile|\.dockerfile$/i.test(base)) {
      read(f).split('\n').forEach((l, i) => { const m = l.match(/^\s*(CMD|ENTRYPOINT)\s+(.*)$/i); if (m) { add(f, i + 1, `${m[1].toUpperCase()} ${m[2].trim().slice(0, 80)}`); for (const x of filesFromCommand(m[2], known, path.dirname(f) === '.' ? '' : `${path.dirname(f)}/`)) add(x, 1, `started by ${f}`); } });
    } else if (base === 'Procfile') {
      read(f).split('\n').forEach((l, i) => { const m = l.match(/^(\w+):\s*(.*)$/); if (m) { add(f, i + 1, `${m[1]}: ${m[2].slice(0, 80)}`); for (const x of filesFromCommand(m[2], known)) add(x, 1, `started by Procfile ${m[1]}`); } });
    } else if (base === 'package.json' && !f.includes('node_modules')) {
      let pkg; try { pkg = JSON.parse(read(f)); } catch { continue; }
      const dir = path.dirname(f) === '.' ? '' : path.dirname(f);
      const rel = (p) => path.join(dir, String(p).replace(/^\.\//, ''));
      for (const k of ['start', 'serve', 'dev']) if (pkg.scripts?.[k]) for (const x of filesFromCommand(pkg.scripts[k], new Set([...known].map((y) => dir ? y.replace(`${dir}/`, '') : y)))) add(rel(x), 1, `npm ${k}: ${pkg.scripts[k].slice(0, 60)}`);
      if (typeof pkg.main === 'string' && known.has(rel(pkg.main))) add(rel(pkg.main), 1, 'package main');
      for (const [name, bin] of Object.entries(typeof pkg.bin === 'string' ? { [pkg.name || 'bin']: pkg.bin } : pkg.bin || {})) if (known.has(rel(bin))) add(rel(bin), 1, `bin ${name}`);
    } else if (base === 'manage.py' || base === 'wsgi.py' || base === 'asgi.py' || base === '__main__.py') {
      add(f, 1, base);
    }
  }
  const proseCache = new Map();
  const prose = (f) => { if (!proseCache.has(f)) proseCache.set(f, multilineStrings(read(f).split('\n'), f)); return proseCache.get(f); };
  const TESTISH = /(^|\/)(test|tests|testing|examples?|docs?)\//;
  // Code lines that start something (git grep: one call, no file reads).
  const re = '__name__\\s*==|func\\s+main\\s*\\(|void\\s+main\\s*\\(|fun\\s+main\\s*\\(|@SpringBootApplication|=\\s*(FastAPI|Flask|Quart|Starlette|Sanic|Litestar)\\(|def\\s+create_app\\(|uvicorn\\.run\\(|app\\.run\\(|run_app\\(|\\.listen\\(|ListenAndServe|\\.Run\\(';
  for (const l of (brain.git(['grep', '-n', '-I', '--untracked', '-E', re]) || '').split('\n').filter(Boolean)) {
    const m = l.match(/^(.*?):(\d+):(.*)$/);
    if (!m || !CODE_EXT.test(m[1]) || /(^|\/)(test|tests|testing|examples?|docs?|scripts\/bench)\/|_test\.|\.test\.|Test\./.test(m[1]) || m[1].startsWith('brain/')) continue;
    for (const [rx, why, ext] of ENTRY_LINES) if (ext.test(m[1]) && rx.test(m[3])) { if (!prose(m[1]).has(Number(m[2]))) add(m[1], Number(m[2]), why); break; }
  }
  return out;
}

// Calls made by a range of lines (strings blanked).
function callsIn(lines, from, to, prose = new Set()) {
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
function resolve(code, file, lines, name) {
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

// Environment variables and config keys read in these lines: [{ name, required, line }].
const ENV_RES = [
  [/os\.environ\[\s*['"]([A-Z][A-Z0-9_]+)['"]\s*\]/g, true],
  [/os\.environ\.get\(\s*['"]([A-Z][A-Z0-9_]+)['"]\s*\)/g, false],
  [/os\.(?:environ\.get|getenv)\(\s*['"]([A-Z][A-Z0-9_]+)['"]\s*,/g, false],
  [/os\.getenv\(\s*['"]([A-Z][A-Z0-9_]+)['"]\s*\)/g, false],
  [/process\.env\.([A-Z][A-Z0-9_]+)(?![A-Z0-9_])(?!\s*(?:\?\?|\|\|))/g, true],
  [/process\.env\.([A-Z][A-Z0-9_]+)\s*(?:\?\?|\|\|)/g, false],
  [/process\.env\[\s*['"]([A-Z][A-Z0-9_]+)['"]\s*\]/g, true],
  [/System\.getenv\(\s*"([A-Z][A-Z0-9_]+)"\s*\)/g, true],
  [/os\.(?:Getenv|LookupEnv)\(\s*"([A-Z][A-Z0-9_]+)"\s*\)/g, false],
  [/\$\{([A-Z][A-Z0-9_]+)\}/g, true], // Spring/compose placeholders
];
export function envReads(lines, from = 1, to = lines.length, prose = new Set()) {
  const out = [];
  for (let i = from; i <= to && i <= lines.length; i++) {
    const l = lines[i - 1] || '';
    if (prose.has(i) || /^\s*(?:\/\/|#|\*)/.test(l)) continue;
    for (const [re, required] of ENV_RES) for (const m of l.matchAll(re)) out.push({ name: m[1], required, line: i });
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
  const extra = (brain.git(['ls-files', '--cached', '--others', '--exclude-standard']) || '').split('\n').filter((f) => f && /(^|\/)(Dockerfile[^/]*|[^/]*\.dockerfile|Procfile|package\.json|(docker-)?compose[\w.-]*\.ya?ml|manage\.py|wsgi\.py|asgi\.py|__main__\.py)$/i.test(f) && !f.includes('node_modules'));
  all = [...new Set([...files, ...extra])];
  const entries = entryPoints(brain, all);
  const texts = new Map();
  const linesOf = (f) => { if (!texts.has(f)) { let t = ''; try { t = fs.readFileSync(path.join(brain.root, f), 'utf8'); } catch { /* gone */ } const ls = t.split('\n'); ls.prose = multilineStrings(ls, f); texts.set(f, ls); } return texts.get(f); };
  const syms = (f) => allSymbols(code).filter((s) => s.file === f && s.kind !== 'file');
  const chain = new Map(), queue = [];
  const env = [];
  const push = (s, d, via) => { const k = `${s.file}\0${s.name}\0${s.line}`; if (chain.has(k) || chain.size >= max) return; chain.set(k, { s, depth: d, via }); queue.push(chain.get(k)); };
  // Which entries start the service, and which are one-off scripts (release tools, seeders): the
  // chain starts from the service's when there are any.
  const SCRIPT = (e) => /python __main__ block/.test(e.why) && !/started by|npm|bin /.test(e.why) || /(^|\/)(scripts?|tools|hack|ci|bin)\//.test(e.file);
  const codeEntries = entries.filter((x) => CODE_EXT.test(x.file) && !/\.(ya?ml|json)$/.test(x.file));
  const service = codeEntries.filter((e) => !SCRIPT(e));
  const roots = service.length ? service : codeEntries;
  const scripts = service.length ? codeEntries.filter(SCRIPT) : [];
  // A module runs its top-level code when it is loaded (Python and JS imports): that code's calls
  // and env reads are on the path, and so are the repo modules it imports.
  const loaded = new Map();
  const loadModule = (file, d, via) => {
    if (loaded.has(file) || d > depth || loaded.size > 200 || VENDORED.test(file)) return;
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
    const around = defs.filter((x) => x.kind !== 'class' && x.line <= e.line && x.end >= e.line).pop();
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
  for (const v of env) { const k = v.name; if (!seenEnv.has(k) || v.required && !seenEnv.get(k).required) seenEnv.set(k, v); }
  const list = [...chain.values()];
  return { entries, scripts, modules: [...loaded.keys()], chain: list, env: [...seenEnv.values()], infra: composeServices(brain, all), files: new Set([...list.map((c) => c.s.file), ...roots.map((e) => e.file), ...loaded.keys()]), keys: new Set(list.map((c) => `${c.s.file}\0${c.s.name}`)) };
}

export function formatBoot(b, { limit = 30 } = {}) {
  const out = [`boot: ${b.entries.length - (b.scripts?.length || 0)} entry point(s), ${b.chain.length} definition(s) on the startup chain, ${b.env.length} env var(s), ${b.infra.length} service(s)`];
  if (!b.entries.length) { out.push('No entry point found (no main, server start, app factory, Dockerfile CMD, Procfile or start script).'); return out.join('\n'); }
  out.push('', 'ENTRY');
  for (const e of b.entries.slice(0, 12)) out.push(`  ${e.file}:${e.line}  ${e.why}`);
  if (b.scripts?.length) out.push(`  (and ${b.scripts.length} script(s) run by hand, left off the chain: ${b.scripts.slice(0, 4).map((e) => e.file).join(', ')}${b.scripts.length > 4 ? ', ...' : ''})`);
  if (b.modules?.length > 1) out.push('', `MODULES LOADED AT START (${b.modules.length}): ${b.modules.slice(0, 10).join(', ')}${b.modules.length > 10 ? ', ...' : ''}`);
  out.push('', 'STARTUP CHAIN (depth, definition, called from)');
  for (const c of [...b.chain].sort((x, y) => x.depth - y.depth).slice(0, limit)) out.push(`  ${c.depth} ${c.s.file}:${c.s.line} ${c.s.name}  <- ${c.via}`);
  if (b.chain.length > limit) out.push(`  ... ${b.chain.length - limit} more (--limit N)`);
  if (b.env.length) {
    out.push('', 'ENV READ ON THE WAY (required: read with no default, so a missing value fails the start)');
    for (const v of [...b.env].sort((x, y) => Number(y.required) - Number(x.required)).slice(0, 25)) out.push(`  ${v.name}${v.required ? ' required' : ''}  at ${v.file}:${v.line}`);
  }
  if (b.infra.length) {
    out.push('', 'INFRA (compose services)');
    for (const s of b.infra.slice(0, 15)) out.push(`  ${s.name}${s.image ? ` (${s.image})` : ''}${s.depends.length ? `  waits for ${s.depends.join(', ')}` : ''}  in ${s.file}`);
  }
  return out.join('\n');
}
