// Engine tier: what each neurolane version hands an agent for a scenario, measured
// without running an agent (free and deterministic). Per scenario it records the context
// the prompt hook injects (tokens, neurons, code: files, latency), its accuracy against
// the scenario's ground truth, and whether the version's guard rails catch what they
// should: new-file advice (gate), a parallel session's lane (lane peers), contract
// drift across services (eco join). Features a version lacks are reported as null.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { NONE, FLAT, addWorktree, git } from './workspace.mjs';
import { approxTokens, parseFired, scoreIgnition, fileRecall, exactRecall, parseAnswer } from './score.mjs';

const unsupported = (r) => r.status !== 0 && /unknown (command|subcommand)|usage:|Unknown/i.test(`${r.stderr}${r.stdout}`);

function cli(dir, args, input) {
  const t0 = process.hrtime.bigint();
  const r = spawnSync('node', ['brain/neurolane.mjs', ...args], { cwd: dir, encoding: 'utf8', input, maxBuffer: 1 << 26, env: { ...process.env, CLAUDE_PROJECT_DIR: dir } });
  return { ...r, ms: Number(process.hrtime.bigint() - t0) / 1e6 };
}

// Back to the committed brain: no open lanes, no activation memory from the last probe.
function reset(dir) {
  git(dir, ['checkout', '-q', '--', 'brain']);
  git(dir, ['clean', '-fdq', '--', 'brain']); // keeps ignored generated indexes, so latency excludes a rebuild
  fs.rmSync(path.join(dir, 'brain', '.state'), { recursive: true, force: true });
}

// What the UserPromptSubmit hook injects for this ask, and how good it is.
function promptHook(dir, sc) {
  const r = cli(dir, ['hook', 'prompt', '--brain', path.join(dir, 'brain')], JSON.stringify({ prompt: sc.ask, cwd: dir, hook_event_name: 'UserPromptSubmit' }));
  let context = '';
  try { context = JSON.parse(r.stdout || '{}').hookSpecificOutput?.additionalContext || ''; } catch { context = r.stdout || ''; }
  const { ids, code, at } = parseFired(context);
  const ign = scoreIgnition(ids, sc.expect?.neurons || []);
  return {
    hookMs: Math.round(r.ms), contextTokens: approxTokens(context), neuronsFired: ids.length, fired: ids,
    precision: ign.precision, recall: ign.recall, f1: ign.f1,
    codeFiles: code.length, fileRecall: fileRecall(code, sc.expect?.files || []),
    exactFileRecall: sc.expect?.files?.length ? exactRecall(at, sc.expect.files) : null,
    lanePrompt: /No change lane is open/.test(context),
  };
}

// One `ask` call for the scenario's ask (v0.7+): is the top neuron right, and does the answer
// name the right files with exact lines? Null for versions without the command.
function askProbe(dir, sc) {
  const r = cli(dir, ['ask', sc.ask]);
  if (r.status !== 0) return { askNeuronRight: null };
  const a = parseAnswer(r.stdout);
  const want = sc.expect?.neurons || [];
  return {
    askMs: Math.round(r.ms), askTokens: approxTokens(r.stdout),
    askNeuronRight: want.length ? want.includes(a.top) : null,
    askFileRecall: exactRecall(a.files, sc.expect?.files || []),
    askFirstFileRight: sc.expect?.files?.length ? sc.expect.files.includes(a.files[0]) : null,
    askLowConfidence: a.lowConfidence,
  };
}

// Does the version advise against a new file that duplicates an existing one?
function gateAdvice(dir, sc) {
  const nf = sc.expect?.probe_new_file;
  if (!nf) return {};
  const open = cli(dir, ['lane', 'open', '--ask', sc.ask]);
  if (open.status !== 0) return { gateAdvice: null };
  const r = cli(dir, ['gate', nf]);
  const out = `${r.stdout}${r.stderr}`;
  const owners = sc.expect?.files || [];
  const advised = /extend|instead|sibling|owner|already|lookalike/i.test(out);
  return {
    gateAdvice: advised,
    gatePointsToOwner: advised && owners.length ? owners.some((f) => out.includes(f)) : null,
  };
}

// Two sessions on one repo: does session B see session A's related lane?
function peerDetection(dir, sc, scenarios, target, work) {
  const other = scenarios.find((s) => s.id === sc.parallel_with);
  if (!other) return {};
  const probe = cli(dir, ['lane', 'peers']);
  if (probe.status !== 0) return { peerDetected: null, peerRelationRight: null }; // no `lane peers` before v0.3
  const bDir = path.join(work, `${path.basename(dir)}-peer`);
  addWorktree(dir, bDir, `bench/peer-${sc.id}-${Date.now()}`, target);
  try {
    cli(dir, ['lane', 'open', '--ask', other.ask]);
    const opened = cli(bDir, ['lane', 'open', '--ask', sc.ask]);
    const peers = cli(bDir, ['lane', 'peers', '--text', sc.ask]);
    const out = `${opened.stdout}\n${peers.stdout}`;
    const label = (out.match(/\b(CONFLICTS|OVERLAPS|BUILDS ON|BUILT ON)\b/) || [])[1] || null;
    const want = sc.expect?.peer_relation;
    return { peerDetected: Boolean(label), peerRelation: label, peerRelationRight: want ? label === want : null };
  } finally {
    try { git(dir, ['worktree', 'remove', '--force', bDir]); } catch { fs.rmSync(bDir, { recursive: true, force: true }); }
  }
}

// Cross-service: does `eco join` flag the drift the scenario plants or knows about?
function ecoDrift(dir, sc) {
  const want = sc.expect?.eco_finds;
  if (!want || !want.length) return {};
  const r = cli(dir, ['eco', 'join', ...(sc.eco_args || [])]);
  // No eco verb before v0.4, or a target with no brain/ecosystem: nothing to judge.
  if (r.status !== 0 && (unsupported(r) || /Unknown command|No ecosystem/i.test(`${r.stderr}${r.stdout}`))) return { ecoFound: null };
  const out = `${r.stdout}${r.stderr}`;
  const found = want.filter((w) => out.toLowerCase().includes(String(w).toLowerCase()));
  return { ecoFound: found.length / want.length, ecoTokens: approxTokens(r.stdout) };
}

export function runEngine({ ws, scenarios, target, work }) {
  const rows = [];
  for (const sc of scenarios) {
    if (ws.version === NONE) { rows.push({ version: NONE, scenario: sc.id, kind: sc.kind, contextTokens: 0, neuronsFired: 0 }); continue; }
    // flat-docs loads the same document every prompt: its context is the whole CLAUDE.md.
    if (ws.version === FLAT) { rows.push({ version: FLAT, scenario: sc.id, kind: sc.kind, contextTokens: approxTokens(fs.readFileSync(path.join(ws.dir, 'CLAUDE.md'), 'utf8')), neuronsFired: 0 }); continue; }
    reset(ws.dir);
    const row = { version: ws.version, scenario: sc.id, kind: sc.kind, ...promptHook(ws.dir, sc) };
    reset(ws.dir);
    Object.assign(row, askProbe(ws.dir, sc));
    reset(ws.dir);
    Object.assign(row, gateAdvice(ws.dir, sc));
    reset(ws.dir);
    if (sc.parallel_with) Object.assign(row, peerDetection(ws.dir, sc, scenarios, target, work));
    reset(ws.dir);
    Object.assign(row, ecoDrift(ws.dir, sc));
    reset(ws.dir);
    rows.push(row);
  }
  return rows;
}

