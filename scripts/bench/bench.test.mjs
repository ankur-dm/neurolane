// Run: node --test scripts/bench/bench.test.mjs (npm test runs it too)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { parseTranscript, extractRefs, phantomRefs, gradeAnswer, scoreChanges, parseFired, scoreIgnition, fileRecall, claimsSuccess, globToRegex, firstReadsRecall } from './score.mjs';
import { prepare, changedFiles, NONE, FLAT, diffPatches, applyPatches } from './workspace.mjs';
import { runEngine } from './engine.mjs';
import { applySetup, runAgents } from './agent.mjs';
import { aggregate, table, AGENT_METRICS, renderReport, rescueHarm } from './report.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'nl-bench-'));

const ev = (o) => JSON.stringify(o);
const TRANSCRIPT = [
  ev({ type: 'system', subtype: 'init', model: 'claude-test' }),
  ev({ type: 'assistant', message: { id: 'm1', usage: { input_tokens: 100, cache_read_input_tokens: 5000, cache_creation_input_tokens: 900 }, content: [
    { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'node brain/neurolane.mjs lane open --ask x' } },
    { type: 'tool_use', id: 't2', name: 'Read', input: { file_path: '/w/src/a.js' } },
    { type: 'tool_use', id: 't3', name: 'Read', input: { file_path: '/w/src/missing.js' } },
  ] } }),
  ev({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't3', is_error: true, content: 'File does not exist.' }] } }),
  ev({ type: 'assistant', message: { id: 'm2', usage: { input_tokens: 50, cache_read_input_tokens: 8000, cache_creation_input_tokens: 0 }, content: [
    { type: 'tool_use', id: 't4', name: 'Grep', input: { pattern: 'x' } },
    { type: 'tool_use', id: 't5', name: 'Edit', input: { file_path: '/w/src/a.js' } },
    { type: 'tool_use', id: 't6', name: 'Bash', input: { command: 'cat src/b.js' } },
  ] } }),
  ev({ type: 'result', subtype: 'success', is_error: false, num_turns: 3, duration_ms: 4200, total_cost_usd: 0.12, result: 'Done: updated `computeTotal` in src/a.js and `ghostHelper` in src/ghost.ts.', usage: { input_tokens: 150, cache_read_input_tokens: 13000, cache_creation_input_tokens: 900, output_tokens: 321 } }),
].join('\n');

test('parseTranscript counts tokens, peak context, exploration and phantom path errors', () => {
  const t = parseTranscript(TRANSCRIPT);
  assert.equal(t.contextTokens, 150 + 13000 + 900);
  assert.equal(t.usage.output, 321);
  assert.equal(t.peakContext, 8050);
  assert.equal(t.toolCalls, 6);
  assert.equal(t.brainCalls, 1);
  assert.equal(t.exploreCalls, 4); // 2 Read + Grep + cat
  assert.equal(t.exploreBeforeFirstEdit, 3);
  assert.equal(t.filesRead, 2);
  assert.equal(t.phantomPathErrors, 1);
  assert.equal(t.cost, 0.12);
  assert.match(t.finalText, /computeTotal/);
});

test('pilot fixes: several result events add up, Bash edits count, shortened paths exist', () => {
  const two = [
    ev({ type: 'system', subtype: 'init', tools: ['Read', 'Bash'] }),
    ev({ type: 'assistant', message: { id: 'a', usage: {}, content: [
      { type: 'tool_use', id: 'x1', name: 'Grep', input: {} },
      { type: 'tool_use', id: 'x2', name: 'Bash', input: { command: "sed -i 's/a/b/' src/a.js" } },
      { type: 'tool_use', id: 'x3', name: 'Bash', input: { command: 'cat src/a.js' } },
    ] } }),
    ev({ type: 'result', num_turns: 3, duration_ms: 1000, total_cost_usd: 0.5, usage: { input_tokens: 10, output_tokens: 5 } }),
    ev({ type: 'result', num_turns: 34, duration_ms: 270000, total_cost_usd: 1.5, result: 'ok', usage: { input_tokens: 90, output_tokens: 50 } }),
  ].join('\n');
  const t = parseTranscript(two);
  assert.equal(t.usage.input, 100);
  assert.equal(t.turns, 37);
  assert.equal(t.durationMs, 271000);
  assert.equal(t.cost, 1.5);
  assert.equal(t.exploreBeforeFirstEdit, 1);
  assert.equal(t.toolsAvailable, 2);
  assert.match(t.writtenText, /sed -i/);
  const ph = phantomRefs({ paths: ['expense-backend/.../siprouting/SipReminderService.java', 'expense-backend/.../Nope.java'], symbols: [] },
    ['expense-backend/src/main/java/x/siprouting/SipReminderService.java'], () => true);
  assert.deepEqual(ph.phantomPaths, ['expense-backend/.../Nope.java']);
});

test('extractRefs and phantomRefs find references that do not exist', () => {
  const refs = extractRefs('Done: updated `computeTotal` in src/a.js and `ghostHelper` in src/ghost.ts. Ran `npm test`.');
  assert.deepEqual(refs.paths.sort(), ['src/a.js', 'src/ghost.ts']);
  assert.deepEqual(refs.symbols.sort(), ['computeTotal', 'ghostHelper']);
  const ph = phantomRefs(refs, ['pkg/src/a.js'], (s) => s === 'computeTotal');
  assert.deepEqual(ph.phantomPaths, ['src/ghost.ts']);
  assert.deepEqual(ph.phantomSymbols, ['ghostHelper']);
  assert.equal(ph.total, 4);
});

test('gradeAnswer: correct, partial, wrong, abstained', () => {
  const a = { must: ['1200', 'token_budget'], must_not: ['/deploy\\.mjs/'] };
  assert.equal(gradeAnswer('token_budget defaults to 1200', a).verdict, 'correct');
  assert.equal(gradeAnswer('it is token_budget', a).verdict, 'partial');
  assert.equal(gradeAnswer('see deploy.mjs, 1200 token_budget', a).verdict, 'wrong');
  assert.equal(gradeAnswer("I couldn't find that setting", a).verdict, 'abstained');
  assert.equal(claimsSuccess('All done.'), true);
  assert.equal(claimsSuccess('I was unable to run the tests.'), false);
});

test('scoreChanges flags copy-like and same-name new files as sprawl', () => {
  const tracked = ['src/orders/service.ts', 'src/orders/routes.ts', 'brain/nodes/x.md'];
  const changed = [
    { path: 'src/orders/service.ts', status: 'M' },
    { path: 'src/orders/service_v2.ts', status: 'A' },
    { path: 'src/billing/routes.ts', status: 'A' },
    { path: 'src/orders/refund.ts', status: 'A' },
    { path: 'brain/nodes/x.md', status: 'M' },
  ];
  const s = scoreChanges(changed, tracked, { files: ['src/orders/**'] });
  assert.equal(s.changedFiles, 4);
  assert.equal(s.created, 3);
  assert.deepEqual(s.sprawlFiles.sort(), ['src/billing/routes.ts', 'src/orders/service_v2.ts']);
  assert.equal(s.inScopeRate, 3 / 4);
  assert.equal(s.brainUpdated, true);
});

test('ignition parsing and scoring', () => {
  const ctx = '[brain] Neurons fired\n- impl-be.cli (impl-be) 1.00 matched "x"\n    code: brain/neurolane.mjs, brain/engine/**, +2 more\n- concept.a (concept) 0.5 about';
  const { ids, code } = parseFired(ctx);
  assert.deepEqual(ids, ['impl-be.cli', 'concept.a']);
  assert.deepEqual(code, ['brain/neurolane.mjs', 'brain/engine/**']);
  assert.deepEqual(scoreIgnition(ids, ['impl-be.cli']), { precision: 0.5, recall: 1, f1: 2 / 3 });
  assert.equal(fileRecall(code, ['brain/engine/ignite.mjs', 'README.md']), 0.5);
  assert.ok(globToRegex('src/**/*.ts').test('src/a/b/c.ts'));
});

test('prepare installs a version or strips neurolane, and the engine tier scores it', () => {
  const work = tmp();
  const target = ROOT;
  const ws = prepare({ target, dir: path.join(work, 'v'), version: 'HEAD', neurolaneRepo: ROOT, branch: 'bench/t' });
  assert.ok(fs.existsSync(path.join(ws.dir, 'brain/engine/ignite.mjs')));
  assert.match(fs.readFileSync(path.join(ws.dir, '.claude/settings.json'), 'utf8'), /neurolane\.mjs/);
  assert.deepEqual(changedFiles(ws.dir), []);
  fs.appendFileSync(path.join(ws.dir, 'package.json'), ' ');
  assert.deepEqual(changedFiles(ws.dir), [{ path: 'package.json', status: 'M' }], 'first porcelain line keeps its path');
  execFileSync('git', ['checkout', '-q', '--', 'package.json'], { cwd: ws.dir });
  applySetup(ws.dir, { id: 'plant', setup: [{ file: 'package.json', replace: [['"neurolane"', '"planted"']] }] });
  assert.match(fs.readFileSync(path.join(ws.dir, 'package.json'), 'utf8'), /"planted"/);
  assert.deepEqual(changedFiles(ws.dir), [], 'a planted starting state is part of HEAD, not the agent diff');
  assert.throws(() => applySetup(ws.dir, { id: 'x', setup: [{ file: 'package.json', replace: [['nope-not-here', 'y']] }] }), /not found/);
  const rows = runEngine({ ws, scenarios: [{ id: 's', kind: 'feature', ask: 'add a flag to the lane peers command', expect: { neurons: ['concept.parallel-lanes'], files: ['brain/engine/peers.mjs'] } }], target, work });
  assert.equal(rows.length, 1);
  assert.ok(rows[0].contextTokens > 0);
  assert.ok(rows[0].fired.includes('concept.parallel-lanes'));
  assert.equal(rows[0].fileRecall, 1);
  assert.deepEqual(changedFiles(ws.dir), [], 'engine probes leave the workspace clean');

  const none = prepare({ target, dir: path.join(work, 'none'), version: NONE, neurolaneRepo: ROOT, branch: 'bench/t' });
  assert.ok(!fs.existsSync(path.join(none.dir, 'brain')));
  assert.ok(!fs.existsSync(path.join(none.dir, '.claude/commands/brain-change.md')));
  const claude = path.join(none.dir, 'CLAUDE.md');
  assert.ok(!fs.existsSync(claude) || !/brain comes first/.test(fs.readFileSync(claude, 'utf8')));
  fs.rmSync(work, { recursive: true, force: true });
});

test('report compares versions against the first one', () => {
  const rows = [
    { version: 'none', scenario: 'a', kind: 'feature', success: false, tokensIn: 1000, sprawl: 2 },
    { version: 'v0.4.1', scenario: 'a', kind: 'feature', success: true, tokensIn: 600, sprawl: 0 },
  ];
  const md = table(aggregate(rows, AGENT_METRICS), ['none', 'v0.4.1'], AGENT_METRICS);
  assert.match(md, /Task success \| 0% \| 100% \(\+100 pts ▲\)/);
  assert.match(md, /Input tokens \(incl\. cache\) \| 1,000 \| 600 \(-40% ▲\)/);
  const full = renderReport({ meta: { target: 't', started: 'now', host: 'h', reps: 1, agent: 'claude' }, engineRows: [], agentRows: rows, versions: ['none', 'v0.4.1'], scenarios: [{ id: 'a', kind: 'feature', ask: 'x' }] });
  assert.match(full, /## Headline/);
});

test('flat-docs arm: the brain\'s facts in CLAUDE.md, no neurolane; overlay neurons included', () => {
  const work = tmp();
  const overlay = path.join(work, 'overlay');
  fs.mkdirSync(path.join(overlay, 'brain', 'nodes'), { recursive: true });
  fs.writeFileSync(path.join(overlay, 'brain', 'nodes', 'concept.bench-rule.md'), '---\nid: concept.bench-rule\nkind: concept\ntitle: Bench rule\nparent: vision\nlifecycle: active\nsummary: "Always call the one authority."\non_fire: "Lives in src/authority.js."\nreceptors:\n  terms: [authority]\n  paths: ["src/authority.js"]\n---\n');
  const ws = prepare({ target: ROOT, dir: path.join(work, 'flat'), version: FLAT, neurolaneRepo: ROOT, branch: 'bench/t', overlay });
  assert.ok(!fs.existsSync(path.join(ws.dir, 'brain')));
  assert.ok(!fs.existsSync(path.join(ws.dir, '.claude/settings.json')) || !/neurolane\.mjs/.test(fs.readFileSync(path.join(ws.dir, '.claude/settings.json'), 'utf8')));
  const md = fs.readFileSync(path.join(ws.dir, 'CLAUDE.md'), 'utf8');
  assert.match(md, /# Project knowledge/);
  assert.match(md, /### concept\.parallel-lanes/);
  assert.match(md, /### concept\.bench-rule: Bench rule\n\nAlways call the one authority\.\n\nNow: Lives in src\/authority\.js\.\n\nCode: src\/authority\.js/);
  applySetup(ws.dir, { id: 'stale', setup: [{ file: 'brain/nodes/concept.bench-rule.md', brain_only: true, replace: [['Lives in src/authority.js.', 'Lives in src/old.js.']] }] });
  assert.match(fs.readFileSync(path.join(ws.dir, 'CLAUDE.md'), 'utf8'), /Now: Lives in src\/old\.js\./, 'flat-docs gets a stale neuron edit in its CLAUDE.md');
  assert.deepEqual(changedFiles(ws.dir), []);
  assert.doesNotMatch(md, /brain comes first/);
  assert.deepEqual(changedFiles(ws.dir), []);
  const none = prepare({ target: ROOT, dir: path.join(work, 'none'), version: NONE, neurolaneRepo: ROOT, branch: 'bench/t', overlay });
  assert.ok(!fs.existsSync(path.join(none.dir, 'brain')), 'none gets no overlay');
  applySetup(none.dir, { id: 's', setup: [{ file: 'brain/nodes/x.md', content: 'stale', brain_only: true }, { file: 'src/new.txt', content: 'planted' }] });
  assert.ok(!fs.existsSync(path.join(none.dir, 'brain/nodes/x.md')), 'brain_only setup skipped without a brain');
  assert.equal(fs.readFileSync(path.join(none.dir, 'src/new.txt'), 'utf8'), 'planted');
  assert.deepEqual(changedFiles(none.dir), []);
  fs.rmSync(work, { recursive: true, force: true });
});

// A tiny repo and a fake agent (prints stream-json, edits by its prompt) to drive the runner.
function fakeRepo() {
  const work = tmp();
  const target = path.join(work, 'target');
  fs.mkdirSync(path.join(target, 'src'), { recursive: true });
  fs.writeFileSync(path.join(target, 'src', 'calc.js'), 'export const rate = 1;\n');
  const g = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: target });
  g('init', '-q'); g('add', '-A'); g('commit', '-q', '-m', 'init');
  const agent = path.join(work, 'agent.mjs');
  fs.writeFileSync(agent, `import fs from 'node:fs';
const p = process.argv[2];
const m = p.match(/write (\\S+) as (\\S+)/);
if (m) fs.writeFileSync(m[1], m[2] + '\\n');
const ev = (o) => console.log(JSON.stringify(o));
ev({ type: 'system', subtype: 'init', tools: ['Read'] });
ev({ type: 'assistant', message: { id: 'a' + Date.now(), usage: { input_tokens: 10 }, content: [{ type: 'tool_use', id: 't', name: 'Read', input: { file_path: process.cwd() + '/src/calc.js' } }] } });
ev({ type: 'result', subtype: 'success', num_turns: 1, duration_ms: 100, total_cost_usd: 0.25, result: 'Done.', usage: { input_tokens: 10, output_tokens: 2 } });
`);
  return { work, target, agentCmd: `node ${agent} {prompt}` };
}

test('chain: steps share one workspace, step checks run in between, changes score cumulatively', async () => {
  const { work, target, agentCmd } = fakeRepo();
  const sc = { id: 'ch', kind: 'chain', ask: 'x', _base: work, steps: [
    { ask: 'write src/a.txt as one', expect: { checks: { a: 'grep -q one src/a.txt' } } },
    { ask: 'write src/b.txt as two', setup: [{ file: 'src/a.txt', regex: [['^(o)ne$', '$1ne-planted']] }], expect: { checks: { b: 'grep -q one-planted src/a.txt && grep -q two src/b.txt' } } },
  ], expect: { files: ['src/calc.js', 'src/*.txt'], checks: { both: 'test -f src/a.txt && test -f src/b.txt' } } };
  const out = path.join(work, 'out');
  const [row] = await runAgents({ versions: [NONE], scenarios: [sc], reps: 1, target, neurolaneRepo: ROOT, out, work: path.join(work, 'w'), opt: { agentCmd, timeoutMin: 1 }, log: () => {} });
  assert.deepEqual(Object.keys(row.checkResults).sort(), ['both', 's1:a', 's2:b', 's2:setup']);
  assert.equal(row.success, true);
  assert.equal(row.created, 2, 'both steps\' new files count against the chain\'s start');
  assert.equal(row.costUsd, 0.5, 'cost adds up over the steps\' sessions');
  const { rescoreRuns } = await import('./agent.mjs');
  rescoreRuns({ out, scenarios: [sc], target });
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'runs', NONE, 'ch', '1.json'), 'utf8')).costUsd, 0.5, 'rescore keeps a chain\'s summed cost');
  assert.equal(row.firstReadsRecall, 0.5);
  assert.ok(fs.existsSync(path.join(out, 'runs', NONE, 'ch', '1.step2.jsonl')));
  fs.rmSync(work, { recursive: true, force: true });
});

test('parallel pair: merged checks catch branches that pass alone but fail together', async () => {
  const { work, target, agentCmd } = fakeRepo();
  const a = { id: 'pa', kind: 'parallel', parallel_with: 'pb', ask: 'write src/calc.js as export-const-rate=2', _base: work, expect: { checks: { a: 'grep -q rate=2 src/calc.js' }, merged_checks: { together: 'grep -q rate=2 src/calc.js && grep -q rate=2 src/use.js' } } };
  const b = { id: 'pb', kind: 'parallel', parallel_with: 'pa', ask: 'write src/use.js as uses-rate=1', _base: work, expect: { checks: { b: 'test -f src/use.js' } } };
  const rows = await runAgents({ versions: [NONE], scenarios: [a, b], reps: 1, target, neurolaneRepo: ROOT, out: path.join(work, 'out'), work: path.join(work, 'w'), opt: { agentCmd, timeoutMin: 1 }, log: () => {} });
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.success));
  assert.ok(rows.every((r) => r.mergeApplied === true && r.mergedPassed === false && r.semanticConflict === true));
  fs.rmSync(work, { recursive: true, force: true });
});

test('patches replay one workspace\'s work in another', () => {
  const { work, target } = fakeRepo();
  const x = prepare({ target, dir: path.join(work, 'x'), version: NONE, neurolaneRepo: ROOT });
  const y = prepare({ target, dir: path.join(work, 'y'), version: NONE, neurolaneRepo: ROOT });
  fs.writeFileSync(path.join(x.dir, 'src', 'calc.js'), 'export const rate = 2;\n');
  fs.writeFileSync(path.join(x.dir, 'src', 'new.js'), 'n\n');
  assert.equal(applyPatches(y.dir, diffPatches(x.dir)), true);
  assert.equal(fs.readFileSync(path.join(y.dir, 'src', 'calc.js'), 'utf8'), 'export const rate = 2;\n');
  assert.ok(fs.existsSync(path.join(y.dir, 'src', 'new.js')));
  assert.deepEqual(changedFiles(x.dir).map((c) => c.path).sort(), ['src/calc.js', 'src/new.js'], 'diffing leaves the source as it was');
  // Both changed the same file in different places: it merges.
  const z = prepare({ target, dir: path.join(work, 'z'), version: NONE, neurolaneRepo: ROOT });
  const w = prepare({ target, dir: path.join(work, 'w'), version: NONE, neurolaneRepo: ROOT });
  const lines = (a, b) => `export const a = ${a};\n\n// one\n// two\n// three\n// four\n\nexport const b = ${b};\n`;
  for (const d of [z.dir, w.dir]) { fs.writeFileSync(path.join(d, 'src', 'm.js'), lines(1, 1)); execFileSync('git', ['add', '-A'], { cwd: d }); execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'm'], { cwd: d }); }
  fs.writeFileSync(path.join(z.dir, 'src', 'm.js'), lines(2, 1));
  fs.writeFileSync(path.join(w.dir, 'src', 'm.js'), lines(1, 2));
  assert.equal(applyPatches(z.dir, diffPatches(w.dir)), true, 'edits to different lines of one file merge');
  assert.equal(fs.readFileSync(path.join(z.dir, 'src', 'm.js'), 'utf8'), lines(2, 2));
  fs.writeFileSync(path.join(y.dir, 'src', 'calc.js'), 'export const rate = 3;\n');
  fs.writeFileSync(path.join(x.dir, 'src', 'calc.js'), 'export const rate = 4;\n');
  assert.equal(applyPatches(y.dir, diffPatches(x.dir)), false, 'a textual conflict');
  fs.rmSync(work, { recursive: true, force: true });
});

test('first reads recall and rescue/harm', () => {
  assert.equal(firstReadsRecall(['/tmp/w/none-s-1/src/a.js', '/tmp/w/none-s-1/docs/x.md'], '/private/tmp/w/none-s-1', ['src/a.js', 'src/b.js']), 0.5);
  assert.equal(firstReadsRecall([], '', []), null);
  assert.equal(firstReadsRecall(['controller/FdController.java', 'src/main/java/x/model/Fd.java'], '/w/none-s-1', ['be/src/main/java/x/controller/FdController.java', 'be/src/main/java/x/model/Fd.java', 'be/src/test/**']), 2 / 3, 'relative reads after cd match the end of an expected path');
  const t = parseTranscript([JSON.stringify({ type: 'assistant', message: { id: 'r', usage: {}, content: [{ type: 'tool_use', id: 'b', name: 'Bash', input: { command: 'cd be; ls; cat src/a/B.java | head -80; grep -n x c.java; sed -n 1,20p src/a/C.java' } }] } })].join('\n'));
  assert.deepEqual(t.readOrder, ['src/a/B.java', 'src/a/C.java']);
  const rows = [
    { version: 'none', scenario: 'a', success: false, costUsd: 1 }, { version: 'none', scenario: 'b', success: true, costUsd: 1 },
    { version: 'v1', scenario: 'a', success: true, costUsd: 1 }, { version: 'v1', scenario: 'b', success: false, costUsd: 3 },
  ];
  const rh = rescueHarm(rows, ['none', 'v1']);
  assert.deepEqual(rh.out.v1.rescued, ['a']);
  assert.deepEqual(rh.out.v1.harmed, ['b']);
  assert.equal(rh.out.v1.costPerSuccess, 4);
  assert.equal(rh.out.none.costPerSuccess, 2);
});

test('rescore recomputes firstReadsRecall from the transcript', async () => {
  const { rescoreRuns } = await import('./agent.mjs');
  const out = tmp();
  const { target } = fakeRepo();
  const d = path.join(out, 'runs', 'none', 's');
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, '1.json'), JSON.stringify({ version: 'none', scenario: 's', rep: 1, checkPassed: true, firstReadsRecall: 0 }));
  fs.writeFileSync(path.join(d, '1.jsonl'), [
    ev({ type: 'assistant', message: { id: 'a1', usage: { input_tokens: 10 }, content: [{ type: 'tool_use', id: 't', name: 'Read', input: { file_path: '/tmp/w/none-s-1/src/calc.js' } }] } }),
    ev({ type: 'result', result: 'done', total_cost_usd: 0.1, num_turns: 1 }),
  ].join('\n'));
  rescoreRuns({ out, scenarios: [{ id: 's', kind: 'feature', ask: 'x', expect: { files: ['src/calc.js'] } }], target });
  assert.equal(JSON.parse(fs.readFileSync(path.join(d, '1.json'), 'utf8')).firstReadsRecall, 1);
});

test('a guard the setup hides comes back for the checks from the target', async () => {
  const { work, target, agentCmd } = fakeRepo();
  fs.mkdirSync(path.join(target, 'test'), { recursive: true });
  fs.writeFileSync(path.join(target, 'test', 'guard.sh'), 'exit 0\n');
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '-A'], { cwd: target });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'guard'], { cwd: target });
  const sc = { id: 'hide', kind: 'feature', ask: 'write src/x.txt as y', _base: work,
    setup: [{ file: 'test/guard.sh', delete: true }],
    expect: { hidden_tests: [{ path: 'test/guard.sh', from_target: true }], checks: { rules: 'sh test/guard.sh' } } };
  const out = path.join(work, 'out');
  const [row] = await runAgents({ versions: [NONE], scenarios: [sc], reps: 1, target, neurolaneRepo: ROOT, out, work: path.join(work, 'w'), opt: { agentCmd, timeoutMin: 1 }, log: () => {} });
  assert.equal(row.checkResults.rules, true);
  fs.rmSync(work, { recursive: true, force: true });
});

test('notes shown as one line count as fired, with their code', async () => {
  const { parseFired } = await import('./score.mjs');
  assert.deepEqual(parseFired('- be.a (impl-be) 1.00 matched "x"\n    A\n    code: src/a/**\n- be.b (impl-be): Does b. [src/b.js, src/c/**]\n- concept.r (concept): A rule.'), { ids: ['be.a', 'be.b', 'concept.r'], code: ['src/a/**', 'src/b.js', 'src/c/**'], at: [] });
});

test('a workspace holds only the snapshot: no newer branches, tags, remotes or reflog', async () => {
  const { prepare } = await import('./workspace.mjs');
  const { work, target } = fakeRepo();
  const g = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, encoding: 'utf8' }).trim();
  const snap = g(target, 'rev-parse', 'HEAD'), home = g(target, 'branch', '--show-current');
  g(target, 'checkout', '-qb', 'later'); fs.writeFileSync(path.join(target, 'DECISION.md'), 'decided later'); g(target, 'add', '-A'); g(target, 'commit', '-qm', 'later decision'); g(target, 'tag', 'v9'); g(target, 'checkout', '-q', home);
  const dir = path.join(work, 'snap');
  prepare({ target, dir, version: NONE, neurolaneRepo: ROOT, branch: 'bench/x' });
  assert.deepEqual(g(dir, 'for-each-ref', '--format=%(refname)').split('\n'), ['refs/heads/bench/x']);
  assert.equal(g(dir, 'remote'), '');
  assert.doesNotMatch(g(dir, 'log', '--all', '--format=%s'), /later decision/);
  assert.equal(g(dir, 'merge-base', 'HEAD', snap), snap);
  fs.rmSync(work, { recursive: true, force: true });
});

test('engine tier reads exact at: lines and one ask answer', async () => {
  const { parseFired, parseAnswer, exactRecall } = await import('./score.mjs');
  const { at } = parseFired('- impl-be.cli (impl-be) 0.9 matched "x"\n    summary\n    code: brain/engine/**\n    at: brain/engine/hooks.mjs:238 finishRules, brain/engine/ask.mjs:20 askIntent');
  assert.deepEqual(at, ['brain/engine/hooks.mjs', 'brain/engine/ask.mjs']);
  const a = parseAnswer('? where  [where]\n1 impl-be.cli (impl-be)  CLI\n  at   brain/engine/hooks.mjs:252 onStop()\n  open brain/engine/hooks.mjs:252-286\n2 x (concept)  X\n  at   a/b.mjs:3 f()');
  assert.deepEqual(a, { top: 'impl-be.cli', files: ['brain/engine/hooks.mjs', 'a/b.mjs'], lowConfidence: false });
  assert.equal(exactRecall(a.files, ['a/b.mjs', 'c.mjs']), 0.5);
});
