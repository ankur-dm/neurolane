// Run: node --test scripts/bench/bench.test.mjs (npm test runs it too)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { parseTranscript, extractRefs, phantomRefs, gradeAnswer, scoreChanges, parseFired, scoreIgnition, fileRecall, claimsSuccess, globToRegex } from './score.mjs';
import { prepare, changedFiles, NONE } from './workspace.mjs';
import { runEngine } from './engine.mjs';
import { applySetup } from './agent.mjs';
import { aggregate, table, AGENT_METRICS, renderReport } from './report.mjs';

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
