// How a repo gets started, discovered rather than assumed. A service can be started by a Dockerfile,
// a Makefile target, a justfile, a shell script, an npm script, a compose service, a CI step, a
// Kubernetes manifest, a systemd unit, a platform file (render, fly, railway...), a console script
// in pyproject, a Gradle main class, or a chain of these (CMD -> ./start.sh -> make run ->
// python -m app). No list can be complete, so this reads every file that holds commands, follows
// each start-like command through the launchers it calls to the code it runs, and reports the
// start commands it could NOT trace to code, so the agent reads those instead of trusting a map
// with a hole in it. People (or agents) add what the repo can't show with `boot add`.
import fs from 'node:fs';
import path from 'node:path';
import { parseYaml, stringifyYaml } from './yaml.mjs';

// A command whose launcher entry, target or own text says it starts something.
const START_WORD = /(?:^|[\s:_\-/.])(start|serve|server|run|runserver|up|dev|boot|web|app|api|main|worker|launch|prod|production|daemon|entrypoint|listen)(?=[\s:_\-/.]|$)/i;
const SKIP_DIR = /(^|\/)(node_modules|vendor|third_party|\.venv|venv|site-packages|test|tests|testing|examples?|docs?|fixtures?)\//;
// Keys that hold a command in YAML, TOML, JSON and ini-style files.
const CMD_KEY = /^(command|cmd|cmds|entrypoint|entryPoint|args|script|run|exec|ExecStart|startCommand|start_command|start|program|web|worker|release|main)$/;
const KIND_STARTS = new Set(['docker', 'procfile', 'compose', 'systemd', 'supervisor', 'k8s', 'platform', 'taught', 'pyproject', 'gradle', 'maven', 'pm2']);

// What kind of launcher a file is, or null. One pass over the file list, no reads (except a shebang).
export function launcherKind(f, root) {
  if (SKIP_DIR.test(f)) return null;
  const b = path.basename(f);
  if (/^(GNU)?makefile$|\.mk$/i.test(b)) return 'make';
  if (/^\.?justfile$/i.test(b)) return 'just';
  if (/^taskfile(\.dist)?\.ya?ml$/i.test(b)) return 'task';
  if (/^Dockerfile|\.dockerfile$|^Containerfile$/i.test(b)) return 'docker';
  if (b === 'Procfile' || /^Procfile\./.test(b)) return 'procfile';
  if (/^(docker-)?compose[\w.-]*\.ya?ml$/i.test(b)) return 'compose';
  if (b === 'package.json') return 'npm';
  if (b === 'pyproject.toml' || b === 'setup.cfg' || b === 'setup.py') return 'pyproject';
  if (/^build\.gradle(\.kts)?$/.test(b)) return 'gradle';
  if (b === 'pom.xml') return 'maven';
  if (/\.(service|socket)$/.test(b) && !/\.(m?[jt]s|py|go)$/.test(b)) return 'systemd';
  if (/^supervisor(d)?[\w.-]*\.conf$|\.supervisor\.conf$/i.test(b)) return 'supervisor';
  if (/^(ecosystem|pm2)[\w.-]*\.config\.c?js$/.test(b)) return 'pm2';
  if (/(^|\/)\.github\/workflows\/[^/]+\.ya?ml$/.test(f) || /^\.gitlab-ci\.ya?ml$|^\.?circleci\/config\.ya?ml$|^Jenkinsfile$|^azure-pipelines\.ya?ml$|^bitbucket-pipelines\.ya?ml$/.test(f)) return 'ci';
  if (/(^|\/)(k8s|kube|kubernetes|manifests?|deploy(ment)?s?|helm|charts?|infra|ops)\/.*\.ya?ml$/i.test(f)) return 'k8s';
  if (/^(app|render|fly|railway|vercel|netlify|heroku|serverless|nixpacks|Aptfile|cloudbuild|skaffold|tilt|devspace)[\w.-]*\.(ya?ml|toml|json)$|^app\.json$|^Tiltfile$/i.test(b)) return 'platform';
  if (/\.(sh|bash|zsh)$/.test(b)) return 'shell';
  if (!path.extname(b) && /^(bin|scripts?|tools|hack|docker|\.)?(\/|$)/.test(path.dirname(f) + '/') && root) {
    try { const fd = fs.openSync(path.join(root, f), 'r'); const buf = Buffer.alloc(64); fs.readSync(fd, buf, 0, 64, 0); fs.closeSync(fd); if (/^#!.*\b(sh|bash|zsh|dash)\b/.test(buf.toString())) return 'shell'; } catch { /* unreadable */ }
  }
  return null;
}

// Make-style variables: NAME = value, NAME ?= value, NAME := value, export NAME=value.
function variables(lines) {
  const v = Object.create(null);
  for (const l of lines) { const m = l.match(/^(?:export\s+)?([A-Za-z_][\w]*)\s*(?:\?|:|::|\+)?=\s*(.*)$/); if (m && !/^\t/.test(l)) v[m[1]] = m[2].trim().replace(/^["']|["']$/g, ''); }
  return v;
}
const expand = (s, vars) => s.replace(/\$[({]([A-Za-z_]\w*)[)}]/g, (all, k) => (k in vars ? vars[k] : k === 'MAKE' ? 'make' : all));

// Commands a YAML/TOML/JSON/ini file holds under command keys: inline values, `- item` lists and
// `|` blocks. The name is the closest enclosing key that isn't a command key (a task, service, step).
function keyedCommands(lines, kind) {
  const out = [], stack = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!l.trim() || /^\s*(#|\/\/)/.test(l)) continue;
    const ind = l.match(/^\s*/)[0].length;
    while (stack.length && stack[stack.length - 1].ind >= ind) stack.pop();
    const m = l.match(/^(\s*)(?:-\s+)?["']?([\w.-]+)["']?\s*[:=]\s*(.*?)\s*,?$/);
    if (!m) continue;
    const key = m[2], val = m[3];
    const named = l.match(/^\s*-\s+name:\s*(.+)$/);
    if (!CMD_KEY.test(key)) { stack.push({ ind, name: named ? named[1].replace(/["']/g, '') : key }); continue; }
    const name = stack.length ? stack[stack.length - 1].name : key;
    const add = (cmd, line) => { cmd = cmd.replace(/^["']|["']$/g, '').trim(); if (cmd && !/^[{[]$/.test(cmd)) out.push({ name, line, cmd, kind }); };
    // command/args/entrypoint lists are one command split into words; cmds/script/run lists are steps.
    const joinItems = /^(command|args|entrypoint|entryPoint)$/.test(key);
    let joined = null;
    if (val && !/^[|>][-+]?$/.test(val)) { add(val.replace(/^\[|\]$/g, '').replace(/["'],\s*["']/g, ' '), i + 1); continue; }
    // A block under the key: list items or a literal block, more indented than the key.
    for (let j = i + 1; j < lines.length; j++) {
      const n = lines[j];
      if (!n.trim()) continue;
      if (n.match(/^\s*/)[0].length <= ind && !/^\s*-\s/.test(n.slice(ind))) break;
      if (n.match(/^\s*/)[0].length < ind) break;
      const item = n.match(/^\s*-\s+(.*)$/);
      if (item && !/^[\w.-]+:\s/.test(item[1])) { if (joinItems) { const w = item[1].replace(/^["']|["']$/g, ''); if (joined) joined.cmd += ` ${w}`; else { joined = { name, line: j + 1, cmd: w, kind }; out.push(joined); } } else add(item[1], j + 1); } else if (!item && val) add(n, j + 1); else if (item) break;
      i = j;
    }
  }
  return out;
}

// Every command a launcher holds: [{ name, line, cmd, start, refs? }].
function commandsOf(f, kind, text) {
  const lines = text.split('\n'), dir = path.dirname(f);
  const out = [];
  const push = (name, line, cmd, start) => out.push({ name, line, cmd, start });
  if (kind === 'make' || kind === 'just') {
    const vars = variables(lines);
    let cur = null;
    lines.forEach((l, i) => {
      const t = kind === 'make' ? l.match(/^([A-Za-z0-9_.\-/%$(){}]+(?:\s+[A-Za-z0-9_.\-/%]+)*)\s*:(?![=:])\s*(.*)$/) : l.match(/^@?([A-Za-z0-9_-]+)(?:\s+[^:=]*)?:(?!=)\s*(.*)$/);
      if (t && !/^\s/.test(l) && !/^\./.test(t[1])) {
        cur = t[1].split(/\s+/)[0];
        // Prerequisites that are other targets run first: `run: build migrate`.
        for (const dep of (t[2] || '').split(/\s+/).filter((x) => /^[A-Za-z][\w-]*$/.test(x))) push(cur, i + 1, `${kind} ${dep}`, START_WORD.test(cur));
        return;
      }
      const r = kind === 'make' ? l.match(/^\t[@+\-]*(.*)$/) : l.match(/^\s+[@\-]*(.*)$/);
      if (cur && r && r[1].trim() && !/^\s*#/.test(r[1])) push(cur, i + 1, expand(r[1], vars), START_WORD.test(cur));
      else if (!/^\s/.test(l) && l.trim()) cur = null;
    });
  } else if (kind === 'shell') {
    const vars = variables(lines), name = path.basename(f);
    lines.forEach((l, i) => { const s = l.trim(); if (s && !s.startsWith('#') && !/^(if|then|else|elif|fi|do|done|case|esac|for|while|set|local|echo|printf|export\s+\w+=|[A-Za-z_]\w*=)/.test(s)) push(name, i + 1, expand(s, vars), START_WORD.test(name) || /entrypoint|docker/.test(f)); });
  } else if (kind === 'docker') {
    let joined = '', at = 0;
    lines.forEach((l, i) => {
      if (!joined) at = i + 1;
      joined += l.replace(/\\\s*$/, ' ');
      if (/\\\s*$/.test(l)) return;
      const m = joined.match(/^\s*(CMD|ENTRYPOINT)\s+(.*)$/i);
      if (m) push(m[1].toUpperCase(), at, m[2].trim(), true);
      joined = '';
    });
  } else if (kind === 'procfile') {
    lines.forEach((l, i) => { const m = l.match(/^([\w-]+):\s*(.*)$/); if (m) push(m[1], i + 1, m[2], true); });
  } else if (kind === 'npm') {
    let pkg; try { pkg = JSON.parse(text); } catch { return out; }
    const lineOf = (k) => Math.max(1, lines.findIndex((l) => l.includes(`"${k}"`)) + 1);
    for (const [k, v] of Object.entries(pkg.scripts || {})) push(k, lineOf(k), String(v), /^(start|serve|dev|prod|server|start:.*|serve:.*)$/.test(k));
    if (typeof pkg.main === 'string') push('main', lineOf('main'), `node ${pkg.main}`, !pkg.scripts?.start);
    for (const [name, bin] of Object.entries(typeof pkg.bin === 'string' ? { [pkg.name || 'bin']: pkg.bin } : pkg.bin || {})) push(`bin ${name}`, lineOf('bin'), `node ${bin}`, true);
  } else if (kind === 'pyproject') {
    // Console scripts: name = "pkg.mod:func" ([project.scripts], poetry, setup.cfg, setup.py).
    let sect = '';
    lines.forEach((l, i) => { const h = l.match(/^\s*\[+([^\]]+)\]+/); if (h) sect = h[1]; for (const m of l.matchAll(/["']?([\w.-]+)["']?\s*=\s*["']?([A-Za-z_][\w.]*):([A-Za-z_][\w.]*)["']?/g)) push(/scripts|entry_points|entry-points/.test(sect) || !sect ? `script ${m[1]}` : `${sect} ${m[1]}`, i + 1, `${m[2]}:${m[3]}`, true); });
  } else if (kind === 'gradle' || kind === 'maven') {
    lines.forEach((l, i) => { const m = l.match(/mainClass(?:Name)?(?:\.set)?\s*[=(]?\s*\(?\s*["']([\w.$]+)["']|<(?:mainClass|start-class|exec\.mainClass)>\s*([\w.$]+)\s*</); if (m) push('main class', i + 1, m[1] || m[2], true); });
  } else if (kind === 'systemd' || kind === 'supervisor') {
    lines.forEach((l, i) => { const m = l.match(/^\s*(ExecStart|ExecStartPre|command)\s*=\s*(.*)$/); if (m) push(m[1], i + 1, m[2].replace(/^[-@+!]+/, ''), true); });
  } else if (kind === 'compose') {
    // A service that runs someone else's image (image:, no build:) runs no code of this repo.
    const own = new Set(), imageOnly = new Set();
    { let svc = null, img = false, built = false; const flush = () => { if (svc && img && !built) imageOnly.add(svc); else if (svc) own.add(svc); };
      for (const l of lines) { const sv = l.match(/^ {2}([\w.-]+):\s*$/); if (sv) { flush(); svc = sv[1]; img = false; built = false; } if (/^\s{4}image:/.test(l)) img = true; if (/^\s{4}build:/.test(l)) built = true; } flush(); }
    for (const c of keyedCommands(lines, kind)) if (!imageOnly.has(c.name) && /^\s*-?\s*(command|entrypoint)\s*:/.test(lines[c.line - 1]) || !imageOnly.has(c.name) && /^\s*-\s/.test(lines[c.line - 1]) && /^\s*(command|entrypoint)\s*:/.test(lines.slice(0, c.line - 1).reverse().find((x) => !/^\s*-\s/.test(x)) || '')) push(c.name, c.line, c.cmd, true);
    // build: ./backend (or context:/dockerfile:) starts that folder's Dockerfile.
    let svc = null, ctx = null;
    lines.forEach((l, i) => {
      const s = l.match(/^ {2}([\w.-]+):\s*$/); if (s) { svc = s[1]; ctx = null; }
      const b = l.match(/^\s+build:\s*["']?([^"'\s{]+)["']?\s*$/); if (svc && b) push(svc, i + 1, `@dockerfile ${path.join(dir, b[1], 'Dockerfile')}`, true);
      const c = l.match(/^\s+context:\s*["']?([^"'\s]+)/); if (svc && c) { ctx = c[1]; push(svc, i + 1, `@dockerfile ${path.join(dir, ctx, 'Dockerfile')}`, true); }
      const d = l.match(/^\s+dockerfile:\s*["']?([^"'\s]+)/); if (svc && d) push(svc, i + 1, `@dockerfile ${path.join(dir, ctx || '.', d[1])}`, true);
    });
  } else {
    // task, ci, k8s, platform, pm2: commands under command keys.
    const keyed = /\.json$/.test(f) ? text.replace(/[{}]/g, '\n').split('\n') : lines;
    const CI_START = /\b(start|serve|server|deploy|launch|boot)\b|\bup\b/i;
    for (const c of keyedCommands(keyed, kind)) push(c.name, c.line, c.cmd, KIND_STARTS.has(kind) || (kind === 'ci' ? CI_START.test(c.name) : START_WORD.test(c.name)));
  }
  // Remove the obvious non-starts: tests, lint, format, install.
  for (const c of out) if (/^(test|tests|lint|fmt|format|check|install|clean|docs?|ci|coverage|typecheck|release|publish|bump)\b|\b(tests?|lint|pre-commit|coverage|playwright|e2e)\b/i.test(c.name)) c.start = false;
  return out;
}

// One simple command into the repo files it runs and the launchers it calls next.
function resolveOne(cmd, ctx) {
  const { known, dir, launchers } = ctx;
  const files = [], next = [];
  const toks = cmd.replace(/["'[\],]/g, ' ').split(/\s+/).filter(Boolean);
  while (toks.length && (/^[A-Za-z_]\w*=/.test(toks[0]) || /^(exec|sudo|nohup|env|time|command|npx|poetry|pipenv|uv|pdm|hatch|rye|bundle|dotenv|cross-env|op|doppler|infisical|tini|dumb-init|gosu|su-exec)$/.test(toks[0]) || /^(run|--)$/.test(toks[0]) && /^(poetry|uv|pdm|pipenv|hatch|rye)$/.test(ctx.prev || ''))) { ctx.prev = toks.shift(); if (/^(gosu|su-exec)$/.test(ctx.prev)) toks.shift(); }
  if (!toks.length) return { files, next };
  const at = (p) => { for (const c of [path.normalize(path.join(dir, p)), path.normalize(p)]) if (known.has(c) || launchers.has(c)) return c; return null; };
  const inDir = (d) => { const base = path.normalize(path.join(dir, d)).replace(/\/$/, ''); for (const n of ['main.go', 'main.py', '__main__.py', 'app.py', 'server.py', 'index.js', 'index.ts', 'main.ts', 'server.js', 'server.ts', 'src/main.rs', 'main.rs', 'Program.cs']) { const c = path.join(base === '.' ? '' : base, n); if (known.has(c)) return c; } return null; };
  const head = toks[0].replace(/^\.\//, '');
  const target = (k, names) => { for (const n of names.length ? names : ['']) next.push({ kind: k, dir: ctx.subdir || dir, name: n }); };
  const args = toks.slice(1).filter((t) => !t.startsWith('-') && !t.includes('='));
  // Another launcher: make/just/task/npm targets, compose up, a script.
  if (/^(make|gmake|\$\(MAKE\))$/.test(head)) { const c = toks.indexOf('-C'); if (c > 0) ctx.subdir = path.join(dir, toks[c + 1]); target('make', args.filter((t) => t !== toks[c + 1])); return { files, next }; }
  if (head === 'just' || head === 'task') { target(head, args); return { files, next }; }
  if (/^(npm|yarn|pnpm|bun)$/.test(head)) {
    const pre = toks.indexOf('--prefix'); if (pre > 0) ctx.subdir = path.join(dir, toks[pre + 1]);
    const rest = args.filter((t) => t !== toks[pre + 1]);
    const name = /^(run|run-script)$/.test(rest[0]) ? rest[1] : rest[0];
    if (name && !/^(install|ci|add|i|test|exec)$/.test(name)) target('npm', [name]);
    return { files, next };
  }
  if (/^docker(-compose)?$/.test(head) && toks.includes('up')) { const svcs = toks.slice(toks.indexOf('up') + 1).filter((t) => !t.startsWith('-')); target('compose', svcs); return { files, next }; }
  if (/^(sh|bash|zsh|source|\.)$/.test(head) && toks[1]) { const s = at(toks[1].replace(/^\.\//, '')); if (s) next.push({ file: s }); return { files, next }; }
  const self = at(head); if (self && launchers.has(self)) { next.push({ file: self }); return { files, next }; }
  // Code: paths, python -m mod, mod:app, go run dir, cargo run --bin, a main class, a folder.
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i].replace(/^\.\//, '');
    if (/^-/.test(t) && t !== '-m') continue;
    const p = at(t); if (p && known.has(p) && !launchers.has(p)) { files.push({ file: p }); continue; }
    if (t === '-m' && toks[i + 1]) { const mod = toks[++i].replace(/\./g, '/'); for (const c of [`${mod}/__main__.py`, `${mod}.py`, `src/${mod}/__main__.py`, `src/${mod}.py`]) { const q = at(c); if (q) { files.push({ file: q }); break; } } continue; }
    const mod = t.match(/^([A-Za-z_][\w.]*):([\w.]+)(?:\(\))?$/);
    if (mod) { const b = mod[1].replace(/\./g, '/'); for (const c of [`${b}.py`, `${b}/__init__.py`, `src/${b}.py`, `${b}.js`, `${b}.ts`]) { const q = at(c); if (q) { files.push({ file: q, sym: mod[2].split('.').pop() }); break; } } continue; }
    if (/^[a-z][\w]*(\.[a-z_][\w]*)+\.[A-Z][\w$]*$/.test(t)) { const rel = t.replace(/\$.*$/, '').replace(/\./g, '/'); for (const k of known) if (/\.(java|kt|scala|groovy)$/.test(k) && k.replace(/\.\w+$/, '').endsWith(rel)) { files.push({ file: k }); break; } continue; }
    if (/^[A-Za-z_][\w]*\.[A-Za-z_][\w.]*$/.test(t) && !/\.(js|ts|py|sh|json|ya?ml|toml|txt|md|cfg|conf|ini)$/.test(t)) { const b = t.replace(/\./g, '/'); for (const c of [`${b}.py`, `${b}/__init__.py`, `src/${b}.py`]) { const q = at(c); if (q) { files.push({ file: q }); break; } } }
    if (/^(go)$/.test(head) && /^(run|build)$/.test(toks[1]) && i >= 2 && !t.startsWith('-')) { const d = inDir(t === '.' ? '' : t); if (d) files.push({ file: d }); }
    if (head === 'cargo' && toks[1] === 'run' && i === 1) { const bi = toks.indexOf('--bin'); const q = bi > 0 ? at(`src/bin/${toks[bi + 1]}.rs`) : at('src/main.rs'); if (q) files.push({ file: q }); }
    const built = t.match(/^(?:dist|build|lib|out)\/(.+)\.(?:c|m)?js$/);
    if (built) for (const ext of ['ts', 'tsx', 'js', 'mts']) for (const root of ['src', '']) { const q = at(path.join(root, `${built[1]}.${ext}`)); if (q) files.push({ file: q }); }
    if (/^fastapi$/.test(t) && /\b(run|dev)\b/.test(cmd) && !/\.py\b/.test(cmd)) for (const c of ['app/main.py', 'main.py']) { const q = at(c); if (q) files.push({ file: q }); }
    if (i > 0 && /^\.?\/?[\w-]+\/?$/.test(toks[i]) && /\/$|^\.\//.test(toks[i]) && /^(node|python3?|deno|bun|tsx|ts-node|go)$/.test(head)) { const d = inDir(t); if (d) files.push({ file: d }); }
  }
  return { files, next };
}

function taught(root) {
  const f = path.join(root, 'brain', 'boot.yaml');
  try { return parseYaml(fs.readFileSync(f, 'utf8')) || {}; } catch { return {}; }
}

// `boot add "<command or file>" [--why ...] [--dir ...]`: record a way the system starts that the
// repo itself doesn't show (a cloud console setting, a deploy repo, a manual step).
export function bootAdd(brain, what, { why = '', dir = '' } = {}) {
  const f = path.join(brain.root, 'brain', 'boot.yaml');
  const t = taught(brain.root);
  const starts = Array.isArray(t.starts) ? t.starts : [];
  if (starts.some((s) => s.run === what)) return `Already known: ${what}`;
  starts.push({ run: what, ...(why ? { why } : {}), ...(dir ? { dir } : {}) });
  fs.writeFileSync(f, `# Ways this system starts that the repo can't show (neurolane boot add). Read by \`boot\` and \`review\`.\n${stringifyYaml({ ...t, starts })}`);
  return `Recorded in brain/boot.yaml: ${what}${why ? ` (${why})` : ''}. \`boot\` now follows it.`;
}

// Discover: launchers, their commands, and what each start-like command reaches.
// Returns { entries: [{ file, line, why, sym? }], untraced: [{ file, line, name, cmd }], kinds: {kind: n}, starts: n }.
export function discoverLaunch(root, allFiles, known) {
  const launchers = new Map();
  for (const f of allFiles) { const k = launcherKind(f, root); if (k) launchers.set(f, k); }
  const t = taught(root);
  for (const g of Array.isArray(t.launchers) ? t.launchers : []) for (const f of allFiles) if (f === g || f.startsWith(`${String(g).replace(/\/$/, '')}/`)) launchers.set(f, 'shell');
  const cmds = new Map();
  const cmdsOf = (f) => {
    if (!cmds.has(f)) { let text = ''; try { text = fs.readFileSync(path.join(root, f), 'utf8'); } catch { /* gone */ } cmds.set(f, text.length > 400000 ? [] : commandsOf(f, launchers.get(f), text)); }
    return cmds.get(f);
  };
  const roots = [];
  for (const [f] of launchers) for (const c of cmdsOf(f)) if (c.start) roots.push({ file: f, ...c });
  for (const s of Array.isArray(t.starts) ? t.starts : []) if (s?.run) roots.push({ file: 'brain/boot.yaml', line: 1, name: s.why || 'taught', cmd: String(s.run), start: true, dir: s.dir || '' });
  // Which launcher file a named target lives in, nearest the calling folder.
  const KFILES = { make: ['Makefile', 'makefile', 'GNUmakefile'], just: ['justfile', 'Justfile', '.justfile'], task: ['Taskfile.yml', 'Taskfile.yaml'], npm: ['package.json'] };
  const findTarget = (n) => {
    if (n.file) return cmdsOf(n.file).map((c) => ({ file: n.file, ...c }));
    if (n.kind === 'compose') { const out = []; for (const [f, k] of launchers) if (k === 'compose') out.push(...cmdsOf(f).filter((c) => !n.name || c.name === n.name).map((c) => ({ file: f, ...c }))); return out; }
    for (let d = path.normalize(n.dir || '.'); ; d = path.dirname(d)) {
      for (const b of KFILES[n.kind] || []) { const f = d === '.' ? b : path.join(d, b); if (launchers.has(f)) return cmdsOf(f).filter((c) => c.name === n.name || !n.name && cmdsOf(f).indexOf(c) === 0).map((c) => ({ file: f, ...c })); }
      if (d === '.' || d === '/' || d === '') return [];
    }
  };
  const entries = [], untraced = [];
  const byKey = new Map();
  // The first chain to reach a file names it: outermost start commands go first.
  const add = (file, why, sym, line = 1) => { const k = `${file}\0${line}\0${sym || ''}`; if (!byKey.has(k)) { const e = { file, line, why, sym }; byKey.set(k, e); entries.push(e); } };
  // A start command another start command reaches (CMD under compose, a script under make) is an
  // inner step: the chain is named from the outermost one.
  const inner = new Set();
  const keyOf = (c) => `${c.file}:${c.line}:${c.cmd}`;
  for (const r of roots) for (const part of r.cmd.split(/\s*(?:&&|\|\||;|\|)\s*/)) {
    const df = part.match(/^@dockerfile (.+)$/);
    if (df) { const f = path.normalize(df[1]); if (launchers.has(f)) for (const n of cmdsOf(f)) inner.add(keyOf({ file: f, ...n })); continue; }
    const dir = r.dir || (path.dirname(r.file) === '.' ? '' : path.dirname(r.file));
    for (const n of resolveOne(part.trim(), { known, launchers, dir }).next) for (const c2 of findTarget(n)) if (keyOf(c2) !== keyOf(r)) inner.add(keyOf(c2));
  }
  roots.sort((a, b) => Number(inner.has(keyOf(a))) - Number(inner.has(keyOf(b))));
  for (const r of roots) {
    const isInner = inner.has(keyOf(r));
    let reached = false;
    const visited = new Set();
    const walk = (c, trail, depth) => {
      const key = `${c.file}:${c.line}:${c.cmd}`;
      if (visited.has(key) || depth > 6) return;
      visited.add(key);
      const here = `${c.file === 'brain/boot.yaml' ? 'boot.yaml' : c.file}${c.name && !/^(CMD|ENTRYPOINT)$/.test(c.name) ? ` ${c.name}` : ''}`;
      const label = trail ? `${trail} -> ${here}` : here;
      const df = c.cmd.match(/^@dockerfile (.+)$/);
      if (df) { const f = path.normalize(df[1]); if (launchers.has(f)) { for (const n of cmdsOf(f)) walk({ file: f, ...n }, label, depth + 1); } return; }
      const dir = c.dir !== undefined && c.dir !== '' ? c.dir : path.dirname(c.file);
      for (const part of c.cmd.split(/\s*(?:&&|\|\||;|\|)\s*/)) {
        const ctx = { known, launchers, dir: dir === '.' ? '' : dir };
        const { files, next } = resolveOne(part.trim(), ctx);
        for (const x of files) { reached = true; add(x.file, `started by ${label}: ${part.trim().slice(0, 60)}`, x.sym); }
        for (const n of next) for (const c2 of findTarget(n)) { reached = true; walk(c2, label, depth + 1); }
      }
    };
    walk(r, '', 0);
    if (reached && r.file !== 'brain/boot.yaml') add(r.file, `${r.name && !/^(CMD|ENTRYPOINT)$/.test(r.name) ? `${r.name}: ` : `${r.name} `}${r.cmd.replace(/^@dockerfile /, 'builds ').slice(0, 80)}`, undefined, r.line);
    else if (reached) add('brain/boot.yaml', `taught: ${r.cmd.slice(0, 80)}`, undefined, 1);
    if (!reached && !/^@dockerfile /.test(r.cmd)) untraced.push({ file: r.file, line: r.line, name: r.name, cmd: r.cmd.slice(0, 100) });
  }
  const kinds = {};
  for (const k of launchers.values()) kinds[k] = (kinds[k] || 0) + 1;
  return { entries, untraced, kinds, starts: roots.length, launcherFiles: [...launchers.keys()] };
}
