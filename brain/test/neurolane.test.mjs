// Run: node --test brain/test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseYaml, stringifyYaml } from '../engine/yaml.mjs';

const SRC = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neurolane-'));
  fs.cpSync(SRC, path.join(dir, 'brain'), { recursive: true, filter: (p) => !/[/\\](nodes|lanes|_archive|\.state|test)([/\\]|$)/.test(p.slice(SRC.length)) && !/(schema\.yaml|synapses\.yaml|index\.json|receptors\.json|viewer\.html)$/.test(p) });
  const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' }).toString().trim();
  git('init', '-q', '-b', 'main'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
  const neurolane = (...a) => execFileSync('node', ['brain/neurolane.mjs', ...a], { cwd: dir, encoding: 'utf8' });
  const hook = (name, input) => spawnSync('node', ['brain/neurolane.mjs', 'hook', name], { cwd: dir, input: JSON.stringify(input), encoding: 'utf8' });
  const read = (id) => fs.readFileSync(path.join(dir, 'brain', 'nodes', `${id}.md`), 'utf8');
  return { dir, git, neurolane, hook, read };
}

function seed(s) {
  s.neurolane('init', '--vision', 'A product where users sign up and manage accounts');
  s.neurolane('add', 'domain.accounts', '--kind', 'domain', '--parent', 'vision', '--title', 'Accounts', '--summary', 'Signup and login');
  s.neurolane('add', 'concept.validation', '--kind', 'concept', '--parent', 'vision', '--title', 'Validation', '--summary', 'Input rules', '--terms', 'validation,validate:0.9');
  s.neurolane('add', 'story.signup', '--kind', 'story', '--parent', 'domain.accounts', '--title', 'User signup', '--summary', 'Create an account', '--terms', 'signup,sign up');
  s.neurolane('add', 'be.signup-validator', '--kind', 'impl-be', '--parent', 'story.signup', '--title', 'Signup validator', '--summary', 'Server checks',
    '--on-fire', 'Rules in src/server/validators/signup.ts', '--symbols', 'validateSignup', '--paths', 'src/server/validators/**');
  s.neurolane('link', 'concept.validation', 'be.signup-validator', '--type', 'about', '--note', 'server rules live here');
  s.neurolane('link', 'be.signup-validator', 'story.signup', '--type', 'implements');
}

test('yaml round-trips what neurolane writes', () => {
  const o = { a: 'x: y', b: [1, 'two', 'c d'], c: { d: [], e: {} }, f: 'l1\nl2', g: [{ from: 'a', to: 'b', note: 'n # x' }], h: null, i: true };
  assert.deepEqual(parseYaml(stringifyYaml(o)), o);
});

test('a prompt fires the code neuron that owns the concept', () => {
  const s = sandbox(); seed(s);
  const out = s.neurolane('ignite', '--text', 'Change the validation on signup', '--dry');
  assert.match(out, /concept\.validation .*matched "validation"/);
  assert.match(out, /be\.signup-validator \(impl-be\) [\d.]+ about from concept\.validation: server rules live here/);
  assert.match(out, /now: Rules in src\/server\/validators\/signup\.ts/);
  assert.doesNotMatch(out, /- vision \(/, 'weak upward spread stays under threshold');
  assert.match(s.neurolane('ignite', '--text', 'why does validateSignup throw', '--dry'), /be\.signup-validator .*symbol validateSignup/);
  assert.match(s.neurolane('ignite', '--files', 'src/server/validators/signup.ts', '--dry'), /be\.signup-validator/);
});

test('fired, impact, pack and read show where the code lives', () => {
  const s = sandbox(); seed(s);
  s.neurolane('update', 'be.signup-validator', '--refs', 'src/server/routes/signup.ts#L10,https://example.com/spec');
  const code = /code: src\/server\/validators\/\*\*, src\/server\/routes\/signup\.ts(?!#)/;
  const fired = s.neurolane('ignite', '--text', 'Change the validation on signup', '--dry');
  assert.match(fired, code);
  assert.match(fired, /extend the files under `code:`/);
  assert.doesNotMatch(fired, /example\.com/, 'urls are not code locations');
  assert.match(s.neurolane('impact', 'concept.validation'), code);
  assert.match(s.neurolane('pack', 'story.signup'), code);
  assert.match(s.neurolane('read', 'be.signup-validator'), code);
});

test('short-term memory suppresses repeats', () => {
  const s = sandbox(); seed(s);
  s.neurolane('ignite', '--text', 'signup validation');
  assert.match(s.neurolane('ignite', '--text', 'signup validation'), /Still active from earlier turns/);
});

test('pre-edit hook blocks code edits until a lane is open', () => {
  const s = sandbox(); seed(s);
  const blocked = s.hook('pre-edit', { tool_input: { file_path: path.join(s.dir, 'src/server/validators/signup.ts') } });
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /no open lane/);
  assert.equal(s.hook('pre-edit', { tool_input: { file_path: path.join(s.dir, 'brain/nodes/x.md') } }).status, 0, 'brain edits are exempt');
  const prompt = s.hook('prompt', { prompt: 'make signup validation stricter' });
  const ctx = JSON.parse(prompt.stdout).hookSpecificOutput.additionalContext;
  assert.match(ctx, /be\.signup-validator/);
  assert.doesNotMatch(ctx, /change lane/, 'a lane that opens by itself is not worth a line');
  s.git('checkout', '-q', '-b', 'feat/strict-pw');
  s.neurolane('lane', 'open', '--ask', 'Passwords need 12 characters');
  assert.equal(s.hook('pre-edit', { tool_input: { file_path: 'src/server/validators/signup.ts' } }).status, 0);
  const post = s.hook('post-edit', { tool_input: { file_path: path.join(s.dir, 'src/server/validators/signup.ts') } });
  assert.match(JSON.parse(post.stdout).hookSpecificOutput.additionalContext, /be\.signup-validator/);
  assert.match(s.neurolane('lane', 'status'), /Code files touched: src\/server\/validators\/signup\.ts/);
});

test('lane: provisional work becomes permanent on deploy, removals only on merge', () => {
  const s = sandbox(); seed(s);
  s.git('add', '-A'); s.git('commit', '-qm', 'brain');
  s.git('checkout', '-q', '-b', 'feat/otp');
  const open = s.neurolane('lane', 'open', '--ask', 'Replace password signup validation with OTP');
  assert.match(open, /Validated against these neurons/);
  s.neurolane('add', 'be.otp-verifier', '--kind', 'impl-be', '--parent', 'story.signup', '--title', 'OTP verifier', '--summary', 'Checks one-time codes');
  assert.match(s.read('be.otp-verifier'), /lifecycle: provisional/);
  assert.match(s.read('be.otp-verifier'), /lane: feat-otp/);
  assert.match(s.neurolane('link', 'be.otp-verifier', 'story.signup', '--type', 'implements'), /temporary, lane feat-otp/);
  s.neurolane('lane', 'remove', 'be.signup-validator', '--reason', 'passwords removed', '--superseded-by', 'be.otp-verifier');
  assert.match(s.read('be.signup-validator'), /lifecycle: deprecated/);
  assert.match(s.neurolane('ignite', '--text', 'signup validation', '--dry'), /removal pending in lane feat-otp/);
  // Merge to main: the lane arrives on main, sync marks removals obsolete.
  s.git('add', '-A'); s.git('commit', '-qm', 'otp'); s.git('checkout', '-q', 'main'); s.git('merge', '-q', 'feat/otp');
  assert.match(s.neurolane('lane', 'sync'), /feat-otp/);
  assert.match(s.read('be.signup-validator'), /lifecycle: obsolete/);
  assert.match(s.read('be.otp-verifier'), /lifecycle: provisional/, 'still provisional until deploy');
  assert.match(s.neurolane('lane', 'promote', '--merged'), /feat-otp \(1 neurons, 1 synapses\)/);
  assert.match(s.read('be.otp-verifier'), /lifecycle: active/);
  assert.doesNotMatch(fs.readFileSync(path.join(s.dir, 'brain/synapses.yaml'), 'utf8'), /provisional/);
  assert.doesNotMatch(s.neurolane('overview'), /signup-validator/);
  assert.match(s.neurolane('check'), /healthy|Warnings/);
  s.neurolane('archive', 'be.signup-validator');
  assert.ok(fs.existsSync(path.join(s.dir, 'brain/_archive/be.signup-validator.md')));
});

test('lane: dropping undoes additions and restores removals', () => {
  const s = sandbox(); seed(s);
  s.git('checkout', '-q', '-b', 'spike');
  s.neurolane('lane', 'open', '--ask', 'try magic links');
  s.neurolane('add', 'be.magic-link', '--kind', 'impl-be', '--parent', 'story.signup', '--summary', 'Magic link login');
  s.neurolane('link', 'be.magic-link', 'story.signup', '--type', 'implements');
  s.neurolane('lane', 'remove', 'be.signup-validator');
  assert.match(s.neurolane('lane', 'drop'), /removed 1 provisional neuron\(s\) and 1 temporary synapse\(s\); restored 1/);
  assert.ok(!fs.existsSync(path.join(s.dir, 'brain/nodes/be.magic-link.md')));
  assert.match(s.read('be.signup-validator'), /lifecycle: active/);
  assert.doesNotMatch(fs.readFileSync(path.join(s.dir, 'brain/synapses.yaml'), 'utf8'), /magic/);
});

test('check flags missing refs and rollup tracks stale parents', () => {
  const s = sandbox(); seed(s);
  s.neurolane('update', 'be.signup-validator', '--refs', 'src/gone.ts', '--note', 'add ref');
  assert.match(s.neurolane('check'), /ref src\/gone\.ts no longer exists/);
  assert.match(s.neurolane('rollup'), /story\.signup/);
  s.neurolane('rollup', '--mark', 'story.signup');
  assert.doesNotMatch(s.neurolane('rollup'), /^story\.signup:/m);
  assert.match(s.read('be.signup-validator'), /v2: add ref/);
});

test('version matches package.json and the changelog has its section', () => {
  const repo = path.dirname(SRC);
  const pkg = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')).version;
  const s = sandbox();
  assert.equal(s.neurolane('version').trim(), pkg);
  assert.equal(s.neurolane('--version').trim(), pkg);
  assert.match(fs.readFileSync(path.join(repo, 'CHANGELOG.md'), 'utf8'), new RegExp(`^## \\[${pkg.replace(/\./g, '\\.')}\\] - \\d{4}-\\d{2}-\\d{2}$`, 'm'));
});

test('install wires every agent platform and is idempotent', () => {
  const s = sandbox(); seed(s);
  fs.writeFileSync(path.join(s.dir, 'AGENTS.md'), '# Our own rules\n');
  s.neurolane('install', '--target', 'all');
  const out = s.neurolane('install', '--target', 'all');
  assert.match(out, /AGENTS\.md updated/);
  const agents = fs.readFileSync(path.join(s.dir, 'AGENTS.md'), 'utf8');
  assert.match(agents, /^# Our own rules\n/, 'keeps what was there');
  assert.equal(agents.match(/neurolane:begin/g).length, 1, 'one managed block after two installs');
  for (const f of ['CLAUDE.md', 'GEMINI.md']) assert.match(fs.readFileSync(path.join(s.dir, f), 'utf8'), /belongs to a change lane/);
  for (const d of ['.agents/skills', '.gemini/skills', '.github/skills']) {
    const skill = fs.readFileSync(path.join(s.dir, d, 'brain-change/SKILL.md'), 'utf8');
    assert.match(skill, /^---\nname: brain-change\ndescription: ".+"\n/);
    assert.doesNotMatch(skill, /\$ARGUMENTS/);
  }
  assert.ok(fs.existsSync(path.join(s.dir, '.claude/commands/brain-map.md')));
  const claude = JSON.parse(fs.readFileSync(path.join(s.dir, '.claude/settings.json'), 'utf8')).hooks;
  assert.deepEqual(claude.PreToolUse.map((e) => e.matcher), ['Edit|Write|MultiEdit|NotebookEdit', 'Grep|Glob'], 'edit gate and search notes, once each');
  for (const ev of ['SessionStart', 'UserPromptSubmit', 'SubagentStart', 'Stop']) assert.equal(claude[ev].length, 1, ev);
  const codex = JSON.parse(fs.readFileSync(path.join(s.dir, '.codex/hooks.json'), 'utf8')).hooks;
  assert.match(JSON.stringify(codex.PreToolUse), /apply_patch.*hook pre-edit --agent codex/);
  assert.match(JSON.stringify(codex.SessionStart), /git rev-parse --show-toplevel/);
  const gemini = JSON.parse(fs.readFileSync(path.join(s.dir, '.gemini/settings.json'), 'utf8')).hooks;
  assert.deepEqual(Object.keys(gemini).sort(), ['AfterAgent', 'AfterTool', 'BeforeAgent', 'BeforeTool', 'SessionStart']);
  assert.match(JSON.stringify(gemini.BeforeTool), /write_file\|replace.*--agent gemini/);
  assert.ok(fs.existsSync(path.join(s.dir, '.agents/skills/brain-ask/SKILL.md')), 'the ask-the-brain-first skill');
  assert.throws(() => s.neurolane('install', '--target', 'nope'), /Unknown install target/);
});

// Run a hook as another agent would: `hook <name> --agent <agent>`.
const hookAs = (s, agent, name, input) => spawnSync('node', ['brain/neurolane.mjs', 'hook', name, '--agent', agent], { cwd: s.dir, input: JSON.stringify(input), encoding: 'utf8' });
const ctx = (r) => (r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : '');

test('a session starts without a map, and a subagent gets the request\'s neurons', () => {
  const s = sandbox();
  assert.equal(s.hook('session', { session_id: 'a' }).stdout, '', 'no brain, no primer');
  seed(s);
  assert.equal(s.hook('session', { session_id: 'a', source: 'startup' }).stdout, '', 'nothing to say before a request');
  s.hook('prompt', { session_id: 'a', prompt: 'make signup validation stricter' });
  const sub = ctx(s.hook('subagent', { session_id: 'a', agent_type: 'Explore' }));
  assert.match(sub, /be\.signup-validator/);
  assert.match(sub, /code: src\/server\/validators/);
  assert.match(ctx(s.hook('subagent', { session_id: 'a', agent_type: 'Explore' })), /be\.signup-validator/, 'every subagent, not once');
});

test('a code search the brain covers gets its notes; other commands stay silent', async () => {
  const { searchWords } = await import('../engine/hooks.mjs');
  assert.equal(searchWords({ tool_input: { pattern: 'validateSignup', glob: '**/*.ts' } }), 'validateSignup validate signup');
  assert.equal(searchWords({ tool_input: { command: 'rg -n "signup" src/' } }), 'signup');
  assert.equal(searchWords({ tool_input: { command: 'npm test' } }), '');
  const s = sandbox(); seed(s);
  const grep = ctx(s.hook('pre-search', { session_id: 'b', tool_name: 'Grep', tool_input: { pattern: 'validateSignup' } }));
  assert.match(grep, /already covers "validateSignup/);
  assert.match(grep, /be\.signup-validator/);
  assert.doesNotMatch(grep, /now:/, 'a search gets a pointer, not the whole note');
  assert.equal(s.hook('pre-search', { session_id: 'b', tool_name: 'Grep', tool_input: { pattern: 'validateSignup' } }).stdout, '', 'not twice in a row');
  assert.equal(s.hook('pre-search', { session_id: 'b', tool_name: 'Grep', tool_input: { pattern: 'zebra' } }).stdout, '', 'nothing covers it');
  assert.match(ctx(hookAs(s, 'codex', 'pre-search', { session_id: 'c', tool_name: 'Bash', tool_input: { command: 'grep -rn signup src' } })), /story\.signup|be\.signup-validator/);
  assert.equal(hookAs(s, 'codex', 'pre-search', { session_id: 'c', tool_name: 'Bash', tool_input: { command: 'ls -la' } }).stdout, '');
});

test('after a compaction the notes and rules for the work in progress come back', () => {
  const s = sandbox(); seed(s);
  s.neurolane('add', 'concept.no-names', '--kind', 'concept', '--parent', 'vision', '--summary', 'No names in logs.', '--on-fire', 'Log the user id only.', '--paths', 'src/server/validators/**');
  s.hook('prompt', { session_id: 'k', prompt: 'make signup validation stricter' });
  const f = path.join(s.dir, 'src/server/validators/signup.ts');
  s.hook('pre-edit', { session_id: 'k', tool_name: 'Edit', tool_input: { file_path: f } });
  fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x');
  s.hook('post-edit', { session_id: 'k', tool_name: 'Edit', tool_input: { file_path: f, new_string: 'x' } });
  const back = ctx(s.hook('session', { session_id: 'k', source: 'compact' }));
  assert.match(back, /Open change lane .*make signup validation stricter.*Changed so far: src\/server\/validators\/signup\.ts/s);
  assert.match(back, /be\.signup-validator/);
  assert.match(back, /Log the user id only/);
  assert.match(ctx(s.hook('session', { session_id: 'k', source: 'resume' })), /^\[brain\] Open change lane [^\n]*$/);
});

test('an ask that only points at a plan says to fetch notes per step, and fires no loose fit', () => {
  const s = sandbox(); seed(s);
  fs.writeFileSync(path.join(s.dir, 'PLAN.md'), '1. stricter signup validation\n');
  const out = ctx(s.hook('prompt', { session_id: 'p', prompt: 'Work through all steps in PLAN.md, one after the other.' }));
  assert.match(out, /PLAN\.md describes the work.*Before each step of it, run `node brain\/neurolane\.mjs ignite --text/s);
  assert.doesNotMatch(out, /its text fits the ask|No neuron matched/);
  assert.doesNotMatch(ctx(s.hook('prompt', { session_id: 'p', prompt: 'Work through NOPE.md for signup' })), /describes the work/);
});

test('Codex patches go through the gate and the lane; Gemini gets its own event names', () => {
  const s = sandbox(); seed(s);
  const patch = (f) => ({ session_id: 'x', tool_name: 'apply_patch', tool_input: { command: `*** Begin Patch\n*** Update File: ${f}\n@@\n+export function validateSignup() {}\n*** End Patch` } });
  assert.equal(hookAs(s, 'codex', 'pre-edit', patch('src/server/validators/signup.ts')).status, 2, 'no ask, no lane: blocked');
  hookAs(s, 'codex', 'prompt', { session_id: 'x', prompt: 'make signup validation stricter' });
  assert.equal(hookAs(s, 'codex', 'pre-edit', patch('src/server/validators/signup.ts')).status, 0, 'the lane opens from the ask');
  fs.mkdirSync(path.join(s.dir, 'src/server/validators'), { recursive: true }); fs.writeFileSync(path.join(s.dir, 'src/server/validators/signup.ts'), 'x');
  assert.match(ctx(hookAs(s, 'codex', 'post-edit', patch('src/server/validators/signup.ts'))), /be\.signup-validator/);
  assert.match(s.neurolane('lane', 'status'), /src\/server\/validators\/signup\.ts/);
  const g = sandbox(); seed(g);
  const out = JSON.parse(hookAs(g, 'gemini', 'prompt', { session_id: 'g', prompt: 'make signup validation stricter' }).stdout);
  assert.equal(out.hookSpecificOutput.hookEventName, 'BeforeAgent');
  const named = JSON.parse(hookAs(g, 'gemini', 'pre-search', { session_id: 'g2', hook_event_name: 'AfterTool', tool_name: 'search_file_content', tool_input: { pattern: 'validateSignup' } }).stdout);
  assert.equal(named.hookSpecificOutput.hookEventName, 'AfterTool', 'answers in the event that ran it');
});

test('doctor tells installed hooks from hooks that run', () => {
  const s = sandbox(); seed(s);
  const doc = () => spawnSync('node', ['brain/neurolane.mjs', 'doctor'], { cwd: s.dir, encoding: 'utf8' });
  assert.match(doc().stdout, /No agent is wired yet/);
  s.neurolane('install', '--target', 'claude,codex');
  const before = doc();
  assert.equal(before.status, 1);
  assert.match(before.stdout, /Claude Code: NEEDS ATTENTION: its hooks have never run/);
  assert.match(before.stdout, /OpenAI Codex: NEEDS ATTENTION: .*trust the hooks with \/hooks/);
  s.hook('session', { session_id: 'd' });
  hookAs(s, 'codex', 'session', { session_id: 'e' });
  const after = doc();
  assert.equal(after.status, 0, after.stdout);
  assert.match(after.stdout, /Claude Code: ok\. CLAUDE\.md, skills, hooks in \.claude\/settings\.json, hooks last ran just now \(SessionStart\)/);
  const settings = path.join(s.dir, '.claude/settings.json');
  const cur = JSON.parse(fs.readFileSync(settings, 'utf8')); delete cur.hooks.SubagentStart; fs.writeFileSync(settings, JSON.stringify(cur));
  assert.match(doc().stdout, /older version \(missing subagent\)/);
});

test('gate blocks code edits for agents without hooks', () => {
  const s = sandbox(); seed(s);
  const run = (p) => spawnSync('node', ['brain/neurolane.mjs', 'gate', p], { cwd: s.dir, encoding: 'utf8' });
  assert.equal(run('src/app.ts').status, 2);
  assert.equal(run('docs/notes.md').status, 0, 'docs are exempt');
  s.neurolane('lane', 'open', '--ask', 'change signup');
  assert.equal(run('src/app.ts').status, 0);
});

function sampleRepo(s) {
  const put = (f, body = 'export {};\n') => { fs.mkdirSync(path.join(s.dir, path.dirname(f)), { recursive: true }); fs.writeFileSync(path.join(s.dir, f), body); };
  for (const f of ['src/server/validators/signup-rules.ts', 'src/server/validators/login-rules.ts', 'src/server/routes/user-routes.ts',
    'test/server/signup-rules.test.ts', 'test/server/login-rules.test.ts']) put(f);
  s.git('add', '-A'); s.git('commit', '-qm', 'app');
  return put;
}

test('layout records folders, naming and test placement, and lanes show it', () => {
  const s = sandbox(); seed(s); sampleRepo(s);
  const shown = s.neurolane('layout');
  assert.match(shown, /Code lives in src\/ \(3 \.ts\), test\/ \(2 \.ts\)/);
  assert.match(shown, /Files are kebab-case/);
  assert.match(shown, /Tests sit in a separate test\/ tree as \*\.test\.ts/);
  assert.doesNotMatch(shown, /brain\//, 'the brain itself is not repo layout');
  assert.match(s.neurolane('lane', 'open', '--ask', 'x'), /No layout recorded yet/);
  assert.match(s.neurolane('layout', '--write'), /Wrote facet\.layout/);
  assert.match(s.read('facet.layout'), /lifecycle: active/, 'layout describes reality, never provisional');
  assert.match(s.neurolane('layout', '--write'), /Refreshed facet\.layout/);
  assert.match(s.neurolane('lane', 'open', '--ask', 'y'), /Repo layout \(facet\.layout\): Code lives in src\//);
});

test('creating a file no neuron covers warns with what to extend instead', () => {
  const s = sandbox(); seed(s); const put = sampleRepo(s);
  s.neurolane('layout', '--write');
  s.git('checkout', '-q', '-b', 'feat/pw');
  s.neurolane('lane', 'open', '--ask', 'stricter passwords');
  const create = (rel) => {
    assert.equal(s.hook('pre-edit', { tool_name: 'Write', tool_input: { file_path: path.join(s.dir, rel) } }).status, 0, 'a warning, never a block');
    put(rel);
    const out = s.hook('post-edit', { tool_name: 'Write', tool_input: { file_path: path.join(s.dir, rel) } }).stdout;
    return out ? JSON.parse(out).hookSpecificOutput.additionalContext : '';
  };
  const helper = create('src/server/helpers/PasswordCheck.ts');
  assert.match(helper, /New file src\/server\/helpers\/PasswordCheck\.ts is not covered by any neuron/);
  assert.match(helper, /Neurons owning this area: be\.signup-validator \(code: src\/server\/validators\/\*\*\)/);
  assert.match(helper, /src\/server\/helpers\/ is a new folder\. Nearest existing code is in src\/server\//);
  assert.match(helper, /Naming: siblings are kebab-case, this file is PascalCase/);
  assert.match(helper, /Repo layout: Code lives in src\//);
  const copy = create('src/server/validators/signup-rules-v2.ts');
  assert.match(copy, /looks like a copy of existing code[\s\S]*Looks like an existing file: src\/server\/validators\/signup-rules\.ts/);
  assert.doesNotMatch(create('src/server/validators/password-rules.ts'), /New file/, 'a covered, planned file is fine');
  const again = s.hook('post-edit', { tool_input: { file_path: path.join(s.dir, 'src/server/helpers/PasswordCheck.ts') } }).stdout;
  assert.doesNotMatch(again, /New file/, 'warns once, on the edit that created it');
  assert.match(s.neurolane('lane', 'status'), /New files: src\/server\/helpers\/PasswordCheck\.ts \(no neuron covers it/);
  assert.match(s.neurolane('check'), /new file src\/server\/helpers\/PasswordCheck\.ts .*covered by no neuron/);
  s.neurolane('update', 'be.signup-validator', '--paths', 'src/server/validators/**,src/server/helpers/**');
  assert.doesNotMatch(s.neurolane('check'), /covered by no neuron/);
  const gated = spawnSync('node', ['brain/neurolane.mjs', 'gate', 'src/server/routes/userRoutes2.ts'], { cwd: s.dir, encoding: 'utf8' });
  assert.equal(gated.status, 0);
  assert.match(gated.stdout, /Looks like an existing file: src\/server\/routes\/user-routes\.ts/, 'hookless agents get the same warning from gate');
});

test('new-file advice: a name that repeats a sibling\'s name is a lookalike, and submodule files count', () => {
  const s = sandbox(); seed(s); sampleRepo(s);
  s.git('checkout', '-q', '-b', 'feat/x');
  s.neurolane('lane', 'open', '--ask', 'signup checks');
  const gate = (rel) => spawnSync('node', ['brain/neurolane.mjs', 'gate', rel], { cwd: s.dir, encoding: 'utf8' }).stdout;
  assert.match(gate('src/server/validators/strict-signup-rules.ts'), /looks like a copy of existing code[\s\S]*Looks like an existing file: src\/server\/validators\/signup-rules\.ts/);
  assert.doesNotMatch(gate('src/server/validators/password-rules.ts'), /New file/, 'sharing one word is not a copy');

  // A submodule's files are existing code, not a new folder.
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'neurolane-sub-'));
  const g = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe' });
  g(lib, 'init', '-q', '-b', 'main'); g(lib, 'config', 'user.email', 't@t'); g(lib, 'config', 'user.name', 't');
  fs.mkdirSync(path.join(lib, 'src', 'billing'), { recursive: true });
  fs.writeFileSync(path.join(lib, 'src', 'billing', 'InvoiceService.java'), 'class InvoiceService {}\n');
  g(lib, 'add', '-A'); g(lib, 'commit', '-q', '-m', 'init');
  g(s.dir, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', lib, 'billing-svc');
  const sub = gate('billing-svc/src/billing/LateInvoiceService.java');
  assert.doesNotMatch(sub, /is a new folder/);
  assert.match(sub, /Looks like an existing file: billing-svc\/src\/billing\/InvoiceService\.java/);
  assert.doesNotMatch(gate('billing-svc/src/billing/InvoiceServiceTest.java'), /Looks like/, 'a test named after its subject is not a copy');
  fs.rmSync(lib, { recursive: true, force: true });
});

test('queries stay small and the viewer renders', () => {
  const s = sandbox(); seed(s);
  assert.match(s.neurolane('expand', 'domain.accounts', '--depth', '2'), /be\.signup-validator/);
  assert.match(s.neurolane('impact', 'story.signup'), /be\.signup-validator .*charge/);
  const p = s.neurolane('pack', 'be.signup-validator', '--budget', '400');
  assert.ok(p.length / 4 <= 420, 'pack respects the budget');
  assert.match(s.neurolane('path', 'be.signup-validator'), /vision[\s\S]*story\.signup/);
  s.neurolane('view');
  assert.match(fs.readFileSync(path.join(s.dir, 'brain/viewer.html'), 'utf8'), /be\.signup-validator/);
});

test('parallel sessions see related lanes and ignore unrelated ones', () => {
  const s = sandbox(); seed(s);
  s.git('add', '-A'); s.git('commit', '-qm', 'brain');
  // Session A works in its own worktree on the repository layer; nothing is committed yet.
  const wt = path.join(s.dir, '..', `${path.basename(s.dir)}-repo`);
  s.git('worktree', 'add', '-q', '-b', 'feat/order-repo', wt);
  const a = (...args) => execFileSync('node', ['brain/neurolane.mjs', ...args], { cwd: wt, encoding: 'utf8' });
  a('lane', 'open', '--ask', 'Add an order repository layer that persists orders');
  a('add', 'be.order-repo', '--kind', 'impl-be', '--parent', 'domain.accounts', '--title', 'Order repository', '--summary', 'Persists orders',
    '--terms', 'order repository,orders:0.7', '--symbols', 'OrderRepo', '--paths', 'src/server/repo/orders.ts');
  // Session C works on something unrelated.
  s.git('branch', 'feat/theme');
  const wt2 = path.join(s.dir, '..', `${path.basename(s.dir)}-theme`);
  s.git('worktree', 'add', '-q', wt2, 'feat/theme');
  execFileSync('node', ['brain/neurolane.mjs', 'lane', 'open', '--ask', 'Dark mode colour theme for the dashboard'], { cwd: wt2 });

  // Session B builds the service logic on top of it.
  s.git('checkout', '-q', '-b', 'feat/order-service');
  const opened = s.neurolane('lane', 'open', '--ask', 'Build the order service business logic on top of the order repository');
  assert.match(opened, /Parallel lanes related to this change/);
  assert.match(opened, /BUILDS ON lane feat-order-repo \(feat\/order-repo, another worktree here\): "Add an order repository layer/);
  assert.match(opened, /their new be\.order-repo \(impl-be\) matched "order repository": Persists orders/);
  assert.doesNotMatch(opened, /feat-theme/, 'unrelated lanes cost no context');
  assert.match(s.neurolane('lane', 'peers', '--all'), /RELATED lane feat-theme[\s\S]*relevance 0\.00/);

  // A retires something B relies on: a conflict, shown to B's next prompt once.
  a('lane', 'remove', 'be.signup-validator', '--reason', 'moving checks to the gateway', '--superseded-by', 'be.order-repo');
  s.neurolane('update', 'be.signup-validator', '--on-fire', 'order checks reuse it');
  const prompt = () => { const o = s.hook('prompt', { prompt: 'tighten signup validation' }).stdout; return o ? JSON.parse(o).hookSpecificOutput.additionalContext : ''; };
  const first = prompt();
  assert.match(first, /CONFLICTS lane feat-order-repo[\s\S]*they retire be\.signup-validator, which your change relies on \(moving checks to the gateway\); replaced by be\.order-repo/);
  assert.doesNotMatch(prompt(), /Parallel lanes/, 'the same news is not repeated every turn');

  // Editing a file the other lane edits is an overlap, reported after the edit.
  execFileSync('node', ['brain/neurolane.mjs', 'hook', 'post-edit'], { cwd: wt, input: JSON.stringify({ tool_input: { file_path: path.join(wt, 'src/server/validators/signup.ts') } }) });
  const post = s.hook('post-edit', { tool_input: { file_path: path.join(s.dir, 'src/server/validators/signup.ts') } }).stdout;
  assert.match(JSON.parse(post).hookSpecificOutput.additionalContext, /both edit src\/server\/validators\/signup\.ts/);

  // Once A's worktree is gone, its committed (or pushed) branch is still read through git.
  execFileSync('git', ['add', '-A'], { cwd: wt }); execFileSync('git', ['commit', '-qm', 'repo lane'], { cwd: wt });
  s.git('worktree', 'remove', '--force', wt);
  assert.match(s.neurolane('lane', 'peers'), /CONFLICTS lane feat-order-repo \(feat\/order-repo, local branch\)/);
  // A dropped lane disappears for everyone.
  s.git('add', '-A'); s.git('commit', '-qm', 'service lane');
  s.git('checkout', '-q', 'feat/order-repo');
  s.neurolane('lane', 'drop');
  s.git('add', '-A'); s.git('commit', '-qm', 'drop');
  s.git('checkout', '-q', 'feat/order-service');
  assert.match(s.neurolane('lane', 'peers'), /No other session's open lane relates/);
});

// ---------- ecosystem: plugs and sockets ----------
const FIX = path.join(SRC, 'test', 'fixtures', 'ecosystem');
const reg_ = await import('../engine/registry.mjs');
const eco = await import('../engine/ecosystem.mjs');
const fixtureCards = (...names) => names.map((n) => eco.loadCard(path.join(FIX, n)));

test('eco: signatures normalise, semver ranges match, YAML takes inline maps and comments', () => {
  assert.equal(eco.normSig('HTTP post /v1/orders/:id/'), 'http POST /v1/orders/{}');
  assert.equal(eco.normSig('http GET /v1/orders/{orderId}?x=1'), 'http GET /v1/orders/{}');
  assert.equal(eco.normSig('grpc /payments.v1.Payments/Charge'), 'grpc payments.v1.Payments/Charge');
  assert.equal(eco.normSig('event  Kafka  orders.Created'), 'event kafka orders.Created');
  assert.ok(eco.satisfies('1.5.0', '^1.4'));
  assert.ok(!eco.satisfies('2.0.0', '^1.4'));
  assert.ok(eco.satisfies('2.1.3', '~2.1'));
  assert.ok(eco.satisfies('1.2.0', '>=1.0 <3'));
  assert.deepEqual(parseYaml('a: {x: string!, n: [1, 2]}  # note\nb: "q # kept"\n'), { a: { x: 'string!', n: [1, 2] }, b: 'q # kept' });
});

test('eco: joining services pairs plugs to sockets and judges each connection', () => {
  const cards = fixtureCards('orders-api', 'payments-service', 'checkout-web', 'partner-gateway');
  const j = eco.join(cards);
  const v = Object.fromEntries(j.pairs.map((p) => [p.id, p.verdict]));
  assert.equal(v['checkout-web/place-order -> orders-api/orders-create'], 'fits');
  assert.equal(v['partner-gateway/forward-order -> orders-api/orders-create'], 'drift');
  assert.equal(v['orders-api/charge-payment -> payments-service/charge'], 'drift');
  assert.match(j.pairs.find((p) => p.plug.id === 'charge-payment').problems[0].text, /idempotency_key/);
  assert.deepEqual(j.dangling.map((d) => d.plug.id), ['order-created-event']);
  assert.deepEqual(j.open.map((o) => o.socket.id), ['refund']);
  const kinds = eco.interdeps(cards, j).map((d) => d.kind);
  for (const k of ['shared-contract', 'shared-limit', 'fan-out', 'chain', 'shared-auth']) assert.ok(kinds.includes(k), k);
  const chain = eco.interdeps(cards, j).find((d) => d.kind === 'chain' && d.text.startsWith('checkout-web') && d.text.includes('charge-payment'));
  assert.match(chain.text, /retries multiply: up to 12 calls/);
  assert.match(chain.text, /caller timeout 1500ms is not above/);
  // A version bump the plug does not accept is a version gap.
  const [orders, , checkout] = cards;
  const bumped = { ...orders, sockets: orders.sockets.map((s) => ({ ...s, contract: { ...s.contract, version: '3.0.0' } })) };
  assert.equal(eco.join([bumped, checkout]).pairs[0].verdict, 'version-gap');
});

function ecoSandbox() {
  const s = sandbox();
  seed(s);
  s.neurolane('init');
  s.neurolane('eco', 'init', '--service', 'orders-api', '--summary', 'Takes orders');
  fs.mkdirSync(path.join(s.dir, 'src/routes'), { recursive: true });
  fs.writeFileSync(path.join(s.dir, 'src/routes/orders.ts'), 'export {}\n');
  fs.mkdirSync(path.join(s.dir, 'src/payments'), { recursive: true });
  fs.writeFileSync(path.join(s.dir, 'src/payments/client.ts'), 'export {}\n');
  s.git('add', '-A'); s.git('commit', '-qm', 'seed');
  s.neurolane('eco', 'add', 'socket', 'orders-create', '--sig', 'http POST /v1/orders', '--fields', 'cart_id:string!,currency:string',
    '--returns', 'order_id:string!', '--version', '2.3.0', '--clients', 'checkout-web', '--paths', 'src/routes/orders.ts', '--calls', 'charge-payment');
  s.neurolane('eco', 'add', 'plug', 'charge-payment', '--sig', 'grpc payments.v1.Payments/Charge', '--target', 'payments-service', '--expects', '^1.4',
    '--fields', 'order_id:string!,amount_minor:int!,currency:string!', '--returns', 'charge_id:string!', '--timeout-ms', '2000', '--paths', 'src/payments/**');
  s.neurolane('add', 'be.orders-route', '--kind', 'impl-be', '--parent', 'vision', '--title', 'Orders route', '--summary', 'Order creation endpoint',
    '--terms', 'orders,checkout', '--paths', 'src/routes/orders.ts', '--permanent');
  s.git('add', '-A'); s.git('commit', '-qm', 'eco');
  return s;
}

test('eco: CLI maps a service, exports a card and joins peers into one system', () => {
  const s = ecoSandbox();
  assert.match(s.neurolane('eco', 'overview'), /orders-create: http POST \/v1\/orders \| v2\.3\.0[\s\S]*charge-payment: grpc/);
  assert.match(s.neurolane('eco', 'check'), /No card\.json yet/);
  assert.match(s.neurolane('eco', 'export'), /1 socket\(s\), 1 plug\(s\), fingerprint/);
  assert.equal(s.neurolane('eco', 'check').trim(), 'Ecosystem is valid.');
  s.neurolane('eco', 'peer', 'add', 'payments', path.join(FIX, 'payments-service'));
  const joined = s.neurolane('eco', 'join', '--with', path.join(FIX, 'checkout-web'));
  assert.match(joined, /orders-api\s+-> payments-service\s+grpc payments\.v1\.Payments\/Charge\s+drift/);
  assert.match(joined, /checkout-web\s+-> orders-api\s+http POST \/v1\/orders\s+fits/);
  assert.match(joined, /chain: checkout-web -> orders-api\/orders-create -> charge-payment -> payments-service/);
  assert.match(s.neurolane('eco', 'connections'), /orders-api\/charge-payment -> payments-service\/charge/);
  assert.match(s.neurolane('eco', 'connection', 'charge-payment'), /verdict: drift[\s\S]*idempotency_key/);
  assert.match(s.neurolane('eco', 'impact', 'orders-create', '--with', path.join(FIX, 'checkout-web')), /upstream \(1 connection[\s\S]*downstream[\s\S]*payments-service\/charge: drift/);
  // A changed contract without a version bump is flagged.
  const f = path.join(s.dir, 'brain/ecosystem/sockets/orders-create.yaml');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('currency: string', 'currency: string\n    coupon: string'));
  assert.match(s.neurolane('eco', 'check'), /contract changed but contract\.version is still 2\.3\.0/);
});

test('eco: the brain stays small but points at edges, and lanes must review edges they touch', () => {
  const s = ecoSandbox();
  // Ignite never loads the ecosystem, only names the edges of a fired neuron.
  const fired = s.neurolane('ignite', '--text', 'change the orders checkout route', '--dry');
  assert.match(fired, /be\.orders-route[\s\S]*edges: socket orders-create \(1 known client\(s\)\)/);
  assert.doesNotMatch(fired, /cart_id/);
  // A prompt about clients gets a one-line pointer, not the ecosystem.
  const p = s.hook('prompt', { prompt: 'which clients call the orders endpoint?' });
  assert.match(p.stdout, /\[eco\] This ask may cross orders-api's edges/);
  s.git('checkout', '-q', '-b', 'feat');
  s.neurolane('lane', 'open', '--ask', 'change order creation');
  s.neurolane('update', 'be.orders-route', '--on-fire', 'now validates coupons');
  assert.match(s.neurolane('lane', 'status'), /Ecosystem entries to review \(1\): socket orders-create \(neuron be\.orders-route changed\)/);
  assert.match(s.neurolane('check'), /Ecosystem entries to review/);
  // Editing the socket's code also nudges.
  const post = s.hook('post-edit', { tool_input: { file_path: path.join(s.dir, 'src/routes/orders.ts') } });
  assert.match(post.stdout, /implements socket orders-create[\s\S]*eco impact orders-create/);
  s.neurolane('eco', 'ok', 'orders-create', '--note', 'internal validation only');
  assert.doesNotMatch(s.neurolane('lane', 'status'), /Ecosystem entries to review/);
});

test('eco: provisional sockets follow their lane, and a lane can be scoped to one connection', () => {
  const s = ecoSandbox();
  s.neurolane('eco', 'peer', 'add', 'payments', path.join(FIX, 'payments-service'));
  s.git('checkout', '-q', '-b', 'refunds');
  const opened = s.neurolane('lane', 'open', '--ask', 'add idempotency keys to charges', '--connection', 'charge-payment');
  assert.match(opened, /Scoped to connection orders-api\/charge-payment -> payments-service\/charge \(drift\)/);
  s.neurolane('eco', 'add', 'plug', 'refund-payment', '--sig', 'grpc payments.v1.Payments/Refund', '--paths', 'src/payments/**');
  const lane = parseYaml(fs.readFileSync(path.join(s.dir, 'brain/lanes/refunds.yaml'), 'utf8'));
  assert.deepEqual(lane.connections, ['orders-api/charge-payment -> payments-service/charge']);
  assert.ok(lane.edges.includes('plug/refund-payment') && lane.edges.includes('plug/charge-payment'));
  assert.match(s.neurolane('eco', 'connections'), /charge-payment -> payments-service\/charge .* \(lane refunds\)/);
  assert.match(s.neurolane('eco', 'connections'), /refund-payment -> payments-service\/refund/);
  s.neurolane('lane', 'drop', 'refunds');
  assert.ok(!fs.existsSync(path.join(s.dir, 'brain/ecosystem/plugs/refund-payment.yaml')));
  assert.ok(fs.existsSync(path.join(s.dir, 'brain/ecosystem/plugs/charge-payment.yaml')));
});

test('eco: parallel lanes on the same connection or socket see each other', async () => {
  const { relate } = await import('../engine/peers.mjs');
  const me = { snap: { removals: [], nodes: [], connections: ['a/x -> svc/s'], edges: ['socket/s'] }, relies: new Set(), changes: new Set(), files: [], text: '', topic: '' };
  const peer = (conns) => ({ name: 'p', ask: 'other', asks: [], fired: [], updates: [], links: [], nodes: [], removals: [], files: [], connections: conns, edges: ['socket/s'] });
  assert.equal(relate({ schema: {} }, me, peer(['a/x -> svc/s'])).verdict, 'OVERLAPS');
  const sibling = relate({ schema: {} }, { ...me, snap: { ...me.snap, edges: [] } }, { ...peer(['b/y -> svc/s']), edges: [] });
  assert.match(sibling.findings[0].text, /another connection of socket svc\/s/);
});

test('eco: local discovery finds other services and specs, only in the folders named', () => {
  const s = ecoSandbox();
  const code = fs.mkdtempSync(path.join(os.tmpdir(), 'neurolane-code-'));
  fs.cpSync(path.join(FIX, 'payments-service'), path.join(code, 'payments', 'brain', 'ecosystem'), { recursive: true });
  fs.mkdirSync(path.join(code, 'legacy', 'api'), { recursive: true });
  fs.writeFileSync(path.join(code, 'legacy', 'api', 'openapi.yaml'), 'openapi: 3.0.0\n');
  assert.throws(() => s.neurolane('eco', 'discover'), /Name the folders to scan/);
  const out = s.neurolane('eco', 'discover', '--local', code, '--add');
  assert.match(out, /payments-service at .*payments \(2 socket\(s\), 0 plug\(s\)\)/);
  assert.match(out, /openapi\.yaml/);
  assert.match(out, /Added 1 peer/);
  assert.match(fs.readFileSync(path.join(s.dir, 'brain/ecosystem/service.yaml'), 'utf8'), /discovery:\n  local:/);
  assert.match(s.neurolane('eco', 'join'), /orders-api\s+-> payments-service/);
});

test('eco: fixes from the first real trial (client path params, base paths, enums, optional reads, externals)', () => {
  // Client-side interpolation and full URLs normalise like server params.
  assert.equal(eco.normSig('http POST /api/advisor/signals/${id}/dismiss'), 'http POST /api/advisor/signals/{}/dismiss');
  assert.equal(eco.normSig('http GET /api/goals/$goalId/page'), 'http GET /api/goals/{}/page');
  assert.equal(eco.normSig('http GET https://api.example.com/api/users/me'), 'http GET /api/users/me');
  assert.equal(eco.normSig('http POST /auth/login', '/api'), 'http POST /api/auth/login');
  assert.equal(eco.normSig('http POST /api/auth/login', '/api'), 'http POST /api/auth/login');
  assert.deepEqual(eco.parseFieldList('type:enum(INCOME,EXPENSE)!,tags:list<string>,meta:map<string,int>'), { type: 'enum(INCOME,EXPENSE)!', tags: 'list<string>', meta: 'map<string,int>' });
  const server = { service: 'be', socket_base: '/api', ops: {}, sockets: [
    { id: 'tx', direction: 'socket', signature: 'http POST /transactions', contract: { version: '1.0.0', request: { amount: 'number!', originalAmount: 'number!', note: 'string' }, any_of: [['amount', 'originalAmount']], response: { id: 'string!' } }, limits: ['default'] },
  ], plugs: [{ id: 'db', direction: 'plug', signature: 'db mongodb expense' }] };
  server.ops.limits = { limits: { default: { rate: '300/min per user' } } };
  const web = { service: 'web', plug_base: '/api', ops: {}, sockets: [], plugs: [{ id: 'tx', direction: 'plug', signature: 'http POST /transactions', sends: { amount: 'number!' }, reads: { id: 'string!', data: 'any?' } }] };
  const app = { service: 'app', ops: {}, sockets: [], plugs: [{ id: 'tx', direction: 'plug', signature: 'http POST /api/transactions', sends: { note: 'string' } }] };
  const j = eco.join([server, web, app]);
  const v = Object.fromEntries(j.pairs.map((p) => [p.from.service, p]));
  assert.equal(v.web.verdict, 'fits');
  assert.match(v.web.problems[0].text, /optional read data is never returned/);
  assert.equal(v.app.verdict, 'drift');
  assert.match(v.app.problems[0].text, /one of amount, originalAmount/);
  assert.equal(j.dangling.length, 0);
  assert.deepEqual(j.external.map((e) => e.plug.id), ['db']);
  const limit = eco.interdeps([server, web, app], j).find((d) => d.kind === 'shared-limit');
  assert.match(limit.text, /keyed per user/);
  assert.match(eco.formatConnections(j), /external/);
});

test('eco: update and remove change only what is given, and lane drop restores them', () => {
  const s = ecoSandbox();
  s.git('checkout', '-q', '-b', 'tweak');
  s.neurolane('lane', 'open', '--ask', 'tweak the orders edges');
  s.neurolane('eco', 'update', 'orders-create', '--version', '2.4.0', '--fields', 'cart_id:string!,currency:string,coupon:string');
  const f = path.join(s.dir, 'brain/ecosystem/sockets/orders-create.yaml');
  const now = parseYaml(fs.readFileSync(f, 'utf8'));
  assert.equal(now.contract.version, '2.4.0');
  assert.deepEqual(now.contract.response, { order_id: 'string!' });
  assert.deepEqual(now.paths, ['src/routes/orders.ts']);
  s.neurolane('eco', 'remove', 'charge-payment');
  assert.ok(!fs.existsSync(path.join(s.dir, 'brain/ecosystem/plugs/charge-payment.yaml')));
  s.neurolane('lane', 'drop', 'tweak');
  assert.equal(parseYaml(fs.readFileSync(f, 'utf8')).contract.version, '2.3.0');
  assert.ok(fs.existsSync(path.join(s.dir, 'brain/ecosystem/plugs/charge-payment.yaml')));
  // A plain folder in --paths covers the files under it.
  s.neurolane('eco', 'update', 'charge-payment', '--paths', 'src/payments');
  assert.doesNotMatch(s.neurolane('eco', 'check'), /matches no file/);
});

test('eco: second-trial fixes (bump hints, type checks, IP limits, unguarded chains)', () => {
  const prev = { contract: { version: '1.0.0', request: { amount: 'number!', originalAmount: 'number!' }, response: { id: 'string!' } } };
  assert.match(eco.bumpHint(prev, { contract: { ...prev.contract, any_of: [['amount', 'originalAmount']] } }), /Compatible change: bump the minor/);
  assert.match(eco.bumpHint(prev, { contract: { ...prev.contract, request: { ...prev.contract.request, note: 'string!' } } }), /Breaking \(note is newly required\)/);
  assert.match(eco.bumpHint(prev, { contract: { ...prev.contract, response: {} } }), /response lost id/);
  assert.deepEqual(eco.badTypes({ sends: { t: 'enum(A,B', ok: 'enum(A,B)!', l: 'list<string>', m: 'map<string,int>?' } }), ['t: enum(A,B']);
  const be = { service: 'be', ops: { limits: { limits: { auth: { rate: '10/min', key: 'IP' } } } }, sockets: [{ id: 'login', direction: 'socket', signature: 'http POST /login', limits: ['auth'], calls: ['db'] }],
    plugs: [{ id: 'db', direction: 'plug', signature: 'db mongodb main' }] };
  const web = { service: 'web', ops: {}, sockets: [], plugs: [{ id: 'login', direction: 'plug', signature: 'http POST /login' }] };
  const app = { service: 'app', ops: {}, sockets: [], plugs: [{ id: 'login', direction: 'plug', signature: 'http POST /login' }] };
  const deps = eco.interdeps([be, web, app], eco.join([be, web, app]));
  assert.match(deps.find((d) => d.kind === 'shared-limit').text, /keyed per IP/);
  assert.match(deps.find((d) => d.kind === 'chain').text, /nothing bounds how long the caller waits/);
});

// Small cards for registry and cascade tests: sockets "sig" and plugs "sig" by id.
const card = (service, { sockets = {}, plugs = {}, tier } = {}) => ({
  format: 'neurolane-eco/v1', service, tier, ops: {},
  sockets: Object.entries(sockets).map(([id, o]) => ({ id, direction: 'socket', ...(typeof o === 'string' ? { signature: o } : o) })),
  plugs: Object.entries(plugs).map(([id, o]) => ({ id, direction: 'plug', ...(typeof o === 'string' ? { signature: o } : o) })),
});

test('eco registry: publish dedupes, notifies only affected clients, shows in-flight lanes and neighbourhoods', () => {
  const s = ecoSandbox();
  const reg = fs.mkdtempSync(path.join(os.tmpdir(), 'eco-reg-'));
  for (const n of ['payments-service', 'checkout-web']) {
    const c = eco.loadCard(path.join(FIX, n));
    const { source, peers, ...rest } = c;
    fs.mkdirSync(path.join(reg, 'cards'), { recursive: true });
    fs.writeFileSync(path.join(reg, 'cards', `${n}.json`), JSON.stringify({ ...rest, fingerprint: eco.fingerprint(c) }));
  }
  reg_.buildRegistryIndex(reg);
  // Outside a lane, publish writes the running card; a second publish with no change writes nothing.
  assert.match(s.neurolane('eco', 'publish', '--registry', reg, '--main'), /Published .*orders-api\.json/);
  assert.match(s.neurolane('eco', 'publish', '--registry', reg, '--main'), /Unchanged \(same fingerprint\)/);
  const idx = JSON.parse(fs.readFileSync(path.join(reg, 'index.json'), 'utf8'));
  assert.deepEqual(idx.signatures['http POST /v1/orders'].sockets, ['orders-api/orders-create@2.3.0']);
  assert.ok(!JSON.stringify(idx).includes('cart_id'), 'the index points at cards and copies no contract');
  // Neighbourhood comes from the index: both are one hop away.
  assert.match(s.neurolane('eco', 'neighbourhood', '--registry', reg), /hop 1: checkout-web, payments-service/);
  assert.match(s.neurolane('eco', 'join', '--registry', reg, '--hops', '1'), /3 services joined/);
  // A breaking version bump notifies the client whose connection changed, and only it.
  s.neurolane('eco', 'update', 'orders-create', '--version', '3.0.0');
  assert.match(s.neurolane('eco', 'publish', '--registry', reg, '--main'), /Notified 1 client\(s\):\n  - checkout-web\/place-order -> orders-api\/orders-create: fits -> version-gap, version 2.3.0 -> 3.0.0/);
  assert.deepEqual(fs.readdirSync(path.join(reg, 'notices')), ['checkout-web.jsonl']);
  // In flight: a payments lane that would break this service's plug shows up before it merges.
  const pay = eco.loadCard(path.join(reg, 'cards', 'payments-service.json'));
  pay.sockets = pay.sockets.map((x) => ({ ...x, contract: { ...x.contract, version: '2.0.0' } }));
  fs.mkdirSync(path.join(reg, 'inflight'));
  fs.writeFileSync(path.join(reg, 'inflight', 'payments-service__v2.json'), JSON.stringify({ service: 'payments-service', lane: 'v2', branch: 'feat/v2', card: pay }));
  assert.match(s.neurolane('eco', 'changes', '--registry', reg), /In flight[^\n]*\n  - orders-api\/charge-payment -> payments-service\/charge: lane v2 \(feat\/v2\) would make it version-gap \(now drift\), version 1.5.0 -> 2.0.0/);
  // Notices reach this service's prompt as one line, and --seen clears it.
  fs.appendFileSync(path.join(s.dir, 'brain/ecosystem/service.yaml'), `registry: ${reg}\n`);
  fs.writeFileSync(path.join(reg, 'notices', 'orders-api.jsonl'), `${JSON.stringify({ conn: 'orders-api/charge-payment -> payments-service/charge', before: 'drift', after: 'fits' })}\n`);
  assert.match(s.hook('prompt', { prompt: 'tidy the readme' }).stdout, /1 upstream change\(s\) reached this service's plugs/);
  assert.match(s.neurolane('eco', 'changes', '--seen'), /drift -> fits/);
  assert.doesNotMatch(s.hook('prompt', { prompt: 'tidy the readme' }).stdout, /upstream change/);
});

test('eco cascade: tiers, indirect chains, passthrough, diamonds, cycles and hubs', () => {
  const db = card('ledger', { tier: 'data', sockets: { write: 'http POST /ledger' } });
  const pay = card('payments', { tier: 'core', sockets: { charge: { signature: 'http POST /charge', calls: ['ledger'] } }, plugs: { ledger: 'http POST /ledger' } });
  const refunds = card('refunds', { tier: 'core', sockets: { refund: { signature: 'http POST /refund', calls: ['ledger'] } }, plugs: { ledger: { signature: 'http POST /ledger', passthrough: true } } });
  const orders = card('orders', { tier: 'core', sockets: { create: { signature: 'http POST /orders', calls: ['charge', 'refund'] } }, plugs: { charge: 'http POST /charge', refund: 'http POST /refund' } });
  const web = card('web', { tier: 'edge', plugs: { order: 'http POST /orders' } });
  const r = reg_.cascade([db, pay, refunds, orders, web], 'ledger', 'write', { decay: 0.5, threshold: 0.1 });
  const at = Object.fromEntries(r.affected.map((a) => [a.key, a]));
  assert.equal(at['payments/charge'].charge, 0.5);
  assert.equal(at['refunds/refund'].charge, 1, 'passthrough carries the change at full strength');
  assert.equal(at['orders/create'].charge, 0.5, 'the strongest route wins');
  assert.equal(at['orders/create'].routes, 2, 'a diamond: reached through payments and refunds');
  assert.equal(at.web.charge, 0.5);
  const out = reg_.formatCascade(r);
  assert.match(out, /tier core: refunds\/refund 1\.00 hop 1/);
  assert.match(out, /Diamonds: orders\/create \(2 routes\)/);
  // The threshold stops weak signals; latency stops at async hops.
  assert.ok(!reg_.cascade([db, pay, refunds, orders, web], 'ledger', 'write', { threshold: 0.6 }).affected.some((a) => a.key === 'web'));
  const bus = card('bus', { sockets: { ev: 'event kafka x' } });
  const prod = card('prod', { sockets: { api: { signature: 'http GET /p', calls: ['emit'] } }, plugs: { emit: 'event kafka x' } });
  assert.equal(reg_.cascade([bus, prod], 'bus', 'ev', { kind: 'latency' }).affected.length, 0);
  // A cycle is reported and not followed twice.
  const a = card('a', { sockets: { s: { signature: 'http GET /a', calls: ['b'] } }, plugs: { b: 'http GET /b' } });
  const b = card('b', { sockets: { s: { signature: 'http GET /b', calls: ['a'] } }, plugs: { a: 'http GET /a' } });
  assert.match(reg_.formatCascade(reg_.cascade([a, b], 'a', 's', { threshold: 0.01 })), /Cycle: .*a\/s.*b\/s|Cycle: .*b\/s.*a\/s/);
  // A hub with many callers is summarised.
  const hub = card('hub', { sockets: { s: 'http GET /hub' } });
  const many = Array.from({ length: 14 }, (_, i) => card(`c${String(i).padStart(2, '0')}`, { plugs: { h: 'http GET /hub' } }));
  assert.match(reg_.formatCascade(reg_.cascade([hub, ...many], 'hub', 's')), /\+9 more \(hub: summarised\)/);
});

test('eco: observed traffic vs declared, and plugs inherit contracts instead of copying them', () => {
  const cards = fixtureCards('orders-api', 'payments-service', 'checkout-web', 'partner-gateway');
  const obs = [
    { client: 'checkout-web', server: 'orders-api', method: 'POST', path: '/v1/orders', count: 40 },
    { client: 'checkout-web', server: 'orders-api', method: 'GET', path: '/v1/orders/123', count: 3 },
    { client: 'mobile', server: 'orders-api', method: 'POST', path: '/v1/orders', count: 5 },
  ];
  const r = reg_.observed(cards, obs);
  assert.equal(r.matched, 1);
  assert.match(r.seenUndeclared[0].why, /orders-api declares no socket for GET \/v1\/orders\/123/);
  assert.match(r.unknown[0].why, /caller mobile has no card/);
  assert.deepEqual(r.declaredUnseen, ['partner-gateway/forward-order -> orders-api/orders-create']);
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'obs-')), 'traffic.txt');
  fs.writeFileSync(f, '# client server method path count\ncheckout-web orders-api POST /v1/orders 40\n');
  assert.deepEqual(reg_.readObserved(f), [obs[0]]);
  // A plug that restates the whole contract is flagged; one with no fields inherits it.
  const prov = card('p', { sockets: { s: { signature: 'http POST /x', contract: { version: '1.0.0', request: { a: 'string!', b: 'int', c: 'string' }, response: { id: 'string!' } } } } });
  const copy = card('c', { plugs: { x: { signature: 'http POST /x', sends: { a: 'string!', b: 'int', c: 'string' } } } });
  const lean = card('l', { plugs: { x: 'http POST /x' } });
  assert.match(eco.redundantCopies(copy, eco.join([copy, prov]))[0], /sends copy p\/s's whole contract/);
  assert.deepEqual(eco.redundantCopies(lean, eco.join([lean, prov])), []);
  assert.equal(eco.join([lean, prov]).pairs[0].verdict, 'fits');
  assert.match(eco.contractFor(lean, eco.join([lean, prov]), 'x'), /provider contract \(owned by p\)[\s\S]*a: "string!"[\s\S]*sends all of it \(inherits\)/);
});

// A git repo holding a fixture service's ecosystem (or none), standing in for another team's repo.
function peerRepo(fixture) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eco-peer-'));
  const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' }).toString().trim();
  git('init', '-q', '-b', 'main'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
  if (fixture) fs.cpSync(path.join(FIX, fixture), path.join(dir, 'brain', 'ecosystem'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'README.md'), 'x\n');
  git('add', '-A'); git('commit', '-qm', 'init');
  return { dir, git, url: `file://${dir}` };
}

test('eco links: peers are stored as links, fetched on demand by commit, pinned, mapped when missing', () => {
  process.env.NEUROLANE_CACHE = fs.mkdtempSync(path.join(os.tmpdir(), 'eco-cache-'));
  const s = ecoSandbox();
  const pay = peerRepo('payments-service');
  assert.match(s.neurolane('eco', 'peer', 'add', 'payments', pay.url), /pinned at [0-9a-f]{7} \(payments-service: 2 socket\(s\), 0 plug\(s\)\)\. Only the link is stored/);
  const peers = fs.readFileSync(path.join(s.dir, 'brain/ecosystem/peers.yaml'), 'utf8');
  assert.match(peers, /repo: "?file:/);
  assert.ok(!peers.includes('idempotency_key'), 'no contract is copied into this repo');
  assert.match(s.neurolane('eco', 'join'), /orders-api +-> payments-service .*drift/);
  // Pinned: a new commit upstream changes nothing until the pin moves.
  const f = path.join(pay.dir, 'brain/ecosystem/sockets/charge.yaml');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('version: 1.5.0', 'version: 2.0.0'));
  pay.git('commit', '-qam', 'v2');
  assert.match(s.neurolane('eco', 'join'), /payments-service .*drift/);
  assert.match(s.neurolane('eco', 'peers', 'update'), /payments: [0-9a-f]{7} -> [0-9a-f]{7}/);
  assert.match(s.neurolane('eco', 'join'), /payments-service .*version-gap/);
  // Offline: the pinned commit is in the cache, so a join works without the remote.
  fs.renameSync(pay.dir, `${pay.dir}-gone`);
  assert.match(s.neurolane('eco', 'join'), /payments-service .*version-gap/);
  // A repo with no ecosystem is unmapped; an inferred map lives in the cache, not in that repo.
  const web = peerRepo(null);
  assert.match(s.neurolane('eco', 'peer', 'add', 'web', `${web.url}#main`), /unmapped/);
  const out = s.neurolane('eco', 'peer', 'map', 'web', '--service', 'checkout-web');
  const dir = out.match(/Inferred map for web at (\S+)/)[1];
  assert.ok(dir.startsWith(process.env.NEUROLANE_CACHE));
  execFileSync('node', ['brain/neurolane.mjs', 'eco', 'add', 'plug', 'place-order', '--sig', 'http POST /v1/orders', '--expects', '^2.0'], { cwd: s.dir, env: { ...process.env, NEUROLANE_ECO_DIR: dir } });
  assert.ok(!fs.existsSync(path.join(web.dir, 'brain')));
  assert.match(s.neurolane('eco', 'join'), /checkout-web \(inferred map\)[\s\S]*checkout-web +-> orders-api .*fits/);
  assert.match(s.neurolane('eco', 'peers'), /web: inferred/);
  // Who calls me: peers and traffic confirm known_clients, or flag it.
  const obsFile = path.join(s.dir, 'traffic.txt');
  fs.writeFileSync(obsFile, 'checkout-web orders-api POST /v1/orders 9\nmobile orders-api POST /v1/orders 2\n');
  const deps = s.neurolane('eco', 'dependents', 'orders-create', '--observed', obsFile);
  assert.match(deps, /checkout-web\/place-order \(inferred map\)/);
  assert.match(deps, /mobile: seen in traffic, declares no plug/);
  assert.match(deps, /known_clients is missing: mobile/);
  assert.match(deps, /search other repos' code for "\/v1\/orders"/);
  delete process.env.NEUROLANE_CACHE;
});

test('eco registry as a phonebook: a pushed service is published as a link, read from its repo', () => {
  process.env.NEUROLANE_CACHE = fs.mkdtempSync(path.join(os.tmpdir(), 'eco-cache-'));
  const s = ecoSandbox();
  const origin = fs.mkdtempSync(path.join(os.tmpdir(), 'eco-origin-'));
  execFileSync('git', ['init', '-q', '--bare', origin]);
  s.git('remote', 'add', 'origin', `file://${origin}`);
  s.neurolane('eco', 'export');
  s.git('add', '-A'); s.git('commit', '-qm', 'export'); s.git('push', '-q', 'origin', 'main');
  s.git('fetch', '-q', 'origin');
  const reg = fs.mkdtempSync(path.join(os.tmpdir(), 'eco-reg-'));
  assert.match(s.neurolane('eco', 'publish', '--registry', reg, '--main'), /\(link and commit only; the card is read from the repo\)/);
  const entry = JSON.parse(fs.readFileSync(path.join(reg, 'links', 'orders-api.json'), 'utf8'));
  assert.equal(entry.repo, `file://${origin}`);
  assert.ok(!JSON.stringify(entry).includes('cart_id'));
  assert.ok(!fs.existsSync(path.join(reg, 'cards')));
  const idx = JSON.parse(fs.readFileSync(path.join(reg, 'index.json'), 'utf8'));
  assert.equal(idx.services['orders-api'].stored, 'link');
  assert.deepEqual(idx.signatures['http POST /v1/orders'].sockets, ['orders-api/orders-create@2.3.0']);
  // An uncommitted change is published as a copy, and says why.
  s.neurolane('eco', 'update', 'orders-create', '--version', '2.4.0');
  assert.match(s.neurolane('eco', 'publish', '--registry', reg, '--main'), /Stored a copy of the card because brain\/ecosystem has uncommitted changes/);
  delete process.env.NEUROLANE_CACHE;
});

test('ignition: rare words outrank common ones, rules get their own slots, bug asks pin the bug rule', () => {
  const s = sandbox(); seed(s);
  // Ten notes share the common word "order"; one note is about the rare word "chargeback".
  for (let i = 0; i < 10; i++) s.neurolane('add', `be.order-${i}`, '--kind', 'impl-be', '--parent', 'domain.accounts', '--title', `Order ${i}`, '--summary', `Order view ${i} `.repeat(12), '--terms', 'order');
  s.neurolane('add', 'be.chargeback', '--kind', 'impl-be', '--parent', 'domain.accounts', '--title', 'Chargebacks', '--summary', 'Disputed card payments', '--terms', 'chargeback');
  s.neurolane('add', 'concept.fix-has-test', '--kind', 'concept', '--parent', 'vision', '--title', 'Fixed bugs have tests', '--summary', 'Log every fixed bug and name it in a test', '--terms', 'regression test');
  const f = path.join(s.dir, 'brain', 'nodes', 'concept.fix-has-test.md');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/^kind: concept$/m, 'kind: concept\npin_on: [bugfix]'));
  s.neurolane('build');
  const out = s.neurolane('ignite', '--text', 'which order status does a chargeback set', '--dry');
  const order = [...out.matchAll(/^- (\S+) /gm)].map((m) => m[1]);
  assert.equal(order[0], 'be.chargeback', 'the rare match leads');
  assert.ok(order.length > 2, 'notes past the budget are skipped, not the end of the list');
  const bug = s.neurolane('ignite', '--text', 'GH-12: the export button does nothing', '--dry');
  assert.match(bug, /concept\.fix-has-test .*pinned to bugfix asks/);
  assert.doesNotMatch(s.neurolane('ignite', '--text', 'add an export button', '--dry'), /fix-has-test/);
});

// Forget which notes the agent was shown, as if they came from an older session.
const forget = (s) => {
  const f = path.join(s.dir, 'brain', '.state', 'activation.json');
  const st = JSON.parse(fs.readFileSync(f, 'utf8')); delete st.shown; fs.writeFileSync(f, JSON.stringify(st));
};

test('stop hook: before finishing, the agent gets the rules for what it changed, once', () => {
  const s = sandbox(); seed(s);
  s.neurolane('add', 'concept.fix-has-test', '--kind', 'concept', '--parent', 'vision', '--title', 'Fixed bugs have tests', '--summary', 'Log every fixed bug and name it in a test', '--terms', 'regression test');
  const f = path.join(s.dir, 'brain', 'nodes', 'concept.fix-has-test.md');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/^kind: concept$/m, 'kind: concept\npin_on: [bugfix]'));
  s.neurolane('build');
  fs.writeFileSync(path.join(s.dir, 'x.txt'), 'x'); s.git('add', '-A'); s.git('commit', '-qm', 'init');
  assert.equal(s.hook('stop', {}).stdout, '', 'no lane, nothing to check');
  s.neurolane('lane', 'open', '--ask', 'Fix bug GH-7: signup validation rejects plus signs');
  const file = path.join(s.dir, 'src/server/validators/signup.ts');
  fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, 'x');
  s.hook('post-edit', { tool_input: { file_path: file } });
  const first = JSON.parse(s.hook('stop', {}).stdout);
  assert.equal(first.decision, 'block');
  assert.match(first.reason, /concept\.fix-has-test/, 'the rule pinned to bug asks, never shown (no prompt hook ran)');
  assert.doesNotMatch(first.reason, /concept\.validation/, 'the edit already showed this one');
  assert.equal(s.hook('stop', {}).stdout, '', 'asked once per set of changed files');
  forget(s);
  const more = path.join(s.dir, 'src/server/validators/email.ts');
  fs.writeFileSync(more, 'x'); s.hook('post-edit', { tool_input: { file_path: more } });
  forget(s);
  const out = JSON.parse(s.hook('stop', {}).stdout);
  assert.doesNotMatch(out.reason, /concept\.validation/, 'a rule only linked to the area is shown while writing, not at the end');
  assert.match(out.reason, /concept\.fix-has-test/);
  assert.equal(s.hook('stop', { stop_hook_active: true }).stdout, '');
});

test('hooks treat a project opened through a symlink as the same project', () => {
  const s = sandbox(); seed(s);
  const link = `${s.dir}-link`;
  fs.symlinkSync(fs.realpathSync(s.dir), link);
  const hook = (name, file) => spawnSync('node', [path.join(link, 'brain/neurolane.mjs'), 'hook', name, '--brain', path.join(link, 'brain')], { cwd: link, input: JSON.stringify({ tool_input: { file_path: file } }), encoding: 'utf8' });
  const file = path.join(fs.realpathSync(s.dir), 'src/server/validators/signup.ts');
  assert.equal(hook('pre-edit', file).status, 2, 'no request and no lane: still blocked');
  s.neurolane('lane', 'open', '--ask', 'stricter signup');
  assert.match(hook('post-edit', file).stdout, /be\.signup-validator/);
  fs.rmSync(link);
});

test('the first edit opens a lane from the request; auto_open: false keeps the block', () => {
  const s = sandbox(); seed(s);
  const edit = { tool_input: { file_path: path.join(s.dir, 'src/server/validators/signup.ts') } };
  s.hook('prompt', { prompt: 'make signup validation stricter' });
  assert.equal(s.hook('pre-edit', { tool_input: { file_path: path.join(s.dir, 'brain/nodes/x.md') } }).status, 0);
  assert.throws(() => s.neurolane('lane', 'remove', 'be.signup-validator', '--reason', 'x'), 'a brain edit opens no lane');
  assert.equal(s.hook('pre-edit', edit).status, 0);
  assert.match(s.neurolane('lane', 'status'), /make signup validation stricter/);

  const t = sandbox(); seed(t);
  const schema = path.join(t.dir, 'brain/schema.yaml');
  fs.writeFileSync(schema, fs.readFileSync(schema, 'utf8').replace('auto_open: true', 'auto_open: false'));
  t.hook('prompt', { prompt: 'make signup validation stricter' });
  assert.equal(t.hook('pre-edit', { tool_input: { file_path: path.join(t.dir, 'src/server/validators/signup.ts') } }).status, 2);
});

test('stop hook sees shell edits, in the repo and in a submodule, but not older changes', () => {
  const s = sandbox(); seed(s);
  s.neurolane('add', 'concept.fix-has-test', '--kind', 'concept', '--parent', 'vision', '--title', 'Fixed bugs have tests', '--summary', 'Log every fixed bug and name it in a test');
  const f = path.join(s.dir, 'brain', 'nodes', 'concept.fix-has-test.md');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/^kind: concept$/m, 'kind: concept\npin_on: [bugfix]'));
  s.neurolane('build');
  const sub = path.join(s.dir, 'api');
  fs.mkdirSync(sub); spawnSync('git', ['init', '-q'], { cwd: sub });
  fs.writeFileSync(path.join(s.dir, '.gitmodules'), '[submodule "api"]\n\tpath = api\n\turl = ./api\n');
  const old = path.join(s.dir, 'old.ts');
  fs.writeFileSync(old, 'x'); fs.utimesSync(old, new Date(2020, 1, 1), new Date(2020, 1, 1));
  s.hook('prompt', { prompt: 'Fix bug GH-7: signup rejects plus signs' });
  assert.equal(s.hook('stop', {}).stdout, '', 'nothing changed since the request');
  fs.writeFileSync(path.join(sub, 'a.ts'), 'changed by a script');
  assert.equal(s.hook('stop', {}).stdout, '', 'the request already showed the pinned rule');
  forget(s);
  fs.writeFileSync(path.join(sub, 'b.ts'), 'another script edit');
  const out = JSON.parse(s.hook('stop', {}).stdout);
  assert.match(out.reason, /concept\.fix-has-test/);
  const lane = s.neurolane('lane', 'status');
  assert.match(lane, /api\/a\.ts/);
  assert.doesNotMatch(lane, /old\.ts/);
  assert.equal(s.hook('stop', {}).stdout, '', 'asked once');
});

test('ignition: different words with one stem count for less, and a note\'s own text counts', () => {
  const s = sandbox(); seed(s);
  const add = (id, title, summary, terms) => s.neurolane('add', id, '--kind', 'impl-be', '--parent', 'story.signup', '--title', title, '--summary', summary, '--terms', terms);
  add('be.growth', 'Growth maths', 'Future value of savings', 'projection');
  add('be.releases', 'Release notes', 'How a project ships its releases', 'project');
  add('be.exports', 'Exports', 'Writes the quarterly ledger to a spreadsheet for the accountant', 'csv');
  const order = (text) => [...s.neurolane('ignite', '--text', text, '--dry').matchAll(/^- (\S+) /gm)].map((m) => m[1]);
  const a = order('how does this project release');
  assert.ok(a.indexOf('be.releases') >= 0 && (a.indexOf('be.growth') < 0 || a.indexOf('be.releases') < a.indexOf('be.growth')));
  assert.ok(order('the accountant wants the quarterly ledger').includes('be.exports'), 'no listed term matches, its text does');
});

test('a rule fires on what the new code uses, after an edit and at the finish check', () => {
  const s = sandbox(); seed(s);
  s.neurolane('add', 'concept.no-fab', '--kind', 'concept', '--parent', 'vision', '--title', 'No floating buttons', '--summary', 'Create from the header, never a floating button', '--symbols', 'FloatingActionButton');
  s.git('add', '-A'); s.git('commit', '-qm', 'init');
  const ask = { prompt: 'people scroll too far to reach it' };
  assert.doesNotMatch(s.hook('prompt', ask).stdout, /concept\.no-fab/, 'the request does not mention it');
  const file = path.join(s.dir, 'lib/list.dart');
  const post = (code) => s.hook('post-edit', { tool_input: { file_path: file, new_string: code } }).stdout;
  assert.doesNotMatch(post('Text("x")'), /concept\.no-fab/);
  assert.match(post('FloatingActionButton(onPressed: add)'), /concept\.no-fab/);

  const t = sandbox(); seed(t);
  t.neurolane('add', 'concept.no-fab', '--kind', 'concept', '--parent', 'vision', '--title', 'No floating buttons', '--summary', 'Create from the header, never a floating button', '--symbols', 'FloatingActionButton');
  t.git('add', '-A'); t.git('commit', '-qm', 'init');
  t.hook('prompt', ask);
  fs.mkdirSync(path.join(t.dir, 'lib')); fs.writeFileSync(path.join(t.dir, 'lib/list.dart'), 'FloatingActionButton(onPressed: add)'); // a shell edit
  assert.match(JSON.parse(t.hook('stop', {}).stdout).reason, /concept\.no-fab/);
});

test('post-bash hook fires the rules for code a command wrote, once', () => {
  const s = sandbox(); seed(s);
  s.neurolane('add', 'concept.no-fab', '--kind', 'concept', '--parent', 'vision', '--title', 'No floating buttons', '--summary', 'Create from the header, never a floating button', '--symbols', 'FloatingActionButton');
  s.git('add', '-A'); s.git('commit', '-qm', 'init');
  assert.equal(s.hook('post-bash', {}).stdout, '', 'no request yet');
  s.hook('prompt', { prompt: 'people scroll too far to reach it' });
  assert.equal(s.hook('post-bash', {}).stdout, '', 'the command changed nothing');
  // A real command takes longer than the filesystem's clock tick; without a pause the file's
  // mtime can land just before the previous hook's timestamp and the test flakes.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30);
  fs.mkdirSync(path.join(s.dir, 'lib')); fs.writeFileSync(path.join(s.dir, 'lib/list.dart'), 'FloatingActionButton(onPressed: add)');
  const out = s.hook('post-bash', {}).stdout;
  assert.match(out, /lib\/list\.dart/);
  assert.match(out, /concept\.no-fab/);
  assert.match(s.neurolane('lane', 'status'), /lib\/list\.dart/, 'the lane opened and records the file');
  assert.equal(s.hook('post-bash', {}).stdout, '', 'the next command changed nothing new');
  assert.equal(s.hook('stop', {}).stdout, '', 'the rule was shown, so finishing costs no extra turn');
});

test('each session has its own memory: what one agent saw is not "shown" to the next', () => {
  const s = sandbox(); seed(s);
  s.neurolane('add', 'concept.no-fab', '--kind', 'concept', '--parent', 'vision', '--title', 'No floating buttons', '--summary', 'Never a floating button', '--symbols', 'FloatingActionButton');
  s.git('add', '-A'); s.git('commit', '-qm', 'init');
  const go = (session_id, name) => {
    const first = s.hook('prompt', { prompt: 'signup validation', session_id }).stdout;
    fs.mkdirSync(path.join(s.dir, 'lib'), { recursive: true }); fs.writeFileSync(path.join(s.dir, 'lib', name), 'FloatingActionButton()');
    return { first, post: s.hook('post-bash', { tool_input: { command: 'cat > x' }, session_id }).stdout, stop: s.hook('stop', { session_id }).stdout };
  };
  for (const [id, f] of [['a', 'a.dart'], ['b', 'b.dart']]) {
    const r = go(id, f);
    assert.doesNotMatch(r.first, /Still active from earlier turns/, id);
    assert.match(r.post, /concept\.no-fab \(concept\)/, `${id}: shown right after the write`);
    assert.doesNotMatch(r.stop, /concept\.no-fab/, `${id}: not repeated at the end`);
  }
});

test('finish check: a rule with must_change speaks up until that file is changed', () => {
  const s = sandbox(); seed(s);
  s.neurolane('add', 'concept.fix-has-test', '--kind', 'concept', '--parent', 'vision', '--title', 'Fixed bugs are logged', '--summary', 'Log every fixed bug');
  const f = path.join(s.dir, 'brain', 'nodes', 'concept.fix-has-test.md');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/^kind: concept$/m, 'kind: concept\npin_on: [bugfix]\nmust_change: ["**/fixed-bugs.txt"]'));
  s.neurolane('build'); s.git('add', '-A'); s.git('commit', '-qm', 'init');
  const run = (session_id, log) => {
    assert.match(s.hook('prompt', { prompt: 'Fix bug GH-7: signup rejects plus signs', session_id }).stdout, /concept\.fix-has-test/);
    fs.writeFileSync(path.join(s.dir, 'a.ts'), session_id);
    if (log) { fs.mkdirSync(path.join(s.dir, 'qa'), { recursive: true }); fs.writeFileSync(path.join(s.dir, 'qa/fixed-bugs.txt'), 'GH-7'); }
    s.hook('post-bash', { tool_input: {}, session_id });
    return s.hook('stop', { session_id }).stdout;
  };
  assert.match(run('x', false), /not changed yet: \*\*\/fixed-bugs\.txt/);
  assert.doesNotMatch(run('y', true), /concept\.fix-has-test/);
});

test('a new file no neuron covers joins the neuron that owns the rest of the change; dropping the lane undoes it', () => {
  const s = sandbox(); seed(s);
  const v = 'src/server/validators'; fs.mkdirSync(path.join(s.dir, v), { recursive: true }); fs.writeFileSync(path.join(s.dir, v, 'signup.ts'), 'a');
  s.git('add', '-A'); s.git('commit', '-qm', 'init');
  s.hook('prompt', { prompt: 'make signup validation stricter', session_id: 'a' });
  fs.writeFileSync(path.join(s.dir, v, 'signup.ts'), 'b'); fs.mkdirSync(path.join(s.dir, 'src/shared')); fs.writeFileSync(path.join(s.dir, 'src/shared/rules.ts'), 'c');
  s.hook('post-bash', { tool_input: {}, session_id: 'a' }); s.hook('stop', { session_id: 'a' });
  assert.match(s.read('be.signup-validator'), /src\/shared\/rules\.ts/);
  s.neurolane('lane', 'drop');
  assert.doesNotMatch(s.read('be.signup-validator'), /src\/shared\/rules\.ts/);
});

test('install over an older version keeps every neurolane hook and the project\'s own', () => {
  const s = sandbox(); seed(s);
  const file = path.join(s.dir, '.claude/settings.json');
  const old = (cmd) => ({ type: 'command', command: `node "$CLAUDE_PROJECT_DIR/brain/neurolane.mjs" hook ${cmd}` });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ model: 'x', hooks: { PostToolUse: [{ matcher: 'Edit|Write', hooks: [old('post-edit'), { type: 'command', command: 'npm run lint' }] }], Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] } }));
  s.neurolane('install'); s.neurolane('install');
  const cur = JSON.parse(fs.readFileSync(file, 'utf8')), all = JSON.stringify(cur);
  for (const h of ['session', 'prompt', 'subagent', 'pre-search', 'pre-edit', 'post-edit', 'post-bash', 'stop']) assert.equal(all.split(`hook ${h} `).length - 1, 1, `one ${h} hook`);
  assert.match(all, /npm run lint/); assert.match(all, /say done/); assert.equal(cur.model, 'x');
});

test('bugfix asks are recognised by what is asked, not by the adjective "fixed"', async () => {
  const { askIntents } = await import('../engine/ignite.mjs');
  const { DEFAULT_SCHEMA } = await import('../engine/store.mjs');
  const bug = (t) => askIntents(DEFAULT_SCHEMA.ignition, t).includes('bugfix');
  for (const t of ['Fix the login redirect', 'GH-12: totals are off', 'checkout crashes on empty carts', 'was this fixed in the last release?', 'Find the regression in search']) assert.ok(bug(t), t);
  for (const t of ['Show fixed-price plans first', 'Fixed deposits should list their maturity date', 'use a fixed width font', 'add a prefix to ids']) assert.ok(!bug(t), t);
});

// ---------- ask, code index, code-anchored facts ----------
function seedCode(s) {
  seed(s);
  fs.mkdirSync(path.join(s.dir, 'src/server/validators'), { recursive: true });
  fs.writeFileSync(path.join(s.dir, 'src/server/validators/signup.ts'), [
    '// Signup checks run on the server before an account is created.',
    'import { isEmail } from "./email";',
    '',
    '// Rejects a signup whose email is malformed or whose password is shorter than 12 characters.',
    'export function validateSignup(input) {',
    '  if (!isEmail(input.email)) throw new Error("email");',
    '  return checkPassword(input.password);',
    '}',
    '',
    '// Password length rule shared with password reset.',
    'export const checkPassword = (pw) => pw.length >= 12;',
    '',
  ].join('\n'));
}

test('the code index finds definitions, their lines, comments and calls in several languages', async () => {
  const { scanText } = await import('../engine/codeindex.mjs');
  const ts = scanText('// Adds two.\nexport function add(a, b) {\n  return sum(a, b);\n}\n\nclass Cart {\n  total(items) {\n    return items.length;\n  }\n}\n', 'src/a.ts');
  const add = ts.find((x) => x.name === 'add');
  assert.deepEqual([add.line, add.end, add.doc, add.calls], [2, 4, 'Adds two.', ['sum']]);
  assert.ok(ts.find((x) => x.name === 'Cart' && x.kind === 'class'));
  assert.ok(ts.find((x) => x.name === 'total' && x.kind === 'method' && x.line === 7));
  assert.ok(ts.find((x) => x.kind === 'file' && x.name === 'a.ts'));
  const java = scanText('@RestController\npublic class OrderController {\n  /** Places an order. */\n  @PostMapping("/orders")\n  public ResponseEntity<Order> place(@RequestBody Order o) {\n    return service.place(o);\n  }\n}\n', 'src/OrderController.java');
  assert.ok(java.find((x) => x.name === 'OrderController' && x.kind === 'class'));
  const place = java.find((x) => x.name === 'place');
  assert.equal(place.line, 5); assert.equal(place.doc, 'Places an order.');
  assert.ok(java.find((x) => x.kind === 'route' && x.name === 'POST /orders'));
  const py = scanText('def load(path):\n    """Read it."""\n    return open(path)\n\nx = 1\n', 'tools/io.py');
  assert.deepEqual(py.filter((x) => x.kind !== 'file').map((x) => [x.name, x.line, x.end]), [['load', 1, 3]]);
  const go = scanText('// Run starts it.\nfunc (s *Server) Run(ctx context.Context) error {\n\treturn nil\n}\n', 'cmd/main.go');
  assert.equal(go.find((x) => x.name === 'Run').doc, 'Run starts it.');
});

test('ask answers a where-question in one call with the owning neuron and file:line', () => {
  const s = sandbox(); seedCode(s);
  const out = s.neurolane('ask', 'where is the password length rule for signup checked?');
  assert.match(out, /\[where\]/);
  assert.match(out, /^1 be\.signup-validator/m);
  assert.match(out, /at {3}src\/server\/validators\/signup\.ts:11 checkPassword\(\)/);
  assert.match(out, /open src\/server\/validators\/signup\.ts:\d+-\d+/);
  assert.equal(s.git('status', '--porcelain', '--', 'brain/.index'), '', 'the code index ignores itself');
  const json = JSON.parse(s.neurolane('ask', 'what does validateSignup call', '--json'));
  assert.equal(json.answers[0].id, 'be.signup-validator');
  assert.equal(json.answers[0].code[0].name, 'validateSignup');
  assert.match(s.neurolane('ask', 'what depends on the signup validator'), /\[impact\][\s\S]*link (implements ->|<- about)/);
  assert.match(s.neurolane('ask', 'zebra quantum teleport'), /No neuron or code matched|low confidence/);
  // Words that are also object keys in JavaScript are ordinary words.
  fs.writeFileSync(path.join(s.dir, 'src/server/validators/form.ts'), 'class Form {\n  constructor() {\n    this.hasOwnProperty = 1;\n  }\n  toString() { return "__proto__"; }\n}\n');
  assert.match(s.neurolane('ask', 'where is the form constructor'), /at {3}src\/server\/validators\/form\.ts:\d+ (constructor\(\)|Form \(class\))/);
  // search shares the ranking and names the best code line
  assert.match(s.neurolane('search', 'password', 'length'), /be\.signup-validator[\s\S]*at src\/server\/validators\/signup\.ts:11 checkPassword/);
  // the prompt hook's full notes point at the lines too
  assert.match(s.neurolane('ignite', '--text', 'change the password length rule on signup validation', '--dry'), /at: src\/server\/validators\/signup\.ts:11 checkPassword/);
});

test('a fact anchored to code is flagged when that code changes, and refresh re-stamps it', () => {
  const s = sandbox(); seedCode(s);
  const added = s.neurolane('fact', 'be.signup-validator', 'passwords need 12 or more characters @checkPassword');
  assert.match(added, /@checkPassword#v3\.[0-9a-f]{8}/);
  assert.match(s.read('be.signup-validator'), /facts:\s+(- |\[)"?passwords need 12 or more characters @checkPassword#v3\.[0-9a-f]{8}/);
  assert.doesNotMatch(s.neurolane('ask', 'how long must passwords be'), /code changed since/);
  const f = path.join(s.dir, 'src/server/validators/signup.ts');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('>= 12', '>= 8'));
  assert.match(s.neurolane('ask', 'how long must passwords be'), /fact passwords need 12 or more characters @checkPassword\s+\(code changed since this was written: checkPassword changed at src\/server\/validators\/signup\.ts:11 \(no longer in the code: 12\)\)/);
  assert.match(s.neurolane('check'), /be\.signup-validator: fact "passwords need 12 or more characters @?checkPassword" may be out of date/);
  assert.match(s.neurolane('fact', 'be.signup-validator', '--list'), /STALE: checkPassword changed/);
  s.neurolane('lane', 'open', '--ask', 'shorter passwords');
  const r = s.hook('post-edit', { tool_name: 'Edit', tool_input: { file_path: f, new_string: '>= 8' } });
  assert.match(r.stdout, /Facts about code you just changed no longer match it/);
  s.neurolane('fact', 'be.signup-validator', '--refresh');
  assert.doesNotMatch(s.neurolane('ask', 'how long must passwords be'), /code changed since/);
  assert.match(s.neurolane('fact', 'be.signup-validator', 'renamed thing @nope'), /Not found in the code: nope/);
  assert.match(s.neurolane('fact', 'be.signup-validator', '--remove', '2'), /Removed fact 2/);
});

test('a code search for a defined name gets its exact line, once per request', () => {
  const s = sandbox(); seedCode(s);
  s.hook('prompt', { session_id: 'x', prompt: 'tidy the password code' });
  const out = s.hook('pre-search', { session_id: 'x', tool_name: 'Grep', tool_input: { pattern: 'checkPassword' } }).stdout;
  assert.match(out, /Exact lines: src\/server\/validators\/signup\.ts:11 checkPassword/);
  assert.equal(s.hook('pre-search', { session_id: 'x', tool_name: 'Grep', tool_input: { pattern: 'checkPassword' } }).stdout, '', 'not twice for one request');
});

test('definitions end where their brackets close, however long, and comments never change a hash', async () => {
  const { scanText } = await import('../engine/codeindex.mjs');
  const range = (t, f, name) => { const x = scanText(t, f).find((s) => s.name === name); return x && [x.line, x.end]; };
  assert.deepEqual(range('Future<void> save(\n  String id, {\n  int? n,\n}) async {\n  await put(id, 1);\n}\n', 'a.dart', 'save'), [1, 6]);
  assert.deepEqual(range('class A {\n  Future<Map> revise(\n    String id, {\n    double? amount,\n  }) => _goal(\n    patch(\'/goals/$id\'),\n  );\n}\n', 'b.dart', 'revise'), [2, 7]);
  assert.deepEqual(range('export function Rec({\n  lotId,\n}) {\n  const [e] = useState(false)\n  return e\n}\n', 'c.jsx', 'Rec'), [1, 6]);
  const long = `public class Big {\n${Array.from({ length: 900 }, (_, i) => `  int f${i}() { return ${i}; }`).join('\n')}\n}\n`;
  const big = scanText(long, 'Big.java').find((s) => s.name === 'Big');
  assert.equal(big.end, 902, 'no cap on long classes');
  assert.notEqual(scanText(long.replace('return 899;', 'return -1;'), 'Big.java').find((s) => s.name === 'Big').hash, big.hash, 'an edit near the end changes the hash');
  const f = 'int add(int a) {\n  return a + 1;\n}\n';
  assert.equal(scanText(f.replace('return', '// pick\n  return'), 'x.c')[1]?.hash ?? scanText(f, 'x.java').find((s) => s.name === 'add').hash, scanText(f, 'x.c')[1]?.hash ?? scanText(f, 'x.java').find((s) => s.name === 'add').hash);
  assert.equal(scanText(f.replace('return', '// pick by year\n  return'), 'x.java').find((s) => s.name === 'add').hash, scanText(f, 'x.java').find((s) => s.name === 'add').hash);
  assert.deepEqual(scanText("v = r.get('monthly')\n", 'x.py').filter((s) => s.kind === 'route'), [], 'a dict read is not a route');
  const dart = scanText('extension Responsive on BuildContext {\n  double get textScale => 1.0;\n}\nenum _Renew { ok }\nfinal themeProvider = Provider((ref) => 1);\nclass Ev {\n  const Ev._();\n  factory Ev.fromJson(Map j) => Ev._();\n}\n', 'f.dart').map((s) => s.name);
  for (const n of ['Responsive', 'textScale', '_Renew', 'themeProvider', 'Ev._', 'Ev.fromJson']) assert.ok(dart.includes(n), n);
  const java = scanText('public interface Rule {\n  ActionIntent intent();\n}\npublic class S {\n  public static final int MAX_TRIES = 3;\n  public S(Repo r) {\n    this.r = r;\n  }\n}\n', 'g.java').map((s) => `${s.kind}:${s.name}`);
  for (const n of ['method:intent', 'const:MAX_TRIES', 'constructor:S']) assert.ok(java.includes(n), n);
  assert.deepEqual(scanText('app:\n  jwt:\n    expiry-ms: 86400000\n', 'application.yml').filter((s) => s.kind === 'key').map((s) => s.name), ['app.jwt.expiry-ms']);
});

test('facts anchor to a file, a file:method or a Class.method, and a deleted anchor is said once, where it was deleted', () => {
  const s = sandbox(); seedCode(s);
  fs.writeFileSync(path.join(s.dir, 'src/server/validators/Policy.java'), 'public class Policy {\n  public int minLength() {\n    return 12;\n  }\n  public int maxLength() {\n    return 64;\n  }\n}\n');
  const add = (t) => s.neurolane('fact', 'be.signup-validator', t);
  assert.match(add('signup rules live here @src/server/validators/signup.ts.'), /@src\/server\/validators\/signup\.ts#v3\.[0-9a-f]{8}\./);
  assert.match(add('minimum is 12 @src/server/validators/Policy.java:minLength'), /Policy\.java:minLength#v3\.[0-9a-f]{8}/);
  assert.match(add('maximum is 64 @Policy.maxLength()'), /@Policy\.maxLength#v3\.[0-9a-f]{8}/);
  const p = path.join(s.dir, 'src/server/validators/Policy.java');
  fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('return 64', 'return 80'));
  const list = s.neurolane('fact', 'be.signup-validator', '--list');
  assert.match(list, /maximum is 64 @Policy\.maxLength#[\w.]+  STALE: Policy\.maxLength changed/);
  assert.doesNotMatch(list, /minimum is 12 [^\n]*STALE/, 'the other method of the class is untouched');
  // delete checkPassword's anchor target: said on the edit that deleted it, not on later edits elsewhere
  add('passwords need 12 @checkPassword');
  s.neurolane('lane', 'open', '--ask', 'drop the password rule');
  const f = path.join(s.dir, 'src/server/validators/signup.ts');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/\/\/ Password length[\s\S]*$/, ''));
  assert.match(s.hook('post-edit', { tool_name: 'Edit', tool_input: { file_path: f, new_string: '' } }).stdout, /passwords need 12 @checkPassword\\?" \(checkPassword gone\)/);
  assert.doesNotMatch(s.hook('post-edit', { tool_name: 'Edit', tool_input: { file_path: p, new_string: 'x' } }).stdout, /checkPassword gone/, 'not on an edit of another file');
  assert.match(s.neurolane('check'), /checkPassword gone/, 'check still lists it');
});

test('asks are read by their shape: may, can and what-else questions', async () => {
  const { askIntent } = await import('../engine/ask.mjs');
  assert.equal(askIntent('may a list of family members include someone who died'), 'rule');
  assert.equal(askIntent('can a loss on my account lower the tax of my wife'), 'rule');
  assert.equal(askIntent('what else is touched if the statement parser changes'), 'impact');
  assert.equal(askIntent('what happens to other goals while the fund is refilled'), 'impact');
  assert.equal(askIntent('where is the minimum password length checked'), 'where');
  assert.equal(askIntent('how long does an access token stay valid'), 'how');
});

test('the prompt hook stays fast on a big repo, and builds a cold code index in the background', () => {
  const s = sandbox(); seed(s);
  for (let m = 0; m < 60; m++) {
    fs.mkdirSync(path.join(s.dir, `src/m${m}`), { recursive: true });
    for (let f = 0; f < 85; f++) fs.writeFileSync(path.join(s.dir, `src/m${m}/order${f}.ts`), `// order total\nexport function orderTotal${f}(x) {\n  return x + ${f};\n}\n`);
    s.neurolane('add', `be.m${m}`, '--kind', 'impl-be', '--parent', 'vision', '--summary', `Orders part ${m}`, '--terms', 'order total', '--paths', `src/m${m}/**,src/m${m}/*.ts,lib/m${m}/**`);
  }
  const prompt = { session_id: 'p', prompt: 'change how the order total is computed' };
  let t0 = Date.now();
  s.hook('prompt', prompt);
  assert.ok(Date.now() - t0 < 4000, `cold prompt took ${Date.now() - t0} ms`);
  for (let i = 0; i < 100 && fs.existsSync(path.join(s.dir, 'brain/.index/building')); i++) execFileSync('sleep', ['0.2']);
  s.neurolane('index');
  t0 = Date.now();
  const out = s.hook('prompt', { ...prompt, session_id: 'q' }).stdout;
  assert.ok(Date.now() - t0 < 3000, `warm prompt took ${Date.now() - t0} ms`);
  assert.match(out, /at: src\/m\d+\/order\d+\.ts:2 orderTotal\d+/);
});

// ---------- fixes from the second DheeMoney trial ----------
test('a body hash sees a change inside quotes, and ignores comments, indents and wrapping', async () => {
  const { scanText } = await import('../engine/codeindex.mjs');
  const h = (src) => scanText(src, 'a.ts').find((x) => x.name === 'rate').hash;
  const base = h('export function rate() {\n  return parse("1.02"); // the rate\n}\n');
  assert.notEqual(h('export function rate() {\n  return parse("1.50"); // the rate\n}\n'), base, 'same length, other text in quotes');
  assert.equal(h('export function rate() {\n  return parse("1.02"); // another comment\n}\n'), base, 'comment only');
  assert.equal(h('export function rate() {\n    return parse(\n      "1.02");\n}\n'), base, 'wrapped and re-indented');
  assert.notEqual(h('export function rate() {\n  return parse("1. 02");\n}\n'), base, 'whitespace inside a string counts');
});

test('a long parameter list still finds its body; package-private Java constructors; Dart calls are not definitions', async () => {
  const { scanText } = await import('../engine/codeindex.mjs');
  const params = Array.from({ length: 20 }, (_, i) => `    required this.p${i},`).join('\n');
  const dart = scanText(`class Card {\n  const Card({\n${params}\n  }) : super();\n  final int p0;\n}\nclass _AddOption {\n  const _AddOption();\n}\nclass Sheet {\n  Widget build(BuildContext c) {\n    return Column(children: [\n  const _AddOption(),\n    ]);\n  }\n}\n`, 'lib/card.dart');
  const card = dart.find((x) => x.name === 'Card' && x.kind === 'class');
  assert.ok(card.end >= 25, `class range ${card.line}-${card.end}`);
  assert.ok(!dart.some((x) => x.name === '_AddOption' && x.kind !== 'class' && x.line > 30), 'the call inside build is not a definition');
  assert.ok(dart.some((x) => x.name === 'build' && x.end === 34));
  const java = scanText('public class OrderService {\n  OrderService(Repo r) {\n    this.r = r;\n  }\n}\n', 'OrderService.java');
  assert.ok(java.some((x) => x.kind === 'constructor' && x.name === 'OrderService' && x.end === 4));
});

test('old stamps read as unverified, @Class#method anchors, dotted config keys', () => {
  const s = sandbox(); seedCode(s);
  fs.writeFileSync(path.join(s.dir, 'src/server/validators/Policy.java'), 'public class Policy {\n  public int compute() {\n    return 12;\n  }\n}\n');
  fs.writeFileSync(path.join(s.dir, 'src/server/application.properties'), 'jwt.expiration=86400000\nserver.port=8080\n');
  const add = (t) => s.neurolane('fact', 'be.signup-validator', t);
  assert.match(add('twelve is the minimum @Policy#compute'), /@Policy#compute#v3\.[0-9a-f]{8}(\s|$)/, 'member kept whole, stamped once');
  assert.match(add('tokens last a day @src/server/application.properties:jwt.expiration'), /:jwt\.expiration#v3\.[0-9a-f]{8}/);
  assert.doesNotMatch(add('x @src/server/application.properties:jwt.expiration'), /Not found/);
  // A stamp from before 0.7.0 (no version) is neither ok nor stale.
  const f = path.join(s.dir, 'brain/nodes/be.signup-validator.md');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/@Policy#compute#v3\.[0-9a-f]{8}/, '@Policy#compute#abcdef12'));
  const list = s.neurolane('fact', 'be.signup-validator', '--list');
  assert.match(list, /@Policy#compute#abcdef12  UNVERIFIED/);
  const check = s.neurolane('check');
  assert.doesNotMatch(check, /twelve is the minimum[^\n]*may be out of date/);
  assert.match(check, /1 fact\(s\) were stamped by an older neurolane/);
  s.neurolane('fact', 'be.signup-validator', '--refresh');
  assert.doesNotMatch(s.neurolane('fact', 'be.signup-validator', '--list'), /UNVERIFIED|STALE/);
  // a value change in the properties file makes that key's fact stale
  fs.writeFileSync(path.join(s.dir, 'src/server/application.properties'), 'jwt.expiration=3600000\nserver.port=8080\n');
  assert.match(s.neurolane('fact', 'be.signup-validator', '--list'), /tokens last a day[^\n]*STALE/);
});

test('a file deleted by a shell command tells the facts about it, once', () => {
  const s = sandbox(); seedCode(s);
  s.neurolane('fact', 'be.signup-validator', 'passwords need 12 @checkPassword');
  s.git('add', '-A'); s.git('commit', '-qm', 'init');
  s.hook('prompt', { prompt: 'drop the signup validator' });
  s.neurolane('ask', 'where is the password length checked'); // a rescan before the hook must not hide the removal
  fs.rmSync(path.join(s.dir, 'src/server/validators/signup.ts'));
  s.neurolane('ask', 'where is the password length checked');
  assert.match(s.hook('post-bash', {}).stdout, /checkPassword gone/);
  assert.doesNotMatch(s.hook('post-bash', {}).stdout, /checkPassword gone/, 'said once');
});

test('pre-search keeps a dotted config key whole', async () => {
  const { searchWords } = await import('../engine/hooks.mjs');
  assert.match(searchWords({ tool_input: { pattern: 'jwt\\.expiration' } }), /(^| )jwt\.expiration( |$)/);
  assert.doesNotMatch(searchWords({ tool_input: { pattern: 'Policy.java' } }), /Policy\.java/);
});

test('in Python, moving a line in or out of a block changes the hash; a bare file name finds its key', async () => {
  const { scanText } = await import('../engine/codeindex.mjs');
  const h = (src) => scanText(src, 'a.py').find((x) => x.name === 'a').hash;
  const base = h('def a(x):\n    if x:\n        one()\n        two()\n    return 1\n');
  assert.notEqual(h('def a(x):\n    if x:\n        one()\n    two()\n    return 1\n'), base);
  assert.equal(h('def a(x):\n    if x:  # when set\n        one()\n        two()\n    return 1\n'), base, 'comment only');
  const s = sandbox(); seedCode(s);
  fs.writeFileSync(path.join(s.dir, 'src/server/application.properties'), 'jwt.expiration=86400000\n');
  assert.doesNotMatch(s.neurolane('fact', 'be.signup-validator', 'tokens last a day @application.properties:jwt.expiration'), /Not found/);
});

test('a long comment keeps its first sentence; AI and 80C stay words', async () => {
  const { scanText, splitWords } = await import('../engine/codeindex.mjs');
  const doc = scanText(`/**\n * How many months of fees the runway keeps safe.\n${Array.from({ length: 12 }, (_, i) => ` * detail ${i}.`).join('\n')}\n */\npublic class FeeRunwaySizer {\n}\n`, 'F.java').find((x) => x.name === 'FeeRunwaySizer').doc;
  assert.match(doc, /^How many months of fees/);
  assert.equal(splitWords('section80C AIModel Http2Client').toLowerCase().split(/\s+/).join(' '), 'section 80c ai model http 2 client');
});

test('an abbreviation in a question is a word, not a named constant', () => {
  const s = sandbox(); seedCode(s);
  fs.mkdirSync(path.join(s.dir, 'src/test'), { recursive: true });
  fs.writeFileSync(path.join(s.dir, 'src/test/RateTest.java'), 'public class RateTest {\n  static final double EMI = 1.0;\n}\n');
  const out = s.neurolane('ask', 'how is the EMI password length checked');
  assert.doesNotMatch(out.split('\n').find((l) => /^\s*at /.test(l)) || '', /RateTest/);
});

test('a repo whose file list is over 1 MB is listed whole', async () => {
  const s = sandbox(); seed(s);
  const dir = path.join(s.dir, 'src/many');
  fs.mkdirSync(dir, { recursive: true });
  const long = 'x'.repeat(110);
  for (let i = 0; i < 9500; i++) fs.writeFileSync(path.join(dir, `${long}${i}.ts`), '');
  const { repoFiles } = await import('../engine/layout.mjs');
  const { Brain } = await import('../engine/store.mjs');
  const files = repoFiles(new Brain(path.join(s.dir, 'brain')));
  assert.ok(files.filter((f) => f.startsWith('src/many/')).length === 9500, `${files.length} files`);
});

// ---------- review: a diff's changed definitions, their callers, and calls that no longer fit ----------
test('signatures and call arguments are read per language, and misfit says why a call breaks', async () => {
  const { scanText, callArgs, misfit } = await import('../engine/codeindex.mjs');
  const sig = (src, file, name) => scanText(src, file).find((x) => x.name === name).sig;
  const call = (txt, file) => callArgs(txt, txt.indexOf('('), file);
  const py = sig('def build_directory(root, opts, *, strict=False, **kw):\n    pass\n', 'a.py', 'build_directory');
  assert.deepEqual([py.min, py.max, py.names, py.kw, py.anyKw], [2, 2, ['root', 'opts'], ['strict'], true]);
  assert.match(misfit(py, call('build_directory(path)', 'b.py')), /missing opts/);
  assert.equal(misfit(py, call('build_directory(path, opts=o, strict=True)', 'b.py')), '');
  const m = sig('class A:\n    def m(self, a, b=2):\n        pass\n', 'a.py', 'm');
  assert.deepEqual([m.min, m.max], [1, 2]); // self is not an argument
  assert.match(misfit(m, call('m(1, 2, 3)', 'b.py')), /3 positional argument\(s\), takes at most 2/);
  const ts = sig('export function f(a: number, b?: string, ...rest: any[]) {\n  return 1;\n}\n', 'a.ts', 'f');
  assert.deepEqual([ts.min, ts.max, ts.names], [1, null, ['a', 'b']]);
  assert.deepEqual([sig('const g = (x, y = 1) => x + y;\n', 'a.ts', 'g').min, sig('const one = x => x;\n', 'a.ts', 'one').max], [1, 1]);
  const java = sig('class S {\n  public Map<String, Integer> run(Map<String, Integer> m, int x) {\n    return m;\n  }\n}\n', 'S.java', 'run');
  assert.deepEqual([java.min, java.max], [2, 2]); // the comma inside Map<String, Integer> is not a parameter break
  const kt = sig('fun retry(times: Int, delayMs: Long = 100, block: () -> Unit) {\n}\n', 'a.kt', 'retry');
  assert.equal(misfit(kt, call('retry(3) { work() }', 'b.kt')), ''); // a trailing lambda is the last argument
  assert.equal(misfit(sig('def wrapped(a):\n    pass\n', 'a.py', 'wrapped'), call('wrapped()', 'b.py')).length > 0, true);
  assert.equal(scanText('@app.task\ndef job(a):\n    pass\n', 'a.py').find((x) => x.name === 'job').sig, undefined); // a wrapping decorator: unknown
  assert.equal(misfit(py, call('build_directory(*args)', 'b.py')), ''); // a spread can't be counted
});

function seedReview(s) {
  seed(s);
  const w = (f, body) => { fs.mkdirSync(path.dirname(path.join(s.dir, f)), { recursive: true }); fs.writeFileSync(path.join(s.dir, f), body); };
  w('app/dirs.py', 'def build_directory(root):\n    """Lay out a run directory."""\n    return root\n\n\ndef tidy(path, keep=3):\n    return path\n');
  w('app/dispatch.py', 'from app.dirs import build_directory, tidy\n\n\ndef build_run_dispatcher(root):\n    d = build_directory(root)\n    tidy(d)\n    return d\n');
  w('app/util.py', 'def append(a, b):\n    return a + b\n\n\ndef rate_limit(user):\n    if user.plan == "free":\n        return 30\n    return 300\n');
  w('app/jobs.py', 'from app.util import rate_limit\n\n\ndef run(items, user):\n    items.append(1)\n    return rate_limit(user)\n');
  w('web/api.ts', 'export function managedWorkflows(orgId: string): string[] {\n  return [orgId];\n}\n');
  w('web/page.ts', 'import { managedWorkflows } from "./api";\nexport const show = (o: string) => managedWorkflows(o);\n');
  s.neurolane('add', 'be.runs', '--kind', 'impl-be', '--parent', 'story.signup', '--title', 'Runs', '--summary', 'Run directories and dispatch', '--paths', 'app/**');
  s.git('add', '-A'); s.git('commit', '-qm', 'base');
}

test('review names a caller left passing the old arguments, and stays quiet on calls that still fit', () => {
  const s = sandbox(); seedReview(s);
  const quiet = s.neurolane('review');
  assert.match(quiet, /Nothing changed against that base/);
  // The change: build_directory now needs a run id; the dispatcher was not updated. tidy gains an
  // optional argument (its callers still fit). A library list.append(1) must not be read as app.util.append.
  const dirs = path.join(s.dir, 'app/dirs.py');
  fs.writeFileSync(dirs, fs.readFileSync(dirs, 'utf8').replace('def build_directory(root):', 'def build_directory(root, run_id):').replace('def tidy(path, keep=3):', 'def tidy(path, keep=3, dry=False):'));
  const out = s.neurolane('review');
  assert.match(out, /CALLS THAT NO LONGER FIT \(1\)/);
  assert.match(out, /app\/dispatch\.py:5 build_directory\(\): missing run_id \(1 given, needs 2\); defined app\/dirs\.py:1 build_directory\(root, run_id\)/);
  assert.match(out, /~ app\/dirs\.py:1 build_directory \(function\)\s+signature \(root\) -> \(root, run_id\)\s+callers 1: app\/dispatch\.py:5/);
  assert.doesNotMatch(out, /tidy\(\):|append\(\):/);
  assert.match(out, /Owners: be\.runs/);
  const j = JSON.parse(s.neurolane('review', '--json'));
  assert.deepEqual(j.breaks.map((b) => `${b.file}:${b.line}`), ['app/dispatch.py:5']);
});

test('review lists a caller whose arguments still fit in number but now land on other parameters', () => {
  const s = sandbox(); seedReview(s);
  const dirs = path.join(s.dir, 'app/dirs.py'), was = fs.readFileSync(dirs, 'utf8');
  fs.writeFileSync(dirs, was.replace('def tidy(path, keep=3):', 'def tidy(keep=3, path=None):'));
  const out = s.neurolane('review');
  assert.match(out, /CALLS NOT CHECKED \(1\)[^\n]*1 look wrong/);
  assert.match(out, /app\/dispatch\.py:6 tidy\(\): argument 1 was path, now lands on keep/);
  // A rename moves nothing.
  fs.writeFileSync(dirs, was.replace('def tidy(path, keep=3):', 'def tidy(folder, keep=3):'));
  assert.doesNotMatch(s.neurolane('review'), /tidy\(\):/);
});

test('brackets inside regex and nested template literals do not hide the functions after them', async () => {
  const { scanText } = await import('../engine/codeindex.mjs');
  const src = ['function open(l) {', '  return /[{(]/.test(l) || l.search(/[\'"`]/) >= 0;', '}', 'function half(a, b) {', '  return a / b / 2;', '}',
    'function text(x) {', '  return `(${x.map((y) => `{ ${y ? `: ${y}` : \'\'}`)}`;', '}', 'function last() {', '  return 1;', '}'].join('\n');
  assert.deepEqual(scanText(src, 'a.js').filter((x) => x.kind === 'function').map((x) => [x.name, x.line, x.end]), [['open', 1, 3], ['half', 4, 6], ['text', 7, 9], ['last', 10, 12]]);
});

test('a read-only command leaves the brain unchanged in git, and a term may be called constructor', () => {
  const s = sandbox(); seedReview(s);
  s.neurolane('add', 'be.ctor', '--kind', 'impl-be', '--parent', 'story.signup', '--title', 'Setup', '--summary', 'Object setup', '--terms', 'constructor,toString', '--symbols', 'constructor');
  assert.doesNotMatch(s.neurolane('check'), /TypeError/);
  assert.match(s.neurolane('ignite', '--text', 'change the constructor'), /be\.ctor/);
  s.git('add', '-A'); s.git('commit', '-qm', 'ctor');
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(path.join(s.dir, 'brain/nodes/be.ctor.md'), later, later); // as after a checkout: the index looks old
  s.neurolane('review');
  assert.equal(s.git('status', '--porcelain').toString().trim(), '');
});

test('review flags calls to a removed function, against a base commit given by --base', () => {
  const s = sandbox(); seedReview(s);
  s.git('checkout', '-qb', 'feature');
  fs.writeFileSync(path.join(s.dir, 'web/api.ts'), 'export function listWorkflows(orgId: string): string[] {\n  return [orgId];\n}\n');
  s.git('commit', '-qam', 'rename');
  const out = s.neurolane('review'); // the base is where this branch left main
  assert.match(out, /merge-base with main/);
  assert.match(out, /web\/page\.ts:2 managedWorkflows\(\): this change removed it and nothing else defines it/);
  assert.match(out, /- web\/api\.ts:1 managedWorkflows \(function\)/);
  assert.match(s.neurolane('review', '--base', 'HEAD'), /Nothing changed/);
});

test('a fact is stale only when the change touches what it says; a change elsewhere is drift', () => {
  const s = sandbox(); seedReview(s);
  s.neurolane('fact', 'be.runs', 'free users get 30 requests a minute @rate_limit');
  s.neurolane('fact', 'be.runs', 'paid plans get 300 @rate_limit');
  s.git('add', '-A'); s.git('commit', '-qm', 'facts');
  const util = path.join(s.dir, 'app/util.py');
  // Only the free limit changes: the "300" fact sits on changed code but still holds.
  fs.writeFileSync(util, fs.readFileSync(util, 'utf8').replace('return 30\n', 'return 20\n'));
  const list = s.neurolane('fact', 'be.runs', '--list');
  assert.match(list, /free users get 30[^\n]*STALE: rate_limit changed \(no longer in the code: 30\)/);
  assert.doesNotMatch(list, /paid plans get 300[^\n]*STALE/);
  const check = s.neurolane('check');
  assert.match(check, /fact "free users get 30 requests a minute @?rate_limit" may be out of date/);
  assert.match(check, /the logic under fact "paid plans get 300 @?rate_limit" changed [^\n]*not judged broken/);
  const r = s.neurolane('review');
  assert.match(r, /FACTS THIS CHANGE LIKELY BREAKS\n[^\n]*free users/);
  assert.match(r, /FACTS TO CONFIRM \(1\)[^\n]*\n[^\n]*paid plans get 300/);
  assert.match(r, /be\.runs: "free users get 30 requests a minute @rate_limit"  -> rate_limit: no longer in the code: 30/);
  // A comment-only or formatting edit is not a change at all.
  s.git('checkout', '-q', '--', 'app/util.py');
  fs.writeFileSync(util, fs.readFileSync(util, 'utf8').replace('    return 300', '    # the paid tier\n    return 300'));
  assert.doesNotMatch(s.neurolane('fact', 'be.runs', '--list'), /STALE/);
});

// ---------- boot: entry points, the startup chain, env it needs; review ranks it first ----------
function seedBoot(s) {
  seed(s);
  const w = (f, body) => { fs.mkdirSync(path.dirname(path.join(s.dir, f)), { recursive: true }); fs.writeFileSync(path.join(s.dir, f), body); };
  w('app/main.py', 'from app.factory import create_app\n\napp = create_app()\n');
  w('app/factory.py', 'from app.dirs import build_directory\nfrom app.settings import load_settings\n\n\ndef create_app():\n    cfg = load_settings()\n    build_directory(cfg.root)\n    return cfg\n');
  w('app/settings.py', 'import os\n\n\ndef load_settings():\n    url = os.environ["DATABASE_URL"]\n    debug = os.getenv("DEBUG")\n    return url\n');
  w('app/dirs.py', 'def build_directory(root):\n    return root\n');
  w('app/report.py', 'def monthly_report(rows):\n    return len(rows)\n');
  w('Dockerfile', 'FROM python:3.12\nCMD ["uvicorn", "app.main:app"]\n');
  w('docker-compose.yml', 'services:\n  api:\n    build: .\n    depends_on:\n      - db\n  db:\n    image: postgres:16\n');
  s.git('add', '-A'); s.git('commit', '-qm', 'base');
}

test('boot finds the entry points, the startup chain, the env it reads and the compose services', () => {
  const s = sandbox(); seedBoot(s);
  const out = s.neurolane('boot');
  assert.match(out, /Dockerfile:2\s+CMD \["uvicorn", "app\.main:app"\]/);
  assert.match(out, /app\/main\.py:1\s+started by docker-compose\.yml api -> Dockerfile/);
  assert.match(out, /1 app\/factory\.py:5 create_app\s+<- app\/main\.py \(module code\)/);
  assert.match(out, /2 app\/dirs\.py:1 build_directory\s+<- create_app/);
  assert.match(out, /DATABASE_URL required\s+at app\/settings\.py:5/);
  assert.match(out, /DEBUG no default\s+at app\/settings\.py:6/);
  assert.match(out, /api\s+waits for db/);
  assert.match(out, /db \(postgres:16\)/);
  assert.doesNotMatch(out, /monthly_report/); // not on the way up
});

test('boot discovers starts from any launcher and follows chains to code, and says what it could not trace', () => {
  const s = sandbox(); seed(s);
  const w = (f, body) => { fs.mkdirSync(path.dirname(path.join(s.dir, f)), { recursive: true }); fs.writeFileSync(path.join(s.dir, f), body); };
  // Makefile run -> scripts/start.sh -> python -m svc.server (no main block, no Dockerfile)
  w('Makefile', 'PY ?= python3\n\nrun: migrate\n\t@./scripts/start.sh\n\nmigrate:\n\t$(PY) svc/migrate.py\n\ntest:\n\tpytest\n');
  w('scripts/start.sh', '#!/usr/bin/env bash\nset -e\nexec $PY -m svc.server --port 8080\n');
  w('svc/__init__.py', '');
  w('svc/server.py', 'import os\n\n\ndef serve():\n    port = os.environ["PORT"]\n    return port\n\n\nserve()\n');
  w('svc/migrate.py', 'def migrate():\n    return 1\n');
  // justfile worker -> go run ./cmd/worker
  w('justfile', 'worker:\n    go run ./cmd/worker\n');
  w('cmd/worker/main.go', 'package main\n\nfunc main() {\n}\n');
  // k8s manifest starting a binary nothing in the repo builds: not traced
  w('deploy/k8s/api.yaml', 'spec:\n  containers:\n    - name: api\n      command: ["/opt/bin/legacy-api", "--serve"]\n');
  // console script
  w('pyproject.toml', '[project]\nname = "svc"\n\n[project.scripts]\nsvc-admin = "svc.admin:cli"\n');
  w('svc/admin.py', 'def cli():\n    return 0\n');
  s.git('add', '-A'); s.git('commit', '-qm', 'launchers');
  const out = s.neurolane('boot');
  assert.match(out, /svc\/server\.py:1\s+started by Makefile run -> scripts\/start\.sh/);
  assert.match(out, /svc\/migrate\.py:1\s+started by Makefile run -> Makefile migrate/);
  assert.match(out, /cmd\/worker\/main\.go:1\s+started by justfile worker/);
  assert.match(out, /svc\/admin\.py:1\s+started by pyproject\.toml script svc-admin/);
  assert.match(out, /LAUNCHERS READ: [^\n]*make 1/);
  assert.match(out, /LAUNCHERS READ: [^\n]*shell 1/);
  assert.match(out, /NOT TRACED[^\n]*\n\s+deploy\/k8s\/api\.yaml:4 api: \/opt\/bin\/legacy-api --serve/);
  assert.match(out, /PORT required\s+at svc\/server\.py:5/);
  assert.doesNotMatch(out, /pytest/); // test targets don't start anything
  // Teach what the repo can't show; boot follows it.
  assert.match(s.neurolane('boot', 'add', 'python svc/migrate.py', '--why', 'release step in the cloud console'), /Recorded in brain\/boot\.yaml/);
  assert.match(s.neurolane('boot'), /taught: python svc\/migrate\.py/);
});

test('the boot sequence is kept in the brain as facet.boot, with facts on startup code, and check says when it drifts', () => {
  const s = sandbox(); seedBoot(s);
  const out = s.neurolane('boot', '--write');
  assert.match(out, /Wrote facet\.boot: Starts at app\/main\.py[^\n]*required env: DATABASE_URL/);
  const facts = s.neurolane('fact', 'facet.boot', '--list');
  assert.match(facts, /startup runs create_app[^\n]*@create_app#v3\./);
  assert.match(facts, /load_settings needs DATABASE_URL set at start[^\n]*@load_settings#v3\./);
  assert.match(s.neurolane('read', 'facet.boot', '--tier', 'full'), /Dockerfile:2 CMD/);
  assert.doesNotMatch(s.neurolane('check'), /how the system starts has changed/);
  // A new required env var on the way up: the recorded sequence no longer matches.
  const st = path.join(s.dir, 'app/settings.py');
  fs.writeFileSync(st, fs.readFileSync(st, 'utf8').replace('    return url', '    key = os.environ["SIGNING_KEY"]\n    return url'));
  assert.match(s.neurolane('check'), /facet\.boot: how the system starts has changed since it was recorded/);
  assert.match(s.neurolane('boot', '--write'), /Refreshed facet\.boot[^\n]*SIGNING_KEY/);
  // An edit to a launcher fires it.
  assert.match(s.neurolane('ignite', '--files', 'Dockerfile', '--dry'), /facet\.boot/);
});

test('attack finds edge cases in code with no diff: a call that no longer fits, a key the rest treats as optional, a missing alias something sends', () => {
  const s = sandbox(); seed(s);
  const w = (f, body) => { fs.mkdirSync(path.dirname(path.join(s.dir, f)), { recursive: true }); fs.writeFileSync(path.join(s.dir, f), body); };
  w('svc/store.py', 'class Store:\n    async def row_counts(self, *, tables=None, time_limit_ms=10):\n        return {}\n');
  w('svc/app.py', 'from svc.store import Store\n\n\nasync def startup(store):\n    await store.row_counts(limit=60)\n\n\nasync def ok(store):\n    await store.row_counts(tables=["a"])\n');
  w('svc/events.py', 'class Event:\n    def __init__(self, actor):\n        self.actor_id = self.actor["id"]\n');
  w('svc/auth.py', 'def who(actor):\n    return actor.get("id")\n\n\ndef root(actor):\n    return actor and actor.get("id") == "root"\n');
  w('svc/perm.py', 'def owner(actor, row):\n    return actor.get("id") == row\n');
  w('svc/units.py', 'UNITS = {\n    a: s\n    for s, names in (\n        (1, ("s", "sec", "second", "seconds")),\n        (60, ("m", "min", "minute", "minutes")),\n        (3600, ("h", "hour", "hours")),\n        (86400, ("d", "day")),\n    )\n    for a in names\n}\n');
  w('svc/templates/form.html', '<select name="unit"><option value="hours">hours</option><option value="days">days</option></select>\n');
  w('svc/views.py', 'class ItemView:\n    def post(self, request):\n        return request.form.get("unit")\n');
  s.git('add', '-A'); s.git('commit', '-qm', 'svc');
  const out = s.neurolane('attack');
  assert.match(out, /svc\/app\.py:5 row_counts\(\) is called in a way its definition no longer accepts/);
  assert.doesNotMatch(out, /svc\/app\.py:9/); // a fitting call is fine
  assert.match(out, /svc\/events\.py:3 self\.actor\["id"\] assumes actor always has "id"/);
  assert.match(out, /svc\/units\.py:7 "days" is not accepted next to "day"[\s\S]*form\.html:1/);
  assert.match(out, /Handled negatives/);
  assert.match(s.neurolane('attack', '--write'), /Wrote facet\.usecases: 1 use cases \(http 1/);
});

test('review puts a break on the startup path and a new required env var first', () => {
  const s = sandbox(); seedBoot(s);
  const dirs = path.join(s.dir, 'app/dirs.py'), st = path.join(s.dir, 'app/settings.py'), rep = path.join(s.dir, 'app/report.py');
  fs.writeFileSync(dirs, 'def build_directory(root, run_id):\n    return root\n');
  fs.writeFileSync(st, fs.readFileSync(st, 'utf8').replace('    return url', '    key = os.environ["SIGNING_KEY"]\n    return url'));
  fs.writeFileSync(rep, 'def monthly_report(rows):\n    return sum(rows)\n');
  const out = s.neurolane('review');
  assert.match(out, /STARTUP PATH/);
  assert.match(out, /BREAK app\/factory\.py:7 build_directory\(\): missing run_id[^\n]*the service may not start/);
  assert.match(out, /NEW REQUIRED ENV SIGNING_KEY at app\/settings\.py:7/);
  assert.match(out, /changed on the startup chain: [^\n]*build_directory/);
  assert.doesNotMatch(out.split('CALLS THAT')[0], /monthly_report/); // off the startup path
  const j = JSON.parse(s.neurolane('review', '--json'));
  assert.deepEqual(j.startup.env.map((v) => v.name), ['SIGNING_KEY']);
});

test('a settings class is read as env vars, and a new required field is a startup risk in review', () => {
  const s = sandbox(); seedBoot(s);
  const cfg = path.join(s.dir, 'app/config.py');
  fs.writeFileSync(cfg, 'from pydantic_settings import BaseSettings\n\n\nclass Settings(BaseSettings):\n    """Read from the environment."""\n    API_PREFIX: str = "/api"\n    SECRET_KEY: str\n\n\nsettings = Settings()\n');
  const main = path.join(s.dir, 'app/main.py');
  fs.writeFileSync(main, 'from app.config import settings\n' + fs.readFileSync(main, 'utf8'));
  s.git('add', '-A'); s.git('commit', '-qm', 'settings');
  const boot = s.neurolane('boot');
  assert.match(boot, /SECRET_KEY required\s+at app\/config\.py:7/);
  assert.match(boot, /API_PREFIX\s+at app\/config\.py:6/);
  fs.writeFileSync(cfg, fs.readFileSync(cfg, 'utf8').replace('    SECRET_KEY: str\n', '    SECRET_KEY: str\n    PAYMENTS_TOKEN: str\n'));
  assert.match(s.neurolane('review'), /NEW REQUIRED ENV PAYMENTS_TOKEN at app\/config\.py:8/);
});

// ---------- context diet: read-only asks get one pointer, searches a few notes ----------
test('a review or a question is read-only; asks that change code are not', async () => {
  const { readOnlyAsk } = await import('../engine/hooks.mjs');
  assert.equal(readOnlyAsk('Review this PR for regressions'), 'review');
  assert.equal(readOnlyAsk('Audit this codebase: its main branch may already have bugs. Find the edge cases where it breaks.'), 'attack');
  assert.equal(readOnlyAsk('find hidden bugs in this repo'), 'attack');
  assert.equal(readOnlyAsk('fix the edge cases in login'), '');
  assert.equal(readOnlyAsk('Could anything break for existing callers of the diff?'), 'review');
  assert.equal(readOnlyAsk('Is it safe to merge?'), 'review');
  assert.equal(readOnlyAsk('Where is the password length checked?'), 'question');
  assert.equal(readOnlyAsk('how does signup validation work'), 'question');
  assert.equal(readOnlyAsk('Fix the regression in signup'), '');
  assert.equal(readOnlyAsk('Review the signup code and fix what you find'), '');
  assert.equal(readOnlyAsk('Add a phone field to signup'), '');
  assert.equal(readOnlyAsk('Why does signup fail? Then update the validator'), '');
});

test('a review ask gets one pointer to review with the owners, not notes and lane bookkeeping', () => {
  const s = sandbox(); seedReview(s);
  fs.writeFileSync(path.join(s.dir, 'app/dirs.py'), 'def build_directory(root, run_id):\n    return root\n');
  const ctx = (r) => JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
  const out = ctx(s.hook('prompt', { session_id: 'r', prompt: 'Review the changes on this branch for regressions' }));
  assert.match(out, /A review: run `node brain\/neurolane\.mjs review` first/);
  assert.match(out, /Owners of the changed files: be\.runs/);
  assert.doesNotMatch(out, /Neurons fired|change lane/);
  // A question keeps its notes but loses the lane bookkeeping.
  const q = ctx(s.hook('prompt', { session_id: 'r', prompt: 'Where is signup validated?' }));
  assert.match(q, /be\.signup-validator/);
  assert.doesNotMatch(q, /No change lane is open/);
});

test('a search for a function is answered every time, and says what a text search cannot see', () => {
  const s = sandbox(); seedReview(s);
  const ctx = (r) => (r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : '');
  const w = (f, b) => fs.writeFileSync(path.join(s.dir, f), b);
  w('web/cb.ts', 'import { parseRow } from "./parse";\nexport const rows = (xs: string[]) => xs.map(parseRow);\n// parseRow(x) is cheap\n');
  w('web/parse.ts', 'export function parseRow(x: string): string {\n  return x;\n}\n');
  s.hook('prompt', { session_id: 'g', prompt: 'Review this PR' });
  const ask = (p) => ctx(s.hook('pre-search', { session_id: 'g', tool_name: 'Grep', tool_input: { pattern: p } }));
  assert.match(ask('build_directory'), /build_directory: defined app\/dirs\.py:1; called at app\/dispatch\.py:5\b/);
  for (const p of ['monthly_total', 'managedWorkflows', 'validateSignup', 'tidy_up', 'listAll']) ask(p);
  // Well past the note cap: still answered, and a callback is not "no call sites".
  const cb = ask('parseRow');
  assert.match(cb, /no `parseRow\(` call found by text; named without a call at web\/cb\.ts:2; 1 mention\(s\) in comments/);
  assert.match(ask('rate_limit'), /called at app\/jobs\.py:6/);
});

// ---------- what the engine can't judge is said, never passed over ----------
test('review lists calls it could not check, and an `if name(` line is a call, not a definition', () => {
  const s = sandbox(); seed(s);
  const w = (f, body) => { fs.mkdirSync(path.dirname(path.join(s.dir, f)), { recursive: true }); fs.writeFileSync(path.join(s.dir, f), body); };
  w('app/boot.py', 'def connect(cfg):\n    return cfg\n\n\ndef ready(cfg):\n    if connect(cfg):\n        return True\n');
  w('app/a.py', 'from app.boot import connect\n\n\ndef go():\n    return connect(1)\n');
  w('web/pay.ts', 'export class Pay {\n  chargeCard(a: number): number {\n    return a;\n  }\n  retry(): number {\n    return this.chargeCard(1);\n  }\n}\n');
  w('web/use.ts', 'import { Pay } from "./pay";\nexport const go = (p: Pay) => p.chargeCard(1);\n');
  w('lib/old.js', 'function startAll(a) { return a; }\nmodule.exports = { startAll };\n');
  w('lib/run.js', 'const { startAll } = require("./old");\nstartAll(1);\n');
  s.git('add', '-A'); s.git('commit', '-qm', 'base');
  const sub = (f, a, b) => w(f, fs.readFileSync(path.join(s.dir, f), 'utf8').replace(a, b));
  sub('app/boot.py', 'def connect(cfg)', 'def connect(cfg, retries)');
  sub('web/pay.ts', 'chargeCard(a: number)', 'chargeCard(a: number, currency: string)');
  sub('lib/old.js', 'startAll(a)', 'startAll(a, cfg)');
  const out = s.neurolane('review');
  assert.match(out, /app\/a\.py:5 connect\(\): missing retries/);
  assert.match(out, /app\/boot\.py:6 connect\(\): missing retries/);
  assert.match(out, /web\/pay\.ts:6 chargeCard\(\): missing currency/);
  assert.match(out, /CALLS NOT CHECKED \(2\)[^\n]*2 look wrong/);
  assert.match(out, /web\/use\.ts:2 chargeCard\(\): missing currency[^\n]*the type of p is not known here/);
  assert.match(out, /lib\/run\.js:2 startAll\(\): missing cfg[^\n]*plain JavaScript accepts any number/);
  assert.doesNotMatch(out, /every call into changed code/);
});

test('legal calls stay quiet: Go results passed on, Java generic definitions, Python Class.method(obj)', async () => {
  const s = sandbox(); seed(s);
  const w = (f, body) => { fs.mkdirSync(path.dirname(path.join(s.dir, f)), { recursive: true }); fs.writeFileSync(path.join(s.dir, f), body); };
  w('m/two.go', 'package m\n\nfunc two() (int, error) {\n\treturn 1, nil\n}\n\nfunc must(a int) int {\n\treturn a\n}\n\nfunc Go() int {\n\treturn must(two())\n}\n');
  w('app/g.py', 'class Group:\n    def get_command(self, ctx):\n        return ctx\n\n\nclass Sub(Group):\n    def get_command(self, ctx):\n        return Group.get_command(self, ctx)\n');
  s.git('add', '-A'); s.git('commit', '-qm', 'base');
  w('m/two.go', fs.readFileSync(path.join(s.dir, 'm/two.go'), 'utf8').replace('must(a int) int', 'must(a int, err error) int'));
  w('app/g.py', fs.readFileSync(path.join(s.dir, 'app/g.py'), 'utf8').replace(/get_command\(self, ctx\):/g, 'get_command(self, ctx, name=None):'));
  assert.deepEqual(JSON.parse(s.neurolane('review', '--json')).breaks, []);
  const { scanText } = await import('../engine/codeindex.mjs');
  const java = scanText('class G {\n  public <T> T fromJson(String s, Class<T> c) {\n    return null;\n  }\n}\n', 'G.java');
  assert.deepEqual(java.find((x) => x.name === 'fromJson').sig.names, ['s', 'c']);
});

test('a flipped outcome, a dropped step or a new order under a fact is raised, not called drift', async () => {
  const { factTouch } = await import('../engine/ask.mjs');
  const v = (f, a, b) => factTouch(f, a, b).verdict;
  assert.equal(v('admins skip the approval step', 'def can(u):\n  if u.admin:\n    return True\n  return False', 'def can(u):\n  if u.admin:\n    return False\n  return False'), 'touches');
  assert.equal(v('emails go out before the order is saved', 'def p(o):\n  send(o)\n  save(o)', 'def p(o):\n  save(o)\n  send(o)'), 'touches');
  assert.equal(v('old refunds need approval', 'def r(o):\n  require_approval(o)\n  pay(o)', 'def r(o):\n  pay(o)'), 'touches');
  assert.equal(v('orders are priced in cents', 'def r(o):\n  x = one(o)\n  return x', 'def r(o):\n  x = two(o)\n  return x'), 'nearby');
  assert.equal(v('orders are priced in cents', 'def r(o):\n  return o', 'def r(o):\n  count("orders")\n  return o'), 'drift');
});

test('a change to startup files alone is reviewed, and a command naming something gone is a break', () => {
  const s = sandbox(); seedBoot(s);
  fs.writeFileSync(path.join(s.dir, 'Dockerfile'), 'FROM python:3.12\nCMD ["uvicorn", "app.mian:app"]\n');
  const out = s.neurolane('review');
  assert.match(out, /BREAK Dockerfile:2 CMD: there is no module app\.mian: the service may not start/);
  assert.match(out, /start command changed: Dockerfile CMD: \["uvicorn", "app\.main:app"\]\s+->\s+\["uvicorn", "app\.mian:app"\]/);
  s.git('checkout', '-q', '--', 'Dockerfile');
  // Moving the file it starts breaks it too, with the Dockerfile untouched.
  s.git('mv', 'app/main.py', 'app/server.py');
  assert.match(s.neurolane('review'), /BREAK Dockerfile:2 CMD: there is no module app\.main/);
});

test('boot reads command files of no known kind, and names the chains and files it could not follow', () => {
  const s = sandbox(); seed(s);
  const w = (f, body) => { fs.mkdirSync(path.dirname(path.join(s.dir, f)), { recursive: true }); fs.writeFileSync(path.join(s.dir, f), body); };
  w('app/web.rb', 'puts 1\n');
  w('Rakefile', 'task :serve do\n  sh "ruby app/web.rb"\nend\n');
  w('Earthfile', 'api:\n  CMD ["bundle","exec","puma"]\n');
  w('Dockerfile', 'FROM ruby\nCMD ["./go.sh"]\n');
  w('go.sh', '#!/bin/sh\nset -e\nmake backend\n');
  w('Makefile', 'backend:\n\tbundle exec puma\n\nodd:\n\truby app/web.rb\n');
  s.git('add', '-A'); s.git('commit', '-qm', 'x');
  const out = s.neurolane('boot');
  assert.match(out, /app\/web\.rb:1\s+started by Rakefile serve/);
  assert.match(out, /NOT TRACED[^\n]*\n\s+Dockerfile:2 CMD: bundle exec puma\s+\(via Dockerfile -> go\.sh go\.sh -> Makefile backend\)/);
  assert.match(out, /ALSO RUN REPO CODE[^\n]*\n\s+Makefile:5 odd: ruby app\/web\.rb/);
  assert.match(out, /HOLD COMMANDS THIS COULD NOT FOLLOW[^\n]*\n\s+Earthfile:2/);
});

test('an env read is required only where a missing value stops the program', async () => {
  const { envReads } = await import('../engine/boot.mjs');
  const kind = (src) => envReads(src.split('\n')).map((v) => `${v.name} ${v.required ? 'required' : v.bare ? 'bare' : 'default'}`).join();
  assert.equal(kind('const a = process.env.APP_NAME;'), 'APP_NAME bare');
  assert.equal(kind('const a = process.env.APP_NAME;\nif (!a) throw new Error("x");'), 'APP_NAME required');
  assert.equal(kind('let r = flag ? flag : process.env.REG;\nif (!r) {\n  if (strict) throw new Error("x");\n  return null;\n}').includes('required'), false); // only some starts need it
  assert.equal(kind('u := os.Getenv("DB_URL")\nif u == "" {\n  panic("DB_URL")\n}'), 'DB_URL required');
  assert.equal(kind('let u = std::env::var("DB_URL").unwrap();'), 'DB_URL required');
  assert.equal(kind('let u = env::var("DB_URL").unwrap_or_default();'), 'DB_URL default');
  assert.equal(kind('port = ENV.fetch("PORT")'), 'PORT required');
  assert.equal(kind('port = ENV.fetch("PORT", 80)'), 'PORT default');
});

test('definitions are found in every language the README names, and unread files are reported', async () => {
  const { scanText } = await import('../engine/codeindex.mjs');
  const has = (f, src, names) => { const got = scanText(src, f).map((x) => x.name); for (const n of names) assert.ok(got.includes(n), `${f}: ${n} not in ${got}`); };
  has('a.ts', 'export class C {\n  private readonly x = (a: number) => a;\n  async find<T>(\n    id: string,\n  ): Promise<{ a: T }> {\n    return go(id);\n  }\n  save = async (a: number): Promise<void> => {\n  };\n}\nexport interface I {\n  load(id: string): void;\n}\nexport const f = (a: number): string => "x";\n', ['C', 'x', 'find', 'save', 'I', 'load', 'f']);
  has('a.cs', 'public class Pay {\n    public async Task<int> Charge(int x)\n    {\n    }\n    public int Two() => 2;\n}\n', ['Pay', 'Charge', 'Two']);
  has('a.rs', 'pub struct Pay {\n}\npub(crate) enum Kind {\n}\nimpl Pay {\n    pub const fn lim(&self) {}\n}\n', ['Pay', 'Kind', 'lim']);
  has('a.rb', 'class Pay\n  def charge\n    h = { a: 1 }\n  end\n  def self.build(y)\n  end\n  def ok?\n  end\nend\n', ['Pay', 'charge', 'build', 'ok?']);
  has('a.php', '<?php\nfinal class Pay {\n    public static function charge($x) {\n    }\n}\n', ['Pay', 'charge']);
  has('a.cpp', 'int Pay::charge(int x) {\n  return x;\n}\n', ['charge']);
  has('a.swift', 'protocol Gate {\n}\nactor Bank {\n    private static func open() {\n    }\n}\n', ['Gate', 'Bank', 'open']);
  has('a.vue', '<template>\n  <p @click="x(1)"/>\n</template>\n<script setup lang="ts">\nfunction pay(a: number): void {\n}\n</script>\n', ['pay']);
  assert.equal(scanText('<script>\nfunction pay() {\n}\n</script>\n', 'a.vue').find((x) => x.name === 'pay').line, 2);
  // A ternary or a call is not a member; a `/*` in a line comment hides nothing after it.
  assert.deepEqual(scanText('function a(x) {\n  return x\n    ? foo(x)\n    : bar(x);\n}\n', 'b.ts').map((x) => x.name), ['b.ts', 'a']);
  has('c.go', 'package c\n\n// serves /files/* only\nfunc After() {\n}\n', ['After']);
  const s = sandbox(); seed(s);
  fs.writeFileSync(path.join(s.dir, 'core.zig'), 'fn main() void {}\n');
  fs.writeFileSync(path.join(s.dir, 'big.py'), 'def small():\n    pass\n' + '# pad\n'.repeat(80000));
  assert.match(s.neurolane('index'), /Not indexed: file types with no patterns: \.zig \(1\); over 400 KB: big\.py/);
});

test('asks that change code are never read as a review or a question', async () => {
  const { readOnlyAsk } = await import('../engine/hooks.mjs');
  for (const t of ['Address the review comments', 'Apply the review suggestions', 'Review page should show the order total', 'The audit log shows the wrong user', 'There is a regression in checkout: totals are wrong',
    'the login breaks anything older than IE', 'PR #12 left the tax rounding wrong, sort it out', 'Can you correct the tax rounding?', 'Can you handle empty carts?', 'should reject passwords under 12 characters', 'Show fixed-price plans first', 'Revisa este PR']) assert.equal(readOnlyAsk(t), '', t);
  for (const t of ['Can you review this PR?', 'please review the diff', 'What could break if this ships?', 'Audit this branch for regressions']) assert.equal(readOnlyAsk(t), 'review', t);
  for (const t of ['Can you explain how refunds work?', 'who calls validateSignup?']) assert.equal(readOnlyAsk(t), 'question', t);
});

test('terms match in any script, and a symptom counts as a bug report', async () => {
  const s = sandbox(); seed(s);
  s.neurolane('add', 'be.pay', '--kind', 'impl-be', '--parent', 'story.signup', '--title', 'Pay', '--summary', 'Pay', '--terms', '支付,भुगतान,prüfung');
  for (const t of ['支付如何工作', 'भुगतान कैसे काम करता है', 'Wie funktioniert die Prüfung']) assert.match(s.neurolane('ignite', '--text', t, '--dry'), /be\.pay/, t);
  const { askIntents } = await import('../engine/ignite.mjs');
  const { DEFAULT_SCHEMA } = await import('../engine/store.mjs');
  for (const t of ['Login throws a 500 for new users', 'The total is wrong on the invoice page', 'Checkout does not work on Safari', 'Payments fail when the card is expired']) assert.ok(askIntents(DEFAULT_SCHEMA.ignition, t).includes('bugfix'), t);
  for (const t of ['Add a refund button', 'Show the invoice total in euros']) assert.ok(!askIntents(DEFAULT_SCHEMA.ignition, t).includes('bugfix'), t);
});

test('the main branch is the one the project sets, for the merge hook too', () => {
  const s = sandbox(); seed(s);
  s.git('add', '-A'); s.git('commit', '-qm', 'base'); s.git('branch', '-m', 'develop');
  assert.equal(s.neurolane('lane', 'sync', '--if-main'), '');
  fs.appendFileSync(path.join(s.dir, 'brain/schema.yaml'), 'lanes:\n  main_branches: [develop]\n');
  assert.match(s.neurolane('lane', 'sync', '--if-main'), /No open lanes arrived via merge/);
});

test('habits: a place that breaks what the code like it does is named, and the map shows rules side by side', () => {
  const s = sandbox(); seed(s);
  fs.mkdirSync(path.join(s.dir, 'app'), { recursive: true });
  const view = (n, { perm = "'orders:write'", scoped = true, audit = true } = {}) => `class ${n}View(ChangeView):\n    permission = ${perm}\n\n    def post(self, request):\n        order = Order.objects.get(${scoped ? 'event=request.event, ' : ''}code=request.code)\n        order.${n.toLowerCase()}_at = now()\n        order.save()\n${audit ? '        record_audit(order, request.user)\n' : ''}        notify_owner(order)\n        return done(order)\n`;
  const names = ['Cancel', 'Refund', 'Approve', 'Extend', 'Expire', 'Resend', 'Split', 'Reopen'];
  fs.writeFileSync(path.join(s.dir, 'app', 'views.py'), `class Order(Model):\n    code = Text()\n    event = Ref()\n\ndef record_audit(o, u):\n    log.info(o)\n    return o\n\ndef notify_owner(o):\n    mail(o)\n    return o\n\n${names.map((n, i) => view(n, { perm: i === 3 ? "'orders:read'" : undefined, scoped: i !== 5, audit: i !== 6 })).join('\n')}`);
  s.git('add', '-A'); s.git('commit', '-qm', 'code');
  const scan = s.neurolane('habits', '--scan', 'app');
  assert.match(scan, /\[habit\] 7 of 8 places that call notify_owner\(\) also call record_audit\(\).*SplitView\.post doesn't/);
  assert.match(scan, /\[argument\] 7 of 8 calls of Order…get\(\) pass event=/);
  assert.match(scan, /\[member\] 7 of 8 classes here have permission = 'orders:write'.*ExtendView has 'orders:read'/);
  assert.ok(s.neurolane('habits', 'app/views.py').trim().split('\n').length <= 3, 'a file gets at most three lines');
  const map = s.neurolane('habits', '--map', 'app');
  assert.match(map, /ExtendView\.post \| permission='orders:read' \| Order\(event,code\)/);
  assert.match(map, /ResendView\.post \| permission='orders:write' \| Order\(code\)/);
  assert.match(s.neurolane('habits', 'post'), /post is 8 different things/);
  assert.match(s.neurolane('habits', 'record_audit'), /record_audit: app\/views\.py:5\./);
});

test('sweep: code is read once across sessions, divided evenly, and comes back when it changes', () => {
  const s = sandbox(); seed(s);
  fs.mkdirSync(path.join(s.dir, 'app'), { recursive: true });
  const body = (n) => `# a comment\nimport os\n\ndef pay_${n}(order, amount):\n    # why\n    order.total = amount\n    order.save()\n\ndef drop_${n}(order):\n    order.delete()\n    return order\n`;
  for (const n of ['a', 'b', 'c', 'd']) fs.writeFileSync(path.join(s.dir, `app/${n}.py`), body(n));
  s.git('add', '-A'); s.git('commit', '-qm', 'code');
  const one = s.neurolane('sweep', 'app/a.py:pay_a');
  assert.match(one, /4\s+def pay_a/); assert.match(one, /order\.save\(\)/);
  assert.ok(!/comment|why|import os|drop_a/.test(one), 'only the logic of what was named');
  assert.match(s.neurolane('sweep', 'app/a.py'), /drop_a[\s\S]*left out, shown before and unchanged: 1 of/);
  const left = s.neurolane('sweep', '--left', 'app');
  assert.ok(!/a\.py/.test(left) && /b\.py: pay_b drop_b/.test(left));
  fs.writeFileSync(path.join(s.dir, 'app/a.py'), body('a').replace('= amount', '= amount * 2'));
  assert.match(s.neurolane('sweep', 'app/a.py'), /amount \* 2/, 'changed code comes back');
  assert.match(s.neurolane('sweep', '--split', '3'), /^3 parts/);
  const parts = [1, 2, 3].map((k) => s.neurolane('sweep', '--part', String(k)));
  for (const n of ['b', 'c', 'd']) assert.equal(parts.filter((t) => t.includes(`pay_${n}`)).length, 1, 'each file in exactly one part');
  assert.match(s.neurolane('sweep', '--split'), /Nothing to divide/);
  assert.match(s.neurolane('sweep', 'app/none.py'), /not found: app\/none\.py/);
});

test('habits --ok: an answered question stays closed until its function changes', () => {
  const s = sandbox(); seed(s);
  fs.mkdirSync(path.join(s.dir, 'app'), { recursive: true });
  const f = path.join(s.dir, 'app/states.py'), code = "class S:\n    IS_A = 'a'\n    IS_B = 'b'\n\ndef live(x):\n    return x.state in (S.IS_A, S.IS_B, S.IS_A)\n";
  fs.writeFileSync(f, code); s.git('add', '-A'); s.git('commit', '-qm', 'code');
  assert.match(s.neurolane('habits', '--scan', 'app'), /listed twice/);
  assert.match(s.neurolane('habits', '--ok', 'app/states.py:6', 'kept for clarity'), /Noted for 1/);
  assert.doesNotMatch(s.neurolane('habits', '--scan', 'app'), /listed twice/);
  fs.writeFileSync(f, code.replace('return x', 'return not x'));
  assert.match(s.neurolane('habits', '--scan', 'app'), /listed twice/);
});

test('review --split: a release is cut into parts, each change with the unchanged code that relies on it', () => {
  const s = sandbox();
  s.neurolane('init', '--vision', 'v');
  const put = (f, t) => { fs.mkdirSync(path.dirname(path.join(s.dir, f)), { recursive: true }); fs.writeFileSync(path.join(s.dir, f), t); };
  put('app/store.py', 'def load_row(row):\n    return {"row_title": row[0], "size": int(row[1])}\n\n\ndef keep(x):\n    return x\n');
  put('app/changes.py', 'def total(a, b):\n    return a + b\n');
  put('app/page.py', 'from app.store import load_row\n\n\ndef show_page(row):\n    data = load_row(row)\n    return data["row_title"].upper()\n');
  s.git('add', '-A'); s.git('commit', '-qm', 'base');
  put('app/store.py', 'def load_row(row):\n    return {"name": row[0], "size": int(row[1])}\n\n\ndef keep(x: int) -> int:\n    return x\n');
  put('app/changes.py', 'def total(a, b):\n    return a - b\n');
  s.git('add', '-A'); s.git('commit', '-qm', 'release');
  assert.match(s.neurolane('review', '--split', '1', '--base', 'HEAD~1'), /^2 changed places against HEAD~1, in 1 part/); // the added types change nothing
  assert.match(s.neurolane('review', '--left'), /part 1: 2 of 2 not shown: app\/changes\.py/);
  const p = s.neurolane('review', '--part', '1');
  assert.match(p, /return a - b/);
  assert.match(p, /uses of load_row:\n {4}app\/page\.py:5/);
  assert.match(p, /no longer here, still used: row_title\n {4}app\/page\.py:6/);
  assert.match(p, /this was the last page/);
  assert.match(s.neurolane('review', '--part', '1'), /Part 1 is done/);
  assert.match(s.neurolane('review', '--left'), /Every changed place was shown/);
});

test('tables: what a table promises beside every place that touches its records', () => {
  const s = sandbox();
  s.neurolane('init', '--vision', 'v');
  const put = (f, t) => { fs.mkdirSync(path.dirname(path.join(s.dir, f)), { recursive: true }); fs.writeFileSync(path.join(s.dir, f), t); };
  put('app/base.py', 'from django.db import models\n\n\nclass Stored(models.Model):\n    made_at = models.DateTimeField()\n');
  put('app/models.py', 'from django.db import models\nfrom app.base import Stored\n\n\nclass Member(Stored):\n    """Someone."""\n    email = EmailField(unique=True)\n\n    class Meta:\n        ordering = ["email"]\n\n    def clean(self):\n        return 1\n\n\nclass Loan(Stored):\n    member = models.ForeignKey(Member, on_delete=models.CASCADE)\n');
  put('app/api.py', 'from app.models import Member\n\n\nclass MemberForm(forms.Form):\n    email = forms.EmailField()\n\n\nclass MemberView(View):\n    queryset = Member.objects.all()\n\n\ndef join(email):\n    return Member.objects.create(email=email)\n\n\ndef leave(email):\n    found = Member.objects.get(email=email)\n    found.delete()\n');
  put('store/schema.sql', 'CREATE TABLE audit (\n  id integer primary key,\n  who text not null\n);\n');
  put('app/log.go', 'package app\n\nfunc Log(who string) {\n\tdb.Exec("INSERT INTO audit (who) VALUES (?)", who)\n}\n');
  s.git('add', '-A'); s.git('commit', '-qm', 'base');
  const all = s.neurolane('tables');
  assert.match(all, /^4 tables/); // the form stores nothing
  assert.match(all, /Member \(1\): 1 \/ 0 \/ 1, opened by MemberView/);
  const p = s.neurolane('tables', 'Member', 'audit');
  assert.match(p, /also has what Stored app\/base\.py:4 declares/);
  assert.match(p, /email = EmailField\(unique=True\)/);
  assert.match(p, /pointed at by: Loan \(member = models\.ForeignKey\(Member, on_delete=models\.CASCADE\)\)/);
  assert.match(p, /made by: app\/api\.py: join:12/);
  assert.match(p, /changed by: no direct place found, see what opens it/);
  assert.match(p, /removed by: app\/api\.py: leave:16/);
  assert.match(p, /made by: app\/log\.go: Log:3/);
});

test('probe: three passes file suspicions, a judge gets each with its code, the report names what nobody read', () => {
  const s = sandbox();
  s.neurolane('init', '--vision', 'v');
  const put = (f, t) => { fs.mkdirSync(path.dirname(path.join(s.dir, f)), { recursive: true }); fs.writeFileSync(path.join(s.dir, f), t); };
  put('app/pay.py', 'def due(order, days=30):\n    """When."""\n    total = order.total\n    if order.paid:\n        return 0\n    return total / days\n');
  put('app/api.py', 'from app.pay import due\n\n\ndef show(order):\n    return due(order)\n');
  s.git('add', '-A'); s.git('commit', '-qm', 'old');
  put('app/pay.py', 'def due(order, days=30):\n    """When."""\n    total = order.total\n    return total / days\n');
  s.git('add', '-A'); s.git('commit', '-qm', 'new');
  assert.throws(() => s.neurolane('probe', 'pass', 'a'), /No probe is open/);
  assert.match(s.neurolane('probe', 'start', '--base', 'HEAD~1'), /in 1 parts[\s\S]*start 3 readers/);
  const page = s.neurolane('probe', 'pass', 'a');
  assert.match(page, /- .*if order\.paid/); // what the change took away
  assert.match(page, /app\/api\.py/); // and who relies on it
  assert.match(s.neurolane('probe', 'pass', 'a'), /You are done: all 1 pages/);
  assert.throws(() => s.neurolane('probe', 'suspect', 'app/none.py:1', 'x'), /No file app\/none\.py/);
  s.neurolane('probe', 'suspect', 'app/pay.py:4', 'A paid order is billed again', '--why', 'the paid check is gone', '--by', 'a');
  s.neurolane('probe', 'suspect', 'app/api.py:5', 'The order may be missing', '--why', 'no check', '--by', 'a');
  const both = ['1/2', '2/2'].map((x) => s.neurolane('probe', 'judge', '--share', x)).join('\n');
  assert.equal(both.match(/== \d+\. app\/pay\.py/g).length, 1); // one judge has it, not both
  const j = s.neurolane('probe', 'judge');
  assert.match(j, /A paid order is billed again[\s\S]*before the change:[\s\S]*if order\.paid/);
  assert.match(s.neurolane('probe', 'report'), /2 suspicions, 0 real[\s\S]*Not read to the end: pass b 0 of 1 pages, pass c 0 of 1 pages[\s\S]*Without a verdict: 1, 2/);
  assert.throws(() => s.neurolane('probe', 'verdict', '1', 'maybe', 'x'), /A verdict is a number/);
  s.neurolane('probe', 'verdict', '1', 'real', 'paid orders get a bill', '2', 'no', 'every caller passes one');
  s.neurolane('probe', 'pass', 'b'); s.neurolane('probe', 'pass', 'c');
  assert.match(s.neurolane('probe', 'judge'), /Every suspicion has a verdict \(2\)/);
  assert.match(s.neurolane('probe', 'report'), /1 real, 0 older than the change, 1 refuted, 0 open[\s\S]*app\/pay\.py:4 due: paid orders get a bill[\s\S]*Every page was read in all three passes/);
});

test('probe of the product: code stands beside the table it works on', () => {
  const s = sandbox();
  s.neurolane('init', '--vision', 'v');
  const put = (f, t) => { fs.mkdirSync(path.dirname(path.join(s.dir, f)), { recursive: true }); fs.writeFileSync(path.join(s.dir, f), t); };
  put('app/models.py', 'from django.db import models\n\n\nclass Member(models.Model):\n    email = models.EmailField(unique=True)\n    nickname = models.TextField()\n');
  put('app/api.py', 'from app.models import Member\n\n\ndef join(email, nickname):\n    if not email:\n        raise ValueError(email)\n    return Member.objects.create(email=email)\n');
  s.git('add', '-A'); s.git('commit', '-qm', 'base');
  assert.match(s.neurolane('probe', 'start'), /start 3 readers/);
  assert.match(s.neurolane('probe', 'pass', 'c'), /== TABLE Member app\/models\.py:4[\s\S]*nickname[\s\S]*== app\/api\.py[\s\S]*objects\.create\(email=email\)[\s\S]*What is missing leaves no trace/);
});

test('probe keeps what was read and refuted, and starts the next run where the code moved', () => {
  const s = sandbox();
  s.neurolane('init', '--vision', 'v');
  const put = (f, t) => { fs.mkdirSync(path.dirname(path.join(s.dir, f)), { recursive: true }); fs.writeFileSync(path.join(s.dir, f), t); };
  const big = (n) => `def ${n}(x):\n${Array.from({ length: 160 }, (_, i) => `    x = call_${n}_${i}(x, "some words to fill the page with", ${i})\n`).join('')}    return x\n`;
  for (const n of ['alpha', 'bravo', 'delta', 'gamma', 'omega']) put(`app/${n}.py`, big(n));
  put('app/client.py', '# This class is auto generated by OpenAPI Generator\n# Do not edit the class manually.\ndef written_by_a_tool(x):\n    return x\n');
  put('app/rate.py', 'def rate_of(order):\n    if order.vip:\n        return 0\n    return 5\n\n\ndef rate_text(rate):\n    return str(rate)\n');
  put('app/bill.py', 'from app.rate import rate_of\n\n\ndef bill_for(order):\n    return order.total * rate_of(order)\n');
  s.git('add', '-A'); s.git('commit', '-qm', 'one');
  const all = (l) => { const out = []; for (;;) { const t = s.neurolane('probe', 'pass', l); if (/^You are done/.test(t)) return out; out.push(t); } };
  assert.doesNotMatch(s.neurolane('probe', 'start', '--all'), /earlier run/);
  const [a, b] = [all('a'), all('b')]; assert.ok(a.length > 2); assert.notEqual(a[0], b[0]); // each starts elsewhere
  assert.equal(new Set(a.map((t) => t.split('\n')[0])).size, a.length); // and leaves nothing out
  assert.doesNotMatch(a.join('\n'), /written_by_a_tool/);
  all('c');
  s.neurolane('probe', 'suspect', 'app/rate.py:3', 'Anyone can be vip', '--why', 'no check', '--by', 'b');
  s.neurolane('probe', 'suspect', 'app/rate.py:8', 'The percent sign is missing', '--why', 'plain str', '--by', 'b');
  s.neurolane('probe', 'suspect', 'app/bill.py:5', 'A missing order crashes', '--why', 'no check', '--by', 'a');
  s.neurolane('probe', 'verdict', '1', 'real', 'the form sets it', '2', 'real', 'the page shows a bare number', '3', 'no', 'every caller has one');
  const kept = s.neurolane('probe', 'report').match(/brain\/checks\/\S+\.jsonl/)[0], text = fs.readFileSync(path.join(s.dir, kept), 'utf8');
  assert.match(text, /"fn":"app\/bill\.py#bill_for"[^\n]*"looks":"abc"/); assert.match(text, /every caller has one/);
  assert.doesNotMatch(text, /Anyone can be vip/); // an unfixed weakness is not committed
  s.git('add', '-A'); s.git('commit', '-qm', 'kept');

  // Nothing changed: all of it is read again, with what is known said beside it.
  assert.match(s.neurolane('probe', 'start', '--all'), /From 1 earlier run: of the functions here 0 changed[^\n]*0 were never read/);
  const again = all('a'); assert.equal(again.length, a.length);
  assert.match(again.join('\n'), /refuted earlier, app\/bill\.py#bill_for: A missing order crashes \| because every caller has one/);
  assert.match(again.join('\n'), /already confirmed, app\/rate\.py#rate_of: Anyone can be vip/);

  // The rate changes: it comes first, with what it was, and the answer about the bill that uses it lapses.
  put('app/rate.py', 'def rate_of(order):\n    return 5\n\n\ndef rate_text(rate):\n    return str(rate)\n');
  s.git('add', '-A'); s.git('commit', '-qm', 'two');
  assert.match(s.neurolane('probe', 'start', '--all'), /1 changed since they were read, 1 use something that changed/);
  const first = s.neurolane('probe', 'pass', 'a');
  assert.match(first, /changed since they were last read: app\/rate\.py#rate_of/);
  assert.match(first, /what changed:\n[\s\S]*- +if order\.vip/);
  assert.doesNotMatch(first, /A missing order crashes|Anyone can be vip/);

  // Code that moves after the verdicts regroups the suspicions, and must not swap what was said of them.
  s.neurolane('probe', 'suspect', 'app/rate.py:2', 'The rate ignores the order', '--why', 'a bare 5', '--by', 'a');
  s.neurolane('probe', 'suspect', 'app/rate.py:6', 'The percent sign is missing', '--why', 'plain str', '--by', 'a');
  s.neurolane('probe', 'suspect', 'app/bill.py:5', 'A missing order crashes', '--why', 'no check', '--by', 'a');
  s.neurolane('probe', 'verdict', '1', 'no', 'one rate for all', '2', 'no', 'the page adds it', '3', 'no', 'every caller has one');
  const last = path.join(s.dir, s.neurolane('probe', 'report').match(/brain\/checks\/\S+\.jsonl/)[0]), was = fs.readFileSync(last, 'utf8');
  assert.match(was, /"text":"The percent sign is missing[^\n]*the page adds it/);
  put('app/rate.py', `def first(x):\n${'    x += 1\n'.repeat(12)}    return x\n\n\n${fs.readFileSync(path.join(s.dir, 'app/rate.py'), 'utf8')}`);
  s.neurolane('probe', 'start', '--all');
  assert.equal(fs.readFileSync(last, 'utf8'), was);
});

test('checks run: failing on both versions is an old bug, failing only now a regression', () => {
  const s = sandbox();
  s.neurolane('init', '--vision', 'v');
  const put = (f, t) => fs.writeFileSync(path.join(s.dir, f), t);
  put('m.mjs', 'export const one = () => 1, two = () => 3;\n'); s.git('add', '-A'); s.git('commit', '-qm', 'old');
  put('m.mjs', 'export const one = () => 0, two = () => 3;\n'); s.git('add', '-A'); s.git('commit', '-qm', 'new');
  put('try.mjs', 'import { one, two } from "./m.mjs";\nlet bad = 0;\nfor (const [n, ok] of [["one", one() === 1], ["two", two() === 2], ["three", true]]) { if (!ok) { bad = 1; console.log(`FAILED ${n}`); } }\nprocess.exit(bad);\n');
  const r = s.neurolane('checks', 'run', 'node try.mjs', '--with', 'try.mjs', '--base', 'HEAD~1');
  assert.match(r, /fail only now, passed on HEAD~1 \(regressions\): one\n/);
  assert.match(r, /fail on both .*: two\n/);
  assert.match(s.neurolane('checks', 'run'), /fail now: one, two/); // kept
  assert.equal(s.git('worktree', 'list').trim().split('\n').length, 1);
});

test('rules --titles: the agent chooses from every rule, reads several at once, and is told so once', () => {
  const s = sandbox();
  s.neurolane('init', '--vision', 'v');
  s.neurolane('add', 'concept.r001-swap', '--kind', 'concept', '--title', 'Serials in capitals', '--parent', 'vision', '--summary', 'Applies when serials are stored.', '--on-fire', 'Store serials upper-case.');
  s.neurolane('add', 'concept.no-robots', '--kind', 'concept', '--title', 'No robots', '--parent', 'vision', '--summary', 'Applies when mails are sent.', '--on-fire', 'Robots get no mail.');
  const list = s.neurolane('rules', '--titles');
  assert.match(list, /^r001 Serials in capitals$/m);
  assert.match(list, /^no-robots$/m); // the title says nothing the name doesn't
  const read = s.neurolane('read', 'r001', 'concept.no-robots', 'nope');
  assert.match(read, /concept\.r001-swap: Store serials upper-case\.[\s\S]*concept\.no-robots: Robots get no mail\.[\s\S]*nope: no such note/);
  assert.match(s.neurolane('rules', '--titles', '--chars', '30'), /page 1 of \d+.*Next: rules --titles --page 2/);
  const ask = { session_id: 'a', prompt: 'add a swap function for broken panels' };
  assert.doesNotMatch(s.hook('prompt', ask).stdout, /rules --titles/); // few rules: the notes can show them
  for (let i = 0; i < 41; i++) fs.writeFileSync(path.join(s.dir, `brain/nodes/concept.x${i}-rule.md`), `---\nid: concept.x${i}-rule\nkind: concept\ntitle: Rule ${i}\nparent: vision\nlifecycle: active\nsummary: Applies when ${i}.\n---\n`);
  assert.match(s.hook('prompt', ask).stdout, /The team has \d+ rules[\s\S]*rules --titles/);
  assert.doesNotMatch(s.hook('prompt', ask).stdout, /The team has/);
  assert.doesNotMatch(s.hook('prompt', { session_id: 'b', prompt: 'where is the mail server set?' }).stdout, /The team has/);
});

test('rules: a fact brings up the code it is about and stays checked until that code changes', () => {
  const s = sandbox(); seed(s);
  fs.mkdirSync(path.join(s.dir, 'app'), { recursive: true });
  const f = path.join(s.dir, 'app/mail.py');
  fs.writeFileSync(f, `def tell_all(page):\n    """Mail everyone who asked for it."""\n    for s in subs(page, wants_mail=True):\n        send(s)\n\ndef tell_editors(page):\n    for s in subs(page):\n        send_if(s.wants_mail, s)\n\ndef close_page(page):\n    page.open = False\n    page.save()\n    return page\n`);
  s.git('add', '-A'); s.git('commit', '-qm', 'code');
  s.neurolane('add', 'concept.mail-rules', '--kind', 'concept', '--parent', 'vision', '--summary', 'Mail rules', '--on-fire', 'See facts.', '--terms', 'mail');
  s.neurolane('fact', 'concept.mail-rules', 'Nobody who switched `wants_mail` off gets mail @tell_all');
  const page = s.neurolane('rules');
  assert.match(page, /# 1\. Nobody who switched/);
  assert.match(page, /def tell_all/);
  assert.match(page, /def tell_editors/, 'found by the name the rule mentions');
  assert.match(page, /"" Mail everyone who asked for it/);
  assert.doesNotMatch(page, /close_page/);
  assert.match(s.neurolane('rules'), /# 1\. Nobody/, 'shown is not checked');
  const list = s.neurolane('rules', '--for', 'app');
  assert.match(list, /== app\/mail\.py\n1 tell_all: Nobody who switched/); assert.doesNotMatch(list, /send\(s\)/, 'no code');
  assert.match(s.neurolane('rules', '--for', 'other'), /No rule is about this code/);
  assert.match(s.neurolane('rules', '--kept', '1'), /All rules are checked: 1 of 1/);
  assert.match(s.neurolane('rules', '--gaps'), /close_page/);
  assert.doesNotMatch(s.neurolane('rules', '--gaps'), /tell_all/);
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('subs(page, wants_mail=True)', 'subs(page)'));
  assert.match(s.neurolane('rules'), /# 1\. Nobody/, 'its code changed, so the rule is open again');
});

test('rules: `Type.method` finds a method written outside its type, not its namesake', () => {
  const s = sandbox(); seed(s);
  fs.writeFileSync(path.join(s.dir, 'code.go'), 'package app\n\nfunc (c *Code) IsExpired() bool {\n\tif c.Until == 0 {\n\t\treturn true\n\t}\n\treturn c.Until < now()\n}\n\nfunc (k *Key) IsExpired() bool {\n\tif k.Until == 0 {\n\t\treturn false\n\t}\n\treturn k.Until < now()\n}\n');
  s.git('add', '-A'); s.git('commit', '-qm', 'code');
  s.neurolane('add', 'concept.codes', '--kind', 'concept', '--parent', 'vision', '--summary', 'Codes', '--on-fire', 'See facts.', '--terms', 'codes');
  s.neurolane('fact', 'concept.codes', 'A code works for ten minutes @Code.IsExpired');
  const page = s.neurolane('rules');
  assert.match(page, /c \*Code/); assert.doesNotMatch(page, /k \*Key/);
});
