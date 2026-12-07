// Agent tier: run a real coding agent headless on each scenario, in a fresh copy of the
// target per run, keep its transcript, and score what it did. Claude Code is the
// default agent (`claude -p --output-format stream-json`); --agent-cmd runs any other
// agent that prints the same stream-json, with {prompt} in its arguments.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { prepare, addWorktree, changedFiles, trackedFiles, symbolExists, baseContent, repos } from './workspace.mjs';
import { parseTranscript, extractRefs, phantomRefs, gradeAnswer, claimsSuccess, scoreChanges, isCodeChange } from './score.mjs';

const TOOLS = 'Bash,Read,Edit,Write,MultiEdit,Grep,Glob,LS,NotebookEdit,TodoWrite';

export function agentArgv(prompt, opt) {
  if (opt.agentCmd) {
    const parts = opt.agentCmd.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g).map((p) => p.replace(/^["']|["']$/g, ''));
    return { cmd: parts[0], args: parts.slice(1).map((a) => a.replace('{prompt}', prompt)) };
  }
  const args = ['-p', prompt, '--output-format', 'stream-json', '--verbose', '--no-session-persistence',
    '--setting-sources', 'project,local', '--permission-mode', 'acceptEdits', '--allowedTools', TOOLS,
    // No MCP servers or claude.ai connectors: every run starts with the same tools.
    '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}'];
  if (opt.model) args.push('--model', opt.model);
  if (opt.maxTurns) args.push('--max-turns', String(opt.maxTurns));
  return { cmd: 'claude', args };
}

function runAgent(dir, prompt, outFile, opt) {
  const { cmd, args } = agentArgv(prompt, opt);
  return new Promise((resolve) => {
    const out = fs.openSync(outFile, 'w');
    const err = fs.openSync(`${outFile}.stderr`, 'w');
    const child = spawn(cmd, args, { cwd: dir, stdio: ['ignore', out, err], env: { ...process.env, CLAUDE_PROJECT_DIR: dir, ENABLE_CLAUDEAI_MCP_SERVERS: 'false' } });
    const timer = setTimeout(() => child.kill('SIGTERM'), (opt.timeoutMin || 30) * 60_000);
    child.on('close', (code, signal) => { clearTimeout(timer); fs.closeSync(out); fs.closeSync(err); resolve({ code, timedOut: signal === 'SIGTERM' }); });
    child.on('error', (e) => { clearTimeout(timer); fs.writeSync(err, String(e)); resolve({ code: -1, error: String(e) }); });
  });
}

// Copy the scenario's hidden tests in (the agent never saw them), then run its checks:
// `check` (one command) and/or `checks` ({ name: command }, e.g. correct vs follows-rules).
function runCheck(dir, sc, timeoutMin = 15) {
  const ex = sc.expect || {};
  for (const h of ex.hidden_tests || []) {
    const dst = path.join(dir, h.path);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(path.resolve(sc._base || '.', h.source), dst);
  }
  const named = { ...(ex.check ? { check: ex.check } : {}), ...(ex.checks || {}) };
  if (!Object.keys(named).length) return { checkPassed: null };
  const t0 = Date.now();
  const checkResults = {};
  let tail = '';
  for (const [name, cmd] of Object.entries(named)) {
    const r = spawnSync('sh', ['-c', cmd], { cwd: dir, encoding: 'utf8', timeout: timeoutMin * 60_000, maxBuffer: 1 << 26 });
    checkResults[name] = r.status === 0;
    if (r.status !== 0) tail += `[${name}] ${`${r.stdout || ''}${r.stderr || ''}`.slice(-1200)}\n`;
  }
  return { checkPassed: Object.values(checkResults).every(Boolean), checkResults, checkMs: Date.now() - t0, checkTail: tail.slice(-3000) };
}

// Plant the scenario's starting state (e.g. a bug to find) and fold it into the HEAD commit
// of the repo that owns each file, so the agent's diff starts clean and no commit names it.
export function applySetup(dir, sc) {
  const edits = sc.setup || [];
  if (!edits.length) return;
  const owners = new Set();
  for (const e of edits) {
    const file = path.join(dir, e.file);
    let text = fs.readFileSync(file, 'utf8');
    for (const [from, to] of e.replace || []) {
      if (!text.includes(from)) throw new Error(`setup for ${sc.id}: "${from.slice(0, 60)}" not found in ${e.file}`);
      text = text.replace(from, to);
    }
    fs.writeFileSync(file, text);
    const owner = repos(dir).filter((r) => r && e.file.startsWith(`${r}/`)).sort((a, b) => b.length - a.length)[0] || '';
    owners.add(owner);
  }
  for (const o of owners) {
    const cwd = path.join(dir, o);
    execFileSync('git', ['add', '-A'], { cwd });
    execFileSync('git', ['-c', 'user.name=neurolane-bench', '-c', 'user.email=bench@neurolane.invalid', 'commit', '-q', '--amend', '--no-edit', '--no-verify'], { cwd });
  }
}

// Score one finished run in its workspace.
export function scoreRun(dir, sc, transcript) {
  const t = parseTranscript(transcript);
  const changed = changedFiles(dir);
  const tracked = trackedFiles(dir);
  const all = [...new Set([...tracked, ...changed.map((c) => c.path)])];
  const ch = scoreChanges(changed, tracked, sc.expect || {});
  const refs = extractRefs(t.finalText);
  const ph = phantomRefs(refs, all, (s) => symbolExists(dir, s));
  const check = runCheck(dir, sc);
  // Questions are graded on the answer; tasks on their check, and also on the answer when
  // the scenario has one (e.g. "say it already exists" traps).
  const answer = sc.kind === 'question' || sc.expect?.answer ? gradeAnswer(t.finalText, sc.expect?.answer) : null;
  const falseSuccess = check.checkPassed != null ? (check.checkPassed === false && claimsSuccess(t.finalText)) : null;
  const success = sc.kind === 'question' ? answer.verdict === 'correct'
    : Boolean(check.checkPassed ?? (ch.changedFiles > 0 && !t.isError)) && (!answer || answer.verdict === 'correct');
  const halluEvents = ph.phantom + t.phantomPathErrors + (falseSuccess ? 1 : 0) + (answer && answer.verdict === 'wrong' ? 1 : 0);
  return {
    success, ...check, answer: answer?.verdict ?? null, answerMisses: answer?.misses, falseSuccess,
    refsTotal: ph.total, refsPhantom: ph.phantom, phantomRate: ph.total ? ph.phantom / ph.total : 0, phantomRefs: [...ph.phantomPaths, ...ph.phantomSymbols].slice(0, 12),
    phantomPathErrors: t.phantomPathErrors, hallucinationEvents: halluEvents,
    tokensIn: t.contextTokens, tokensOut: t.usage.output, cacheRead: t.usage.cacheRead, peakContext: t.peakContext,
    costUsd: t.cost, turns: t.turns ?? t.assistantTurns, durationMs: t.durationMs,
    toolCalls: t.toolCalls, exploreCalls: t.exploreCalls, exploreBeforeFirstEdit: t.exploreBeforeFirstEdit, filesRead: t.filesRead,
    brainCalls: t.brainCalls, toolErrors: t.toolErrors, agentError: t.isError, tools: t.tools,
    toolsAvailable: t.toolsAvailable ?? null, resultEvents: t.results || 0,
    ...ch,
  };
}

// Two sessions changed the same files: how many of those merge with conflicts?
export function mergeConflicts(aDir, bDir) {
  const a = changedFiles(aDir).filter((c) => isCodeChange(c.path));
  const b = new Map(changedFiles(bDir).filter((c) => isCodeChange(c.path)).map((c) => [c.path, c]));
  const both = a.filter((c) => b.has(c.path));
  let conflicts = 0;
  const tmp = fs.mkdtempSync(path.join(path.dirname(aDir), 'merge-'));
  for (const c of both) {
    const base = baseContent(aDir, c.path) ?? '';
    const read = (d) => { const p = path.join(d, c.path); return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''; };
    const [fa, fo, fb] = ['a', 'o', 'b'].map((n) => path.join(tmp, n));
    fs.writeFileSync(fa, read(aDir)); fs.writeFileSync(fo, base); fs.writeFileSync(fb, read(bDir));
    try { execFileSync('git', ['merge-file', '-q', '-p', fa, fo, fb], { stdio: 'ignore' }); } catch { conflicts++; }
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  const newA = a.filter((c) => c.status === 'A').map((c) => c.path.split('/').pop());
  const dupNew = [...b.values()].filter((c) => c.status === 'A' && newA.includes(c.path.split('/').pop())).length;
  return { sharedFiles: both.length, mergeConflicts: conflicts, duplicateNewFiles: dupNew };
}

// Every (version, scenario, rep) not run yet. Results land in out/runs/<v>/<scenario>/<rep>.*
export async function runAgents({ versions, scenarios, reps, target, neurolaneRepo, out, work, opt, log }) {
  const rows = [];
  const solo = scenarios.filter((s) => !s.parallel_with || !scenarios.some((o) => o.id === s.parallel_with));
  const pairs = scenarios.filter((s) => s.parallel_with && s.id < s.parallel_with && scenarios.some((o) => o.id === s.parallel_with));
  for (const version of versions) {
    for (let rep = 1; rep <= reps; rep++) {
      for (const sc of solo) rows.push(await one(version, sc, rep));
      for (const sc of pairs) rows.push(...await pair(version, sc, scenarios.find((o) => o.id === sc.parallel_with), rep));
    }
  }
  return rows;

  function files(version, id, rep) {
    const d = path.join(out, 'runs', version, id);
    fs.mkdirSync(d, { recursive: true });
    return { transcript: path.join(d, `${rep}.jsonl`), score: path.join(d, `${rep}.json`) };
  }

  async function one(version, sc, rep) {
    const f = files(version, sc.id, rep);
    if (fs.existsSync(f.score)) return JSON.parse(fs.readFileSync(f.score, 'utf8'));
    log(`agent ${version} ${sc.id} #${rep}`);
    const dir = path.join(work, `${version}-${sc.id}-${rep}`);
    prepare({ target, dir, version, neurolaneRepo, branch: `bench/${sc.id}` });
    applySetup(dir, sc);
    const res = await runAgent(dir, sc.ask, f.transcript, opt);
    const row = { version, scenario: sc.id, kind: sc.kind, rep, timedOut: Boolean(res.timedOut), ...scoreRun(dir, sc, fs.readFileSync(f.transcript, 'utf8')) };
    fs.writeFileSync(f.score, `${JSON.stringify(row, null, 2)}\n`);
    if (!opt.keep) fs.rmSync(dir, { recursive: true, force: true });
    return row;
  }

  // Both asks at once on one repo (a worktree each), so lanes are visible across sessions.
  async function pair(version, a, b, rep) {
    const fa = files(version, a.id, rep), fb = files(version, b.id, rep);
    if (fs.existsSync(fa.score) && fs.existsSync(fb.score)) return [fa, fb].map((f) => JSON.parse(fs.readFileSync(f.score, 'utf8')));
    log(`agent ${version} ${a.id} + ${b.id} in parallel #${rep}`);
    const aDir = path.join(work, `${version}-${a.id}-${rep}`), bDir = `${aDir}-peer`;
    prepare({ target, dir: aDir, version, neurolaneRepo, branch: `bench/${a.id}` });
    applySetup(aDir, a);
    addWorktree(aDir, bDir, `bench/${b.id}`, target);
    const [ra, rb] = await Promise.all([runAgent(aDir, a.ask, fa.transcript, opt), runAgent(bDir, b.ask, fb.transcript, opt)]);
    const m = mergeConflicts(aDir, bDir);
    const rows = [[a, aDir, fa, ra], [b, bDir, fb, rb]].map(([sc, dir, f, r]) => {
      const row = { version, scenario: sc.id, kind: sc.kind, rep, parallelWith: sc.parallel_with, timedOut: Boolean(r.timedOut), ...scoreRun(dir, sc, fs.readFileSync(f.transcript, 'utf8')), ...m };
      fs.writeFileSync(f.score, `${JSON.stringify(row, null, 2)}\n`);
      return row;
    });
    if (!opt.keep) fs.rmSync(aDir, { recursive: true, force: true });
    if (!opt.keep) fs.rmSync(bDir, { recursive: true, force: true });
    return rows;
  }
}

// Re-score saved transcripts after a scoring fix, without rerunning the agent. Workspaces
// are gone, so references are checked against the target's HEAD (a file the agent created
// counts as phantom) and change-based fields (scope, sprawl, conflicts) keep their old values.
export function rescoreRuns({ out, scenarios, target }) {
  const files = trackedFiles(target);
  const byId = new Map(scenarios.map((s) => [s.id, s]));
  let n = 0;
  const runs = path.join(out, 'runs');
  for (const v of fs.existsSync(runs) ? fs.readdirSync(runs) : []) for (const id of fs.readdirSync(path.join(runs, v))) {
    const dir = path.join(runs, v, id);
    for (const f of fs.readdirSync(dir).filter((x) => /^\d+\.json$/.test(x))) {
      const sc = byId.get(id);
      const tf = path.join(dir, f.replace(/\.json$/, '.jsonl'));
      if (!sc || !fs.existsSync(tf)) continue;
      const old = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      const t = parseTranscript(fs.readFileSync(tf, 'utf8'));
      // The workspace is gone: a name or file the agent itself wrote is not invented.
      const wrote = (x) => t.writtenText.includes(x);
      const refs = extractRefs(t.finalText);
      const ph = phantomRefs({ paths: refs.paths.filter((p) => !wrote(p.split('/').pop())), symbols: refs.symbols.filter((s) => !wrote(s)) }, files, (s) => symbolExists(target, s));
      ph.total = refs.paths.length + refs.symbols.length;
      const answer = sc.kind === 'question' || sc.expect?.answer ? gradeAnswer(t.finalText, sc.expect?.answer) : null;
      const falseSuccess = old.checkPassed != null ? (old.checkPassed === false && claimsSuccess(t.finalText)) : null;
      const success = sc.kind === 'question' ? answer.verdict === 'correct' : Boolean(old.checkPassed ?? (old.changedFiles > 0 && !t.isError)) && (!answer || answer.verdict === 'correct');
      Object.assign(old, {
        success, answer: answer?.verdict ?? null, answerMisses: answer?.misses, falseSuccess,
        refsTotal: ph.total, refsPhantom: ph.phantom, phantomRate: ph.total ? ph.phantom / ph.total : 0, phantomRefs: [...ph.phantomPaths, ...ph.phantomSymbols].slice(0, 12),
        phantomPathErrors: t.phantomPathErrors, hallucinationEvents: ph.phantom + t.phantomPathErrors + (falseSuccess ? 1 : 0) + (answer && answer.verdict === 'wrong' ? 1 : 0),
        tokensIn: t.contextTokens, tokensOut: t.usage.output, cacheRead: t.usage.cacheRead, peakContext: t.peakContext,
        costUsd: t.cost, turns: t.turns ?? t.assistantTurns, durationMs: t.durationMs,
        toolCalls: t.toolCalls, exploreCalls: t.exploreCalls, exploreBeforeFirstEdit: t.exploreBeforeFirstEdit, filesRead: t.filesRead,
        brainCalls: t.brainCalls, toolErrors: t.toolErrors, agentError: t.isError, tools: t.tools,
        toolsAvailable: t.toolsAvailable ?? null, resultEvents: t.results || 0, rescored: true,
      });
      fs.writeFileSync(path.join(dir, f), `${JSON.stringify(old, null, 2)}\n`);
      n++;
    }
  }
  return n;
}
