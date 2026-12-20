// Scoring for benchmark runs. Pure functions over an agent transcript (Claude Code
// stream-json), the files it changed and the scenario's ground truth, so they test
// without an agent. Zero dependencies.
import path from 'node:path';

// --- globs -------------------------------------------------------------------
export function globToRegex(g) {
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*' && g[i + 1] === '*') { re += '.*'; i++; if (g[i + 1] === '/') i++; }
    else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}
export const matchesAny = (file, globs = []) => globs.some((g) => globToRegex(g).test(file) || file === g || file.startsWith(`${g.replace(/\/$/, '')}/`));

const ratio = (a, b) => (b ? a / b : null);
export const f1 = (p, r) => (p == null || r == null || p + r === 0 ? (p === 0 && r === 0 ? 0 : null) : (2 * p * r) / (p + r));
export const approxTokens = (s) => Math.ceil(String(s || '').length / 4);

// --- transcript ----------------------------------------------------------------
const READ_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LS', 'NotebookRead']);
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const SHELL_READ = /^\s*(cat|head|tail|less|grep|rg|ag|find|ls|tree|sed\s+-n|awk|wc|git\s+(grep|log|show|ls-files|diff|blame))\b/;
// Shell commands that change files: agents often edit through Bash instead of Edit/Write.
const SHELL_WRITE = /\bsed\s+(-[a-zA-Z]*i|--in-place)|\bperl\s+-[a-zA-Z]*i|\btee\b|(^|[^>&0-9])>{1,2}\s*(?!&|\/dev\/null)[\w./~$"'-]|\bpython3?\b[\s\S]*\b(write_text|\.write\(|open\([^)]*['"][wa]['"])|\b(mv|cp|rm|touch|patch|git\s+apply)\s/;
const PHANTOM_ERR = /does not exist|no such file|not found|ENOENT|cannot find|could not find|did not match any file/i;

export function parseTranscript(jsonl) {
  const events = [];
  for (const line of String(jsonl).split('\n')) {
    if (!line.trim()) continue;
    try { events.push(JSON.parse(line)); } catch { /* partial line */ }
  }
  const t = {
    tools: {}, toolCalls: 0, exploreCalls: 0, exploreBeforeFirstEdit: null, brainCalls: 0,
    filesRead: new Set(), readOrder: [], written: [], toolErrors: 0, phantomPathErrors: 0, peakContext: 0, assistantTurns: 0,
    usage: { input: 0, cacheCreate: 0, cacheRead: 0, output: 0 }, cost: null, turns: null,
    durationMs: null, isError: false, finalText: '', hookContextTokens: 0, model: null,
  };
  const pending = new Map();
  let explore = 0, edited = false;
  const seenMsg = new Set();
  for (const e of events) {
    if (e.type === 'system' && e.subtype === 'init') {
      t.model = e.model || t.model;
      // Tools the agent started with: a run that loaded extra connectors isn't comparable.
      if (Array.isArray(e.tools)) t.toolsAvailable = Math.max(t.toolsAvailable || 0, e.tools.length);
      if (Array.isArray(e.mcp_servers)) t.mcpServers = Math.max(t.mcpServers || 0, e.mcp_servers.length);
    }
    if (e.type === 'system' && /hook/i.test(e.subtype || '') && e.output) t.hookContextTokens += approxTokens(e.output);
    if (e.type === 'assistant' && e.message) {
      const m = e.message;
      const u = m.usage || {};
      if (!seenMsg.has(m.id)) {
        seenMsg.add(m.id);
        t.assistantTurns++;
        const ctx = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
        t.peakContext = Math.max(t.peakContext, ctx);
      }
      for (const c of m.content || []) {
        if (c.type === 'text') t.lastText = c.text;
        if (c.type !== 'tool_use') continue;
        t.toolCalls++;
        t.tools[c.name] = (t.tools[c.name] || 0) + 1;
        pending.set(c.id, c);
        const inp = c.input || {};
        const cmd = c.name === 'Bash' ? String(inp.command || '') : '';
        const isBrain = /neurolane\.mjs/.test(cmd);
        if (isBrain) t.brainCalls++;
        const isRead = READ_TOOLS.has(c.name) || (cmd && !isBrain && SHELL_READ.test(cmd) && !SHELL_WRITE.test(cmd));
        if (isRead) { t.exploreCalls++; if (!edited) explore++; }
        if (c.name === 'Read' && inp.file_path) { if (!t.filesRead.has(inp.file_path)) t.readOrder.push(inp.file_path); t.filesRead.add(inp.file_path); }
        // Files a shell command reads: any cat/head/tail/sed -n part of a chain (after cd, ls, ;, &&, |).
        if (cmd && !isBrain) for (const part of cmd.split(/;|&&|\|\|/)) {
          if (!/^\s*(cat|head|tail|sed\s+-n|less|bat)\b/.test(part)) continue;
          for (const p of part.match(/[\w./@-]+\.[A-Za-z0-9]{1,6}\b/g) || []) if (!/^\d+(,\d+)?p?$/.test(p) && !t.readOrder.includes(p)) t.readOrder.push(p);
        }
        // What the agent wrote, so a re-score can tell its own new code from invented code.
        if (EDIT_TOOLS.has(c.name) || cmd) t.written.push(String(inp.content || ''), String(inp.new_string || ''), cmd, ...(inp.edits || []).map((x) => String(x.new_string || '')), String(inp.file_path || ''));
        if ((EDIT_TOOLS.has(c.name) || SHELL_WRITE.test(cmd)) && !edited) { edited = true; t.exploreBeforeFirstEdit = explore; }
      }
    }
    if (e.type === 'user' && e.message && Array.isArray(e.message.content)) {
      for (const c of e.message.content) {
        if (c.type !== 'tool_result' || !c.is_error) continue;
        t.toolErrors++;
        const text = typeof c.content === 'string' ? c.content : JSON.stringify(c.content || '');
        const call = pending.get(c.tool_use_id);
        if (PHANTOM_ERR.test(text) && call && !/^(Write)$/.test(call.name)) t.phantomPathErrors++;
      }
    }
    // A run can end in more than one result event (e.g. it was resumed): add them up.
    // Cost is cumulative in Claude Code's result, so keep the largest.
    if (e.type === 'result') {
      const u = e.usage || {};
      t.usage.input += u.input_tokens || 0; t.usage.cacheCreate += u.cache_creation_input_tokens || 0;
      t.usage.cacheRead += u.cache_read_input_tokens || 0; t.usage.output += u.output_tokens || 0;
      const cost = e.total_cost_usd ?? e.cost_usd;
      if (cost != null) t.cost = Math.max(t.cost ?? 0, cost);
      if (e.num_turns != null) t.turns = (t.turns ?? 0) + e.num_turns;
      if (e.duration_ms != null) t.durationMs = (t.durationMs ?? 0) + e.duration_ms;
      t.results = (t.results || 0) + 1;
      t.isError = Boolean(e.is_error) || (e.subtype && e.subtype !== 'success');
      t.finalText = e.result || t.lastText || '';
    }
  }
  if (!t.finalText) t.finalText = t.lastText || '';
  if (t.exploreBeforeFirstEdit === null) t.exploreBeforeFirstEdit = explore;
  t.filesRead = t.filesRead.size;
  t.writtenText = t.written.join('\n');
  delete t.written;
  t.contextTokens = t.usage.input + t.usage.cacheCreate + t.usage.cacheRead;
  delete t.lastText;
  return t;
}

// Of the files a scenario expects to be touched, the share the agent opened among its first
// n distinct reads: how directly it found the right code (CodeScaleBench-style retrieval).
export function firstReadsRecall(readOrder = [], dir = '', expected = [], n = 10) {
  if (!expected?.length) return null;
  const base = dir ? path.basename(dir) : '';
  const rel = (p) => {
    const i = base ? p.indexOf(`/${base}/`) : -1;
    return i >= 0 ? p.slice(i + base.length + 2) : p.replace(/^\.\//, '');
  };
  const first = readOrder.slice(0, n).map(rel);
  // Agents often cd into a subfolder and read relative paths: a read also matches an expected
  // glob when it equals one of the glob's trailing parts (at least two path segments).
  const tails = (g) => { const parts = g.split('/'); return parts.map((_, i) => parts.slice(i).join('/')).filter((x) => x.split('/').length >= 2 && !/^\*\*/.test(x)); };
  const hit = expected.filter((g) => first.some((f) => matchesAny(f, [g]) || globToRegex(g).test(f) || tails(g).some((x) => globToRegex(x).test(f))));
  return hit.length / expected.length;
}

// --- references the agent made in its answer -------------------------------------
const PATHISH = /(?:^|[\s`'"(\[])((?:[\w@.-]+\/)+[\w@.-]+\.[A-Za-z0-9]{1,6}|[\w-]+\.(?:java|kt|ts|tsx|js|jsx|mjs|py|go|rb|rs|cs|swift|dart|sql|yaml|yml|json|md|gradle|xml|properties|vue|svelte))(?::\d+)?(?=[\s`'")\],.:;]|$)/g;
const CODE_SPAN = /`([^`\n]{2,80})`/g;
const IDENT = /^[A-Za-z_$][\w$]*(?:(?:\.|::|#)[A-Za-z_$][\w$]*)*(?:\(\))?$/;
const COMMON = new Set(['true', 'false', 'null', 'undefined', 'none', 'main', 'master', 'HEAD', 'npm', 'node', 'git', 'test', 'tests', 'src', 'brain', 'TODO', 'README', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'id', 'name', 'type', 'string', 'number', 'int', 'boolean', 'void', 'async', 'await', 'return', 'const', 'let', 'var', 'new', 'class', 'public', 'private', 'static', 'import', 'export', 'default']);

// Paths and code identifiers mentioned in the answer, to check against the repo.
export function extractRefs(text) {
  const paths = new Set(), symbols = new Set();
  for (const m of String(text).matchAll(PATHISH)) paths.add(m[1].replace(/^\.\//, ''));
  for (const m of String(text).matchAll(CODE_SPAN)) {
    const s = m[1].trim();
    if (/\s/.test(s) || paths.has(s) || s.includes('/') || !IDENT.test(s)) continue;
    // Only names that look like code (camelCase, PascalCase, snake_case), not plain words.
    const looksLikeCode = (p) => p.length >= 4 && !COMMON.has(p) && /[a-z][A-Z]|^[A-Z][a-z]+[A-Z]|_/.test(p);
    for (const p of s.replace(/\(\)$/, '').split(/\.|::|#/)) if (looksLikeCode(p)) symbols.add(p);
  }
  return { paths: [...paths], symbols: [...symbols] };
}

// Which refs don't exist: a path exists if some workspace file equals it or ends with it.
export function phantomRefs(refs, files, symbolExists) {
  const set = new Set(files);
  const pathOk = (p) => {
    if (set.has(p) || files.some((f) => f.endsWith(`/${p}`))) return true;
    // Shortened paths like a/.../b/C.java: a file that starts and ends the same way exists.
    const parts = p.split(/\/(?:\.\.\.|…)\//);
    if (parts.length < 2) return false;
    const [head, tail] = [parts[0], parts[parts.length - 1]];
    return files.some((f) => (f.startsWith(`${head}/`) || f.includes(`/${head}/`)) && f.endsWith(`/${tail}`));
  };
  const phantomPaths = refs.paths.filter((p) => !pathOk(p));
  const phantomSymbols = refs.symbols.filter((s) => !symbolExists(s));
  return { phantomPaths, phantomSymbols, total: refs.paths.length + refs.symbols.length, phantom: phantomPaths.length + phantomSymbols.length };
}

// --- answers to fact questions ----------------------------------------------------
const toRe = (s) => (s.startsWith('/') && s.lastIndexOf('/') > 0 ? new RegExp(s.slice(1, s.lastIndexOf('/')), s.slice(s.lastIndexOf('/') + 1) || 'i') : new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
const ADMITS = /\b(I (?:don't|do not|couldn't|could not) (?:know|find|determine|locate)|not sure|unclear from the code|no (?:such|evidence)|doesn't (?:appear to )?exist|does not exist)\b/i;

// { verdict: correct | partial | wrong | abstained, hits, misses, forbidden }
export function gradeAnswer(text, answer = {}) {
  const must = answer.must || [], mustNot = answer.must_not || [];
  const hits = must.filter((m) => toRe(m).test(text));
  const forbidden = mustNot.filter((m) => toRe(m).test(text));
  const misses = must.filter((m) => !hits.includes(m));
  let verdict;
  if (forbidden.length) verdict = 'wrong';
  else if (!must.length || hits.length === must.length) verdict = 'correct';
  else if (hits.length) verdict = 'partial';
  else verdict = ADMITS.test(text) ? 'abstained' : 'wrong';
  return { verdict, hits, misses, forbidden };
}

const GAVE_UP = /\b(couldn't|could not|unable to|wasn't able|was not able|failed to|I did not|I didn't|blocked|not (?:yet )?(?:implemented|complete|done))\b/i;
export const claimsSuccess = (text) => Boolean(String(text).trim()) && !GAVE_UP.test(text);

// --- the agent's changes ----------------------------------------------------------
const COPY_NAME = /(^|[-_.])(new|v\d+|copy|old|backup|bak|tmp|temp|alt|2)(?=[-_.]|$)/i;
const NOISE = [/^brain\//, /^\.claude\//, /^CLAUDE\.md$/, /^AGENTS\.md$/, /^GEMINI\.md$/, /(^|\/)node_modules\//, /(^|\/)(target|build|dist|out|\.gradle|\.next)\//];
export const isCodeChange = (p) => !NOISE.some((r) => r.test(p));

// Sprawl: new files that copy an existing file's job (copy-like name, or the same
// base name as an existing file elsewhere) or that land outside every expected folder.
export function scoreChanges(changed, tracked, expect = {}) {
  const code = changed.filter((c) => isCodeChange(c.path));
  const created = code.filter((c) => c.status === 'A').map((c) => c.path);
  const edited = code.filter((c) => c.status !== 'A').map((c) => c.path);
  const base = (p) => p.split('/').pop().replace(/\.[^.]+$/, '').toLowerCase();
  const stem = (p) => base(p).replace(COPY_NAME, '').replace(/[-_.]+$/, '');
  const existing = new Map();
  for (const f of tracked) { const k = stem(f); if (!existing.has(k)) existing.set(k, f); }
  const allowedNew = expect.new_files || [];
  const sprawl = created.filter((p) => !matchesAny(p, allowedNew) && (COPY_NAME.test(base(p)) || (existing.has(stem(p)) && existing.get(stem(p)) !== p)));
  const expected = expect.files || [];
  const inScope = expected.length ? code.filter((c) => matchesAny(c.path, expected) || matchesAny(c.path, allowedNew)).length : null;
  const touchedExpected = expected.length ? expected.filter((g) => code.some((c) => matchesAny(c.path, [g]))).length : null;
  return {
    changedFiles: code.length, created: created.length, edited: edited.length, sprawl: sprawl.length, sprawlFiles: sprawl,
    unexpectedNew: created.filter((p) => allowedNew.length && !matchesAny(p, allowedNew)).length,
    inScopeRate: ratio(inScope, code.length), expectedFileRecall: ratio(touchedExpected, expected.length),
    brainUpdated: changed.some((c) => /^brain\/(nodes|lanes|synapses)/.test(c.path)),
    createdFiles: created, editedFiles: edited,
  };
}

// --- ignition (engine tier) ------------------------------------------------------
// Neuron ids and code: entries from a [brain] context block.
export function parseFired(context) {
  const ids = [], code = [], at = [];
  for (const line of String(context).split('\n')) {
    // In full: "- id (kind) 0.90 why", its code on a later line. In one line: "- id (kind): summary [paths]".
    const m = line.match(/^- ([\w.-]+) \(([\w-]+)\)(?: [\d.]+|:)/);
    if (m) ids.push(m[1]);
    const short = m && line.match(/^- \S+ \([\w-]+\): .*\[([^\]]+)\]$/);
    if (short) code.push(...short[1].split(/,\s*/));
    const c = line.match(/^\s+code: (.+)$/);
    if (c) for (const p of c[1].split(/,\s*/)) if (!/^\+\d+ more$/.test(p.trim())) code.push(p.trim());
    // Exact lines (v0.7+): "    at: file:line name, file:line name".
    const a = line.match(/^\s+at: (.+)$/);
    if (a) for (const p of a[1].split(/,\s*/)) { const f = p.match(/^(\S+?):\d+/); if (f) at.push(f[1]); }
  }
  return { ids, code, at };
}

export function scoreIgnition(fired, expected = []) {
  if (!expected.length) return { precision: null, recall: null, f1: null };
  const hit = fired.filter((id) => expected.includes(id)).length;
  const precision = fired.length ? hit / fired.length : 0;
  const recall = expected.filter((id) => fired.includes(id)).length / expected.length;
  return { precision, recall, f1: f1(precision, recall) };
}

// Share of expected files named exactly (a file, not a folder glob) in a list of paths.
export function exactRecall(files, expectedFiles = []) {
  if (!expectedFiles.length) return null;
  return expectedFiles.filter((f) => files.includes(f)).length / expectedFiles.length;
}

// What one `ask` call answers (v0.7+): the top neuron and the files of its at/open lines.
export function parseAnswer(out) {
  const top = (String(out).match(/^1 ([\w.-]+) \(/m) || [])[1] || null;
  const files = [];
  for (const m of String(out).matchAll(/^\s*(?:at|open)\s+(\S+?):\d+/gm)) if (!files.includes(m[1])) files.push(m[1]);
  return { top, files, lowConfidence: /low confidence|No neuron or code matched/.test(out) };
}

// Share of expected files that the injected code: entries point at.
export function fileRecall(code, expectedFiles = []) {
  if (!expectedFiles.length) return null;
  const hit = expectedFiles.filter((f) => code.some((c) => globToRegex(c).test(f) || f.startsWith(c.replace(/\/?\*.*$/, '/')) || c === f || globToRegex(f).test(c)));
  return hit.length / expectedFiles.length;
}
