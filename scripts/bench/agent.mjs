// Agent tier: run a real coding agent headless on each scenario, in a fresh copy of the
// target per run, keep its transcript, and score what it did. Claude Code is the
// default agent (`claude -p --output-format stream-json`); --agent-cmd runs any other
// agent that prints the same stream-json, with {prompt} in its arguments.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { prepare, addWorktree, changedFiles, trackedFiles, symbolExists, baseContent, repos, diffPatches, applyPatches, commitAll, heads, softReset } from './workspace.mjs';
import { parseTranscript, extractRefs, phantomRefs, gradeAnswer, claimsSuccess, scoreChanges, isCodeChange, firstReadsRecall } from './score.mjs';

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
// Checks see BENCH_TARGET (the target repo, e.g. to borrow node_modules) and BENCH_DIR (the
// scenarios file's folder). keepHidden false removes the hidden tests again (chain steps).
function runCheck(dir, sc, { timeoutMin = 15, target, prefix = '', keepHidden = true } = {}) {
  const ex = sc.expect || {};
  const placed = [];
  for (const h of ex.hidden_tests || []) {
    const dst = path.join(dir, h.path);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    // from_target: put back a file the scenario's setup deleted (e.g. a guard test kept from the
    // agent), copied from the target repo's own checkout.
    const src = h.from_target ? path.join(path.resolve(target || '.'), h.source || h.path) : path.resolve(sc._base || '.', h.source);
    fs.copyFileSync(src, dst);
    placed.push(dst);
  }
  const named = { ...(ex.check ? { check: ex.check } : {}), ...(ex.checks || {}) };
  const env = { ...process.env, BENCH_TARGET: target ? path.resolve(target) : '', BENCH_DIR: sc._base || '' };
  const t0 = Date.now();
  const checkResults = {};
  let tail = '';
  for (const [name, cmd] of Object.entries(named)) {
    const r = spawnSync('sh', ['-c', cmd], { cwd: dir, encoding: 'utf8', timeout: timeoutMin * 60_000, maxBuffer: 1 << 26, env });
    checkResults[`${prefix}${name}`] = r.status === 0;
    if (r.status !== 0) tail += `[${prefix}${name}] ${`${r.stdout || ''}${r.stderr || ''}`.slice(-1200)}\n`;
  }
  if (!keepHidden) for (const f of placed) fs.rmSync(f, { force: true });
  if (!Object.keys(named).length) return { checkPassed: null };
  return { checkPassed: Object.values(checkResults).every(Boolean), checkResults, checkMs: Date.now() - t0, checkTail: tail.slice(-3000) };
}

// Plant the scenario's starting state (e.g. a bug to find) and fold it into the HEAD commit
// of the repo that owns each file, so the agent's diff starts clean and no commit names it.
export function applySetup(dir, sc) {
  const edits = sc.setup || [];
  if (!edits.length) return;
  const owners = new Set();
  for (const e of edits) {
    let file = path.join(dir, e.file);
    // Brain-only edits (e.g. a stale neuron) are skipped in arms without a brain, except that
    // flat-docs gets the same text replacements in its CLAUDE.md, which carries every on_fire.
    if (e.brain_only && !fs.existsSync(path.join(dir, 'brain', 'nodes'))) {
      const flat = path.join(dir, 'CLAUDE.md');
      const md = fs.existsSync(flat) ? fs.readFileSync(flat, 'utf8') : '';
      if (!e.replace || !md.includes('# Project knowledge') || !e.replace.every(([from]) => md.includes(from))) continue;
      file = flat;
    }
    if (e.delete) fs.rmSync(file, { force: true });
    else if (e.content != null || e.from) {
      // A new file: inline content, or a file next to the scenarios file.
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, e.from ? fs.readFileSync(path.resolve(sc._base || '.', e.from)) : e.content);
    } else {
      let text = fs.readFileSync(file, 'utf8');
      for (const [from, to] of e.replace || []) {
        if (!text.includes(from)) throw new Error(`setup for ${sc.id}: "${from.slice(0, 60)}" not found in ${e.file}`);
        text = text.replace(from, to);
      }
      // A pattern, for code an earlier chain step wrote in its own words ($1, $& work).
      for (const [pattern, to] of e.regex || []) {
        const re = new RegExp(pattern, 'm');
        if (!re.test(text)) throw new Error(`setup for ${sc.id}: /${pattern.slice(0, 60)}/ not found in ${e.file}`);
        text = text.replace(re, to);
      }
      fs.writeFileSync(file, text);
    }
    const rel = path.relative(dir, file);
    const owner = repos(dir).filter((r) => r && rel.startsWith(`${r}/`)).sort((a, b) => b.length - a.length)[0] || '';
    owners.add(owner);
  }
  for (const o of owners) {
    const cwd = path.join(dir, o);
    execFileSync('git', ['add', '-A'], { cwd });
    execFileSync('git', ['-c', 'user.name=neurolane-bench', '-c', 'user.email=bench@neurolane.invalid', 'commit', '-q', '--amend', '--no-edit', '--no-verify'], { cwd });
  }
}

// Score one finished run in its workspace.
export function scoreRun(dir, sc, transcript, { target } = {}) {
  const t = parseTranscript(transcript);
  const changed = changedFiles(dir);
  const tracked = trackedFiles(dir);
  const all = [...new Set([...tracked, ...changed.map((c) => c.path)])];
  const ch = scoreChanges(changed, tracked, sc.expect || {});
  const refs = extractRefs(t.finalText);
  const ph = phantomRefs(refs, all, (s) => symbolExists(dir, s));
  const check = runCheck(dir, sc, { target });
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
    firstReadsRecall: firstReadsRecall(t.readOrder, dir, sc.expect?.files),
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
// overlay: a folder copied over each workspace that gets the brain's knowledge.
export async function runAgents({ versions, scenarios, reps, target, neurolaneRepo, out, work, opt, log, overlay }) {
  const rows = [];
  const solo = scenarios.filter((s) => !s.parallel_with || !scenarios.some((o) => o.id === s.parallel_with));
  const pairs = scenarios.filter((s) => s.parallel_with && s.id < s.parallel_with && scenarios.some((o) => o.id === s.parallel_with));
  for (const version of versions) {
    for (let rep = 1; rep <= reps; rep++) {
      for (const sc of solo) rows.push(await (sc.steps ? chain(version, sc, rep) : one(version, sc, rep)));
      for (const sc of pairs) rows.push(...await pair(version, sc, scenarios.find((o) => o.id === sc.parallel_with), rep));
    }
  }
  return rows;

  function files(version, id, rep) {
    const d = path.join(out, 'runs', version, id);
    fs.mkdirSync(d, { recursive: true });
    return { transcript: path.join(d, `${rep}.jsonl`), score: path.join(d, `${rep}.json`) };
  }
  function ws(version, sc, dir) {
    prepare({ target, dir, version, neurolaneRepo, branch: `bench/${sc.id}`, overlay });
    applySetup(dir, sc);
  }

  async function one(version, sc, rep) {
    const f = files(version, sc.id, rep);
    if (fs.existsSync(f.score)) return JSON.parse(fs.readFileSync(f.score, 'utf8'));
    log(`agent ${version} ${sc.id} #${rep}`);
    const dir = path.join(work, `${version}-${sc.id}-${rep}`);
    ws(version, sc, dir);
    const res = await runAgent(dir, sc.ask, f.transcript, opt);
    const row = { version, scenario: sc.id, kind: sc.kind, rep, timedOut: Boolean(res.timedOut), ...scoreRun(dir, sc, fs.readFileSync(f.transcript, 'utf8'), { target }) };
    fs.writeFileSync(f.score, `${JSON.stringify(row, null, 2)}\n`);
    if (!opt.keep) fs.rmSync(dir, { recursive: true, force: true });
    return row;
  }

  // A chain: steps run one after another in the same workspace, each a fresh agent session
  // whose work is committed before the next (like merged PRs), so only the repo and the
  // brain carry knowledge forward. Each step's checks run right after it (hidden tests are
  // removed again); the scenario's own expect is scored on the final state.
  async function chain(version, sc, rep) {
    const f = files(version, sc.id, rep);
    if (fs.existsSync(f.score)) return JSON.parse(fs.readFileSync(f.score, 'utf8'));
    const dir = path.join(work, `${version}-${sc.id}-${rep}`);
    ws(version, sc, dir);
    const base = heads(dir);
    const stepChecks = {};
    const parts = [];
    let cost = 0, ms = 0, timedOut = false;
    for (const [i, step] of sc.steps.entries()) {
      log(`agent ${version} ${sc.id} #${rep} step ${i + 1}/${sc.steps.length}`);
      const tf = f.transcript.replace(/\.jsonl$/, `.step${i + 1}.jsonl`);
      // A later step's setup plants its bug in the code the earlier steps wrote.
      // If the earlier steps left no code to plant in, the chain fails that step's setup check.
      if (i > 0 && step.setup) {
        try { applySetup(dir, { id: sc.id, setup: step.setup, _base: sc._base }); stepChecks[`s${i + 1}:setup`] = true; }
        catch (e) { log(`  ${e.message}`); stepChecks[`s${i + 1}:setup`] = false; }
      }
      const res = await runAgent(dir, step.ask, tf, opt);
      timedOut ||= Boolean(res.timedOut);
      const text = fs.readFileSync(tf, 'utf8');
      parts.push(text);
      const t = parseTranscript(text);
      cost += t.cost || 0; ms += t.durationMs || 0;
      if (step.expect) Object.assign(stepChecks, runCheck(dir, { ...step, _base: sc._base }, { target, prefix: `s${i + 1}:`, keepHidden: false }).checkResults || {});
      commitAll(dir, `bench: ${sc.id} step ${i + 1}`);
    }
    fs.writeFileSync(f.transcript, parts.join('\n'));
    softReset(dir, base);
    const scored = scoreRun(dir, sc, parts.join('\n'), { target });
    const checkResults = { ...stepChecks, ...(scored.checkResults || {}) };
    const all = Object.values(checkResults);
    const row = { version, scenario: sc.id, kind: sc.kind, rep, timedOut, steps: sc.steps.length, ...scored,
      costUsd: cost, durationMs: ms, checkResults, checkPassed: all.length ? all.every(Boolean) : scored.checkPassed,
      success: all.length ? all.every(Boolean) : scored.success };
    fs.writeFileSync(f.score, `${JSON.stringify(row, null, 2)}\n`);
    if (!opt.keep) fs.rmSync(dir, { recursive: true, force: true });
    return row;
  }

  // Both asks on one repo (a worktree each), so lanes are visible across sessions. With
  // stagger_sec on either scenario, the second session starts that much later (time for
  // the first to open its lane). merged_checks run after replaying B's changes on top of
  // A's: a test that passes on each branch but fails merged is a semantic conflict.
  async function pair(version, a, b, rep) {
    const fa = files(version, a.id, rep), fb = files(version, b.id, rep);
    if (fs.existsSync(fa.score) && fs.existsSync(fb.score)) return [fa, fb].map((f) => JSON.parse(fs.readFileSync(f.score, 'utf8')));
    log(`agent ${version} ${a.id} + ${b.id} in parallel #${rep}`);
    const aDir = path.join(work, `${version}-${a.id}-${rep}`), bDir = `${aDir}-peer`;
    ws(version, a, aDir);
    addWorktree(aDir, bDir, `bench/${b.id}`, target);
    const stagger = Number(a.stagger_sec || b.stagger_sec || 0) * 1000;
    const [ra, rb] = await Promise.all([
      runAgent(aDir, a.ask, fa.transcript, opt),
      new Promise((r) => setTimeout(r, stagger)).then(() => runAgent(bDir, b.ask, fb.transcript, opt)),
    ]);
    const m = mergeConflicts(aDir, bDir);
    const bPatch = diffPatches(bDir);
    const rows = [[a, aDir, fa, ra], [b, bDir, fb, rb]].map(([sc, dir, f, r]) => ({ sc, f, row: { version, scenario: sc.id, kind: sc.kind, rep, parallelWith: sc.parallel_with, staggerSec: stagger / 1000, timedOut: Boolean(r.timedOut), ...scoreRun(dir, sc, fs.readFileSync(f.transcript, 'utf8'), { target }), ...m } }));
    const merged = [a, b].flatMap((sc) => Object.entries(sc.expect?.merged_checks || {}));
    if (merged.length) {
      // A's workspace now holds A's work and both scenarios' hidden tests; add B's work.
      const applied = applyPatches(aDir, bPatch);
      for (const sc of [a, b]) runCheck(aDir, { _base: sc._base, expect: { hidden_tests: sc.expect?.hidden_tests } }, { target });
      const res = applied ? runCheck(aDir, { _base: a._base, expect: { checks: Object.fromEntries(merged) } }, { target, prefix: 'merged:' }) : { checkPassed: false, checkResults: Object.fromEntries(merged.map(([n]) => [`merged:${n}`, false])) };
      const bothAlone = rows.every((x) => x.row.success);
      for (const x of rows) Object.assign(x.row, { mergeApplied: applied, mergedPassed: res.checkPassed, semanticConflict: bothAlone && applied && !res.checkPassed, mergedResults: res.checkResults, mergedTail: res.checkTail });
    }
    for (const x of rows) fs.writeFileSync(x.f.score, `${JSON.stringify(x.row, null, 2)}\n`);
    if (!opt.keep) fs.rmSync(aDir, { recursive: true, force: true });
    if (!opt.keep) fs.rmSync(bDir, { recursive: true, force: true });
    return rows.map((x) => x.row);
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
        // A chain's transcript holds one session per step: keep the cost and time it summed.
        costUsd: old.steps ? old.costUsd : t.cost, turns: t.turns ?? t.assistantTurns, durationMs: old.steps ? old.durationMs : t.durationMs,
        toolCalls: t.toolCalls, exploreCalls: t.exploreCalls, exploreBeforeFirstEdit: t.exploreBeforeFirstEdit, filesRead: t.filesRead,
        brainCalls: t.brainCalls, toolErrors: t.toolErrors, agentError: t.isError, tools: t.tools,
        toolsAvailable: t.toolsAvailable ?? null, resultEvents: t.results || 0, rescored: true,
        // The workspace was named <version>-<scenario>-<rep>; only its basename is needed.
        firstReadsRecall: firstReadsRecall(t.readOrder, `${v}-${id}-${f.replace(/\.json$/, '')}`, sc.expect?.files),
      });
      fs.writeFileSync(path.join(dir, f), `${JSON.stringify(old, null, 2)}\n`);
      n++;
    }
  }
  return n;
}
