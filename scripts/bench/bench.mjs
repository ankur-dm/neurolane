#!/usr/bin/env node
// Compare neurolane versions on a real repo. See scripts/bench/README.md.
//
//   node scripts/bench/bench.mjs engine --target <repo> --scenarios <file.json> [--versions none,v0.1.0,v0.4.1]
//   node scripts/bench/bench.mjs agent  --target <repo> --scenarios <file.json> [--versions ...] [--reps 3]
//        [--only id,id] [--model M] [--max-turns 80] [--timeout-min 30] [--agent-cmd "..."] [--keep]
//        [--overlay <dir>]   (or "brain_overlay" in the scenarios file: files copied over the brain)
//   Versions: neurolane tags or refs, "none", "flat-docs" (the brain's facts in one CLAUDE.md, no
//   neurolane) and "<ref>+nohooks" (CLI and protocol, no Claude hooks).
//   node scripts/bench/bench.mjs rescore --target <repo> --scenarios <file.json> --out <dir>   (after a scoring fix)
//   node scripts/bench/bench.mjs report --out <dir>
//
// Results go to --out (default bench-results/<target name>): runs are resumable, a run whose
// score file exists is skipped. Zero dependencies.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepare, NONE, FLAT, isRef, refOf, git } from './workspace.mjs';
import { runEngine } from './engine.mjs';
import { runAgents, rescoreRuns } from './agent.mjs';
import { renderReport, toCsv, aggregate, ENGINE_METRICS, AGENT_METRICS } from './report.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DEFAULT_VERSIONS = [NONE, 'v0.1.0', 'v0.2.0', 'v0.3.0', 'v0.4.1'];

function parseArgs(argv) {
  const pos = [], flags = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) { const k = argv[i].slice(2); const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true; flags[k] = v; }
    else pos.push(argv[i]);
  }
  return { pos, flags };
}
const fail = (m) => { console.error(m); process.exit(1); };
const log = (m) => console.error(`[bench] ${m}`);

export function loadScenarios(file, only) {
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  const list = Array.isArray(doc) ? doc : doc.scenarios;
  if (!Array.isArray(list) || !list.length) throw new Error(`${file} has no scenarios`);
  const ids = new Set();
  for (const s of list) {
    if (!s.ask && Array.isArray(s.steps) && s.steps.length) s.ask = s.steps[0].ask; // a chain is probed by its first step
    if (!s.id || !s.ask) throw new Error(`Every scenario needs an id and an ask: ${JSON.stringify(s).slice(0, 120)}`);
    if (ids.has(s.id)) throw new Error(`Duplicate scenario id ${s.id}`);
    ids.add(s.id);
    s.kind ||= 'feature';
    s._base = path.dirname(path.resolve(file)); // hidden_tests sources are relative to the scenarios file
  }
  const keep = only ? new Set(String(only).split(',')) : null;
  return { doc: Array.isArray(doc) ? {} : doc, scenarios: keep ? list.filter((s) => keep.has(s.id) || keep.has(s.parallel_with)) : list };
}

function setup(flags) {
  const scenFile = flags.scenarios || fail('--scenarios <file.json> is required');
  const { doc, scenarios } = loadScenarios(scenFile, flags.only);
  const target = flags.target ? path.resolve(flags.target)
    : doc.target ? path.resolve(path.dirname(path.resolve(scenFile)), doc.target)
      : fail('--target <repo> is required (or "target" in the scenarios file, relative to it)');
  if (!fs.existsSync(path.join(target, '.git'))) fail(`${target} is not a git repo`);
  const versions = String(flags.versions || (doc.versions || DEFAULT_VERSIONS).join(',')).split(',').map((s) => s.trim()).filter(Boolean);
  for (const v of versions) if (isRef(v)) { try { git(ROOT, ['rev-parse', '--verify', '-q', `${refOf(v)}^{commit}`]); } catch { fail(`Unknown neurolane ref ${v}. Run git fetch --tags in ${ROOT}.`); } }
  const ov = flags.overlay || (doc.brain_overlay ? path.resolve(path.dirname(path.resolve(scenFile)), doc.brain_overlay) : null);
  const overlay = ov ? path.resolve(ov) : null;
  if (overlay && !fs.existsSync(overlay)) fail(`Brain overlay ${overlay} not found`);
  const out = path.resolve(flags.out || path.join('bench-results', path.basename(target)));
  const work = path.resolve(flags.work || path.join(os.tmpdir(), `neurolane-bench-${path.basename(target)}`));
  fs.mkdirSync(out, { recursive: true });
  fs.mkdirSync(work, { recursive: true });
  return { target, scenarios, versions, out, work, doc, overlay };
}

// Every scored agent run so far (runs/<version>/<scenario>/<rep>.json), so partial and
// resumed runs all land in one table.
function collectRuns(out) {
  const rows = [];
  const runs = path.join(out, 'runs');
  if (!fs.existsSync(runs)) return rows;
  for (const v of fs.readdirSync(runs)) for (const s of fs.readdirSync(path.join(runs, v))) {
    for (const f of fs.readdirSync(path.join(runs, v, s)).filter((x) => /^\d+\.json$/.test(x))) rows.push(JSON.parse(fs.readFileSync(path.join(runs, v, s, f), 'utf8')));
  }
  return rows;
}

function writeAll(out, kind, rows) {
  fs.writeFileSync(path.join(out, `${kind}.json`), `${JSON.stringify(rows, null, 2)}\n`);
  fs.writeFileSync(path.join(out, `${kind}.csv`), toCsv(rows));
}

function report(out, extra = {}) {
  const read = (f) => (fs.existsSync(path.join(out, f)) ? JSON.parse(fs.readFileSync(path.join(out, f), 'utf8')) : []);
  const engineRows = read('engine.json');
  const agentRows = read('agent.json');
  const meta = { ...read('meta.json'), ...extra };
  const versions = meta.versions || [...new Set([...engineRows, ...agentRows].map((r) => r.version))];
  const md = renderReport({ meta, engineRows, agentRows, versions, scenarios: meta.scenarios || [] });
  fs.writeFileSync(path.join(out, 'report.md'), md);
  const summary = { engine: aggregate(engineRows, ENGINE_METRICS), agent: aggregate(agentRows, AGENT_METRICS) };
  fs.writeFileSync(path.join(out, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  return path.join(out, 'report.md');
}

async function main() {
  const { pos, flags } = parseArgs(process.argv.slice(2));
  const cmd = pos[0];
  if (!cmd || cmd === 'help' || flags.help) { console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1).filter((l, i, a) => a.slice(0, i + 1).every((x) => x.startsWith('//'))).map((l) => l.replace(/^\/\/ ?/, '')).join('\n')); return; }
  if (cmd === 'report') { console.log(report(path.resolve(flags.out || fail('--out <dir> is required')))); return; }
  if (cmd !== 'engine' && cmd !== 'agent' && cmd !== 'rescore') fail(`Unknown command ${cmd}. Use engine, agent, rescore or report.`);

  const { target, scenarios, versions, out, work, doc, overlay } = setup(flags);
  if (cmd === 'rescore') {
    log(`rescored ${rescoreRuns({ out, scenarios, target })} runs`);
    writeAll(out, 'agent', collectRuns(out));
    console.log(report(out));
    return;
  }
  const metaFile = path.join(out, 'meta.json');
  const prev = fs.existsSync(metaFile) ? JSON.parse(fs.readFileSync(metaFile, 'utf8')) : {};
  const meta = { ...prev, target: path.basename(target), host: os.hostname(), started: new Date().toISOString(), versions: [...new Set([...(prev.versions || []), ...versions])],
    scenarios: [...(prev.scenarios || []).filter((p) => !scenarios.some((s) => s.id === p.id)), ...scenarios.map(({ id, kind, ask }) => ({ id, kind, ask }))], installed: prev.installed || {}, overlay: overlay ? path.basename(overlay) : null };

  if (cmd === 'engine') {
    const rows = [];
    for (const v of versions) {
      log(`engine ${v}`);
      const ws = prepare({ target, dir: path.join(work, `engine-${v}`), version: v, neurolaneRepo: ROOT, branch: 'bench/engine', overlay });
      meta.installed[v] = ws.installed;
      rows.push(...runEngine({ ws, scenarios, target, work }));
      if (!flags.keep) fs.rmSync(ws.dir, { recursive: true, force: true });
    }
    const keyOf = (r) => `${r.version} ${r.scenario}`;
    const fresh = new Set(rows.map(keyOf));
    const old = fs.existsSync(path.join(out, 'engine.json')) ? JSON.parse(fs.readFileSync(path.join(out, 'engine.json'), 'utf8')) : [];
    writeAll(out, 'engine', [...old.filter((r) => !fresh.has(keyOf(r))), ...rows]);
  } else {
    const opt = {
      model: flags.model || doc.agent?.model, maxTurns: Number(flags['max-turns'] || doc.agent?.max_turns || 80),
      timeoutMin: Number(flags['timeout-min'] || doc.agent?.timeout_min || 30), agentCmd: flags['agent-cmd'], keep: Boolean(flags.keep),
    };
    const reps = Number(flags.reps || doc.agent?.reps || 3);
    meta.reps = reps;
    meta.agent = opt.agentCmd ? opt.agentCmd.split(' ')[0] : `claude${opt.model ? ` (${opt.model})` : ''}`;
    await runAgents({ versions, scenarios, reps, target, neurolaneRepo: ROOT, out, work, opt, log, overlay });
    writeAll(out, 'agent', collectRuns(out));
  }
  fs.writeFileSync(metaFile, `${JSON.stringify(meta, null, 2)}\n`);
  console.log(report(out));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((e) => fail(e.stack || String(e)));
