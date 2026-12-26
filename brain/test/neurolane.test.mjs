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
  fs.cpSync(SRC, path.join(dir, 'brain'), { recursive: true, filter: (p) => !/[/\\](nodes|lanes|_archive|\.state|test)([/\\]|$)/.test(p.slice(SRC.length)) && !/(schema\.yaml|synapses\.yaml|rules\.jsonl|index\.json|receptors\.json|viewer\.html)$/.test(p) });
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
  assert.match(ctx, /No change lane is open/);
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
  for (const f of ['CLAUDE.md', 'GEMINI.md']) assert.match(fs.readFileSync(path.join(s.dir, f), 'utf8'), /change lane \(mandatory\)/);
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

test('a session starts with the brain map, and a subagent gets the request\'s neurons', () => {
  const s = sandbox();
  assert.equal(s.hook('session', { session_id: 'a' }).stdout, '', 'no brain, no primer');
  seed(s);
  const start = ctx(s.hook('session', { session_id: 'a', source: 'startup' }));
  assert.match(start, /neurolane brain: \d+ neurons/);
  assert.match(start, /every task/);
  assert.match(start, /domain\.accounts/);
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
  assert.equal(s.hook('pre-search', { session_id: 'b', tool_name: 'Grep', tool_input: { pattern: 'validateSignup' } }).stdout, '', 'not twice in a row');
  assert.equal(s.hook('pre-search', { session_id: 'b', tool_name: 'Grep', tool_input: { pattern: 'zebra' } }).stdout, '', 'nothing covers it');
  assert.match(ctx(hookAs(s, 'codex', 'pre-search', { session_id: 'c', tool_name: 'Bash', tool_input: { command: 'grep -rn signup src' } })), /story\.signup|be\.signup-validator/);
  assert.equal(hookAs(s, 'codex', 'pre-search', { session_id: 'c', tool_name: 'Bash', tool_input: { command: 'ls -la' } }).stdout, '');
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
  assert.match(added, /@checkPassword#v2\.[0-9a-f]{8}/);
  assert.match(s.read('be.signup-validator'), /facts:\s+(- |\[)"?passwords need 12 or more characters @checkPassword#v2\.[0-9a-f]{8}/);
  assert.doesNotMatch(s.neurolane('ask', 'how long must passwords be'), /code changed since/);
  const f = path.join(s.dir, 'src/server/validators/signup.ts');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('>= 12', '>= 8'));
  assert.match(s.neurolane('ask', 'how long must passwords be'), /fact passwords need 12 or more characters @checkPassword\s+\(code changed since this was written: checkPassword changed at src\/server\/validators\/signup\.ts:11\)/);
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
  assert.match(add('signup rules live here @src/server/validators/signup.ts.'), /@src\/server\/validators\/signup\.ts#v2\.[0-9a-f]{8}\./);
  assert.match(add('minimum is 12 @src/server/validators/Policy.java:minLength'), /Policy\.java:minLength#v2\.[0-9a-f]{8}/);
  assert.match(add('maximum is 64 @Policy.maxLength()'), /@Policy\.maxLength#v2\.[0-9a-f]{8}/);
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
  assert.match(add('twelve is the minimum @Policy#compute'), /@Policy#compute#v2\.[0-9a-f]{8}(\s|$)/, 'member kept whole, stamped once');
  assert.match(add('tokens last a day @src/server/application.properties:jwt.expiration'), /:jwt\.expiration#v2\.[0-9a-f]{8}/);
  assert.doesNotMatch(add('x @src/server/application.properties:jwt.expiration'), /Not found/);
  // A stamp from before 0.7.0 (no version) is neither ok nor stale.
  const f = path.join(s.dir, 'brain/nodes/be.signup-validator.md');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/@Policy#compute#v2\.[0-9a-f]{8}/, '@Policy#compute#abcdef12'));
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

// ---------- links between functions, and the wider answer ----------
async function linksOf(files) {
  const { scanText } = await import('../engine/codeindex.mjs');
  const { scanLinks, resolveLinks } = await import('../engine/calls.mjs');
  const code = { files: {} }, scans = {};
  for (const [f, text] of Object.entries(files)) { code.files[f] = { syms: scanText(text, f) }; scans[f] = scanLinks(text, f, code.files[f].syms); }
  const name = (f, l) => (l ? code.files[f].syms.find((s) => s.line === l && s.kind !== 'file').name : 'file');
  return resolveLinks(code, scans).map(([ff, fl, tf, tl, how, kind]) => `${ff}:${name(ff, fl)} ${kind === 'call' ? '->' : kind} ${tf}:${name(tf, tl)}${how === 'exact' ? '' : '?'}`);
}

test('links follow imports, re-exports, self and known types, not the name alone', async () => {
  const js = await linksOf({
    'src/cart.ts': 'export class Cart {\n  total(): number {\n    return this.sum();\n  }\n  sum = (x?: number): number => {\n    return 1;\n  };\n}\n',
    'src/index.ts': "export { Cart as Basket } from './cart';\nexport * from './tax';\n",
    'src/tax.ts': 'export const addTax = (\n  n: number,\n): number => {\n  return n;\n};\n',
    'src/other.ts': 'export function addTax(n) {\n  return n;\n}\nexport class Bill {\n  total() {\n    return 2;\n  }\n}\n',
    'test/cart.test.ts': "import { Basket, addTax } from '../src/index';\n// addTax('in a comment')\ndescribe('cart', () => {\n  it('adds up', () => {\n    const b = new Basket();\n    expect(b.total()).toBe(addTax(1));\n    log('Bill.total()');\n  });\n});\n",
  });
  assert.ok(js.includes('src/cart.ts:total -> src/cart.ts:sum'), js.join('\n'));
  // Calls inside an unnamed function start from it, under the name of the call it is given to.
  assert.ok(js.includes('test/cart.test.ts:it "adds up" -> src/cart.ts:total'), js.join('\n'));
  assert.ok(js.includes('test/cart.test.ts:it "adds up" -> src/tax.ts:addTax'), js.join('\n'));
  assert.ok(!js.some((l) => l.includes('src/other.ts')), 'a same-named definition elsewhere is not linked');
  const py = await linksOf({
    'app/__init__.py': 'from .http import Request\n',
    'app/http.py': 'class Base:\n    def copy(self):\n        return self.replace()\n\n    def replace(self):\n        return self\n\n\nclass Request(Base):\n    def replace(self):\n        return super().replace()\n',
    'app/use.py': 'import json\nfrom app import Request\n\n\ndef send(req: Request, text):\n    text.replace("a", "b")\n    json.loads(text)\n    return req.copy()\n\n\ndef make():\n    r = Request()\n    return r.replace()\n',
  });
  for (const l of ['app/http.py:copy -> app/http.py:replace', 'app/http.py:replace -> app/http.py:replace', 'app/use.py:send -> app/http.py:copy', 'app/use.py:make -> app/http.py:replace']) assert.ok(py.includes(l), `${l}\n${py.join('\n')}`);
  assert.ok(!py.some((l) => l.startsWith('app/use.py:send') && l.endsWith('replace')), 'text.replace() is not Request.replace()');
});

test('links work across a Go package and a Java package, and names like constructor are safe', async () => {
  const go = await linksOf({
    'srv/a.go': 'package srv\n\ntype Server struct {\n\tpool *Pool\n}\n\nfunc (s *Server) Run() {\n\ts.pool.Take()\n\thelper()\n}\n',
    'srv/b.go': 'package srv\n\ntype Pool struct{}\n\nfunc (p *Pool) Take() {\n}\n\nfunc helper() {\n}\n',
  });
  assert.ok(go.includes('srv/a.go:Run -> srv/b.go:Take') && go.includes('srv/a.go:Run -> srv/b.go:helper'), go.join('\n'));
  const java = await linksOf({
    'src/main/java/a/Repo.java': 'package a;\n\npublic class Repo {\n    public Order find(String id) {\n        return null;\n    }\n}\n',
    'src/main/java/a/Service.java': 'package a;\n\npublic class Service {\n    private final Repo repo;\n\n    public Order load(String id) {\n        return repo.find(id);\n    }\n}\n',
  });
  assert.ok(java.includes('src/main/java/a/Service.java:load -> src/main/java/a/Repo.java:find'), java.join('\n'));
  // A name that is also a property of every object, and a field whose type depends on itself.
  await linksOf({ 'src/x.ts': 'export class A {\n  constructor(private constructor: B) {\n    this.next = this.next.step();\n    constructor.toString();\n  }\n}\n' });
});

test('ask lists up to 40 more places grouped by file, with links and the tests that reach them', () => {
  const s = sandbox(); seedCode(s);
  fs.writeFileSync(path.join(s.dir, 'src/server/reset.ts'), 'import { checkPassword } from "./validators/signup";\n\nexport function applyReset(token, pw) {\n  return checkPassword(pw);\n}\n');
  fs.mkdirSync(path.join(s.dir, 'test'), { recursive: true });
  fs.writeFileSync(path.join(s.dir, 'test/signup.test.ts'), 'import { checkPassword } from "../src/server/validators/signup";\n\ntest("short", () => {\n  checkPassword("x");\n});\n');
  const out = s.neurolane('ask', 'how is the password length checked');
  assert.match(out, /link checkPassword <- .*applyReset src\/server\/reset\.ts:4/);
  assert.match(out, /more src\/server\/reset\.ts: 3 applyReset/); // no word of the question is in it: the link leads there
  assert.match(out, /test test\/signup\.test\.ts/);
  assert.doesNotMatch(s.neurolane('ask', 'how is the password length checked', '--places', '1'), /more /);
  assert.doesNotMatch(s.neurolane('ask', 'why must passwords be long'), /more /);
  const json = JSON.parse(s.neurolane('ask', 'how is the password length checked', '--json'));
  assert.ok(json.places.some((p) => p.name === 'applyReset' && p.line === 3));
});

test('JavaScript definitions with types, over several lines, or without semicolons are found with their range', async () => {
  const { scanText } = await import('../engine/codeindex.mjs');
  const syms = scanText('export class Ctx {\n  header = (name: string): void => {\n    set(name)\n  }\n  json(\n    body: unknown,\n  ): Response {\n    return go(body)\n  }\n}\nconst pick = (a: string): string => a.trim()\nconst wide = (\n  a: string,\n): string => {\n  local = () => a\n  return a\n}\nrun(\n  pick,\n)\n', 'src/c.ts');
  const at = (n) => { const x = syms.find((y) => y.name === n); return x && [x.kind, x.line, x.end]; };
  assert.deepEqual([at('header'), at('json'), at('pick'), at('wide'), at('local'), at('run')], [['method', 2, 4], ['method', 5, 9], ['function', 11, 11], ['function', 12, 17], undefined, undefined]);
  const re = scanText("const cut = (s) => s.split(/[(\\/]|\"/).map((x) => x);\nexport function next() {\n  return '=/' + 1;\n}\n", 'src/r.js');
  assert.deepEqual(re.filter((x) => x.kind !== 'file').map((x) => [x.name, x.line, x.end]), [['cut', 1, 1], ['next', 2, 4]]);
});

test('type parameters over several lines and long Python signatures keep the right range', async () => {
  const { scanText } = await import('../engine/codeindex.mjs');
  const defs = (t, f) => Object.fromEntries(scanText(t, f).slice(1).map((x) => [x.name, [x.line, x.end]]));
  const ts = defs(`export class A {
  public create<
    T extends { a: string; b: number } = X,
    C extends (x: T) => void = Y,
  >(
    a: T,
  ): B {
    if (a < 3) { go(a); }
    return compare<T>(a);
  }
  run() {
    foo<
      T
    >(3);
  }
}
export async function load<T extends { id: string }>(
  x: T,
): Promise<T> {
  return x;
}
`, 'a.ts');
  assert.deepEqual(ts, { A: [1, 16], create: [2, 10], run: [11, 15], load: [17, 21] }, 'braces in type parameters are not the body; a call with type arguments is not a definition');
  const py = defs('class C:\n    async def f(\n        self,\n        a: int = 1,  # a (\n    ) -> None:\n        self.g()\n        return 1\n\n    def g(self): return 1\n', 'a.py');
  assert.deepEqual(py, { C: [1, 9], f: [2, 7], g: [9, 9] }, '`) -> None:` does not end the function');
});

// ---------- learned rules, session memory, other repos ----------
const files = (s, map) => { for (const [f, t] of Object.entries(map)) { fs.mkdirSync(path.dirname(path.join(s.dir, f)), { recursive: true }); fs.writeFileSync(path.join(s.dir, f), t); } };
const context = (r) => (r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : '');
// The same small shop in three languages: nothing about learning or reach may depend on which one it is.
const SHOPS = {
  'pay.py': { pay: 'def charge(order, amount):\n    """Takes the money."""\n    total = order.total\n    return total - amount\n\n\ndef unrelated(x):\n    y = x\n    return y\n', shop: 'from pay import charge\n\n\ndef checkout(cart):\n    order = cart.order\n    return charge(order, 1)\n', other: 'shop.py' },
  'pay.ts': { pay: 'export function charge(order, amount) {\n  const total = order.total;\n  return total - amount;\n}\n\nexport function unrelated(x) {\n  const y = x;\n  return y;\n}\n', shop: 'import { charge } from "./pay";\n\nexport function checkout(cart) {\n  const order = cart.order;\n  return charge(order, 1);\n}\n', other: 'shop.ts' },
  'pay.go': { pay: 'package shop\n\nfunc charge(order Order, amount int) int {\n\ttotal := order.Total\n\treturn total - amount\n}\n\nfunc unrelated(x int) int {\n\ty := x\n\treturn y\n}\n', shop: 'package shop\n\nfunc checkout(cart Cart) int {\n\torder := cart.Order\n\treturn charge(order, 1)\n}\n', other: 'shop.go' },
};

test('a learned rule reaches the code that calls it, in any language, once a session', () => {
  for (const [pay, x] of Object.entries(SHOPS)) {
    const s = sandbox(); s.neurolane('init', '--vision', 'A shop');
    files(s, { [pay]: x.pay, [x.other]: x.shop, 'docs/money.md': 'A charge is never more than the order total.\n' });
    s.git('add', '-A'); s.git('commit', '-qm', 'shop');
    const out = s.neurolane('learn', '--add', JSON.stringify({ rule: 'An order is never charged more than its total.', at: [`${pay}:charge`], from: ['docs/money.md:1'], why: 'customers lose money' }));
    assert.match(out, /^\+ r[0-9a-f]{7} An order is never charged/, pay);
    s.hook('session', { session_id: 'a', source: 'startup' });
    s.hook('prompt', { session_id: 'a', prompt: 'let people pay in parts' });
    const edit = () => context(s.hook('post-edit', { session_id: 'a', tool_input: { file_path: x.other, new_string: 'cart.' } }));
    const first = edit();
    assert.match(first, /\(assumed\): An order is never charged more than its total\..*calls pay\.\w+:\d+ charge/, pay);
    assert.match(first, /learn --drop r/);
    assert.doesNotMatch(edit(), /never charged more/, 'said once');
    s.hook('session', { session_id: 'a', source: 'compact' });
    assert.match(edit(), /never charged more/, 'said again to a context that lost it');
    assert.doesNotMatch(context(s.hook('post-edit', { session_id: 'b', tool_input: { file_path: pay, new_string: /y :?= x/.exec(x.pay)[0] } })), /never charged more/, 'unlinked code in the same file is left alone');
    assert.match(s.neurolane('ask', 'where does checkout happen'), /rule r\w+ \(assumed\): An order is never charged/, pay);
  }
});

test('learn --add checks what a rule names: code, evidence, repeats and rejected rules', () => {
  const s = sandbox(); s.neurolane('init', '--vision', 'A shop');
  files(s, { 'pay.ts': SHOPS['pay.ts'].pay, 'two.ts': 'export class A {\n  run() {\n    return 1;\n  }\n}\nexport class B {\n  run() {\n    return 2;\n  }\n}\n', 'site/[id]/page.zig': 'fn page() void {}\n' });
  const add = (...r) => spawnSync('node', ['brain/neurolane.mjs', 'learn', '--add'], { cwd: s.dir, input: r.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join('\n'), encoding: 'utf8' });
  const bad = add({ rule: 'No such code.', at: ['pay.ts:nope'] }, { rule: 'No place.' }, { at: ['pay.ts:charge'] }, { rule: 'Run twice is safe.', at: ['two.ts:run'] }, '{"rule": broken}', { rule: 'x '.repeat(400), at: ['pay.ts:charge'] });
  assert.equal(bad.status, 1);
  assert.equal(bad.stdout.match(/^x refused/gm).length, 6, bad.stdout);
  assert.match(bad.stdout, /in 2 places: write two\.ts:A\.run or two\.ts:B\.run/);
  assert.ok(!fs.existsSync(path.join(s.dir, 'brain/rules.jsonl')), 'nothing kept');
  const ok = add({ rule: 'An order is never charged more than its total.', at: ['pay.ts:3'], from: ['gone.md:3', '../../etc/passwd', 'commit 1234567'] }, { rule: 'Running B twice is safe.', at: ['two.ts:B.run'], from: ['two.ts:7'] }, { rule: 'A page is shown only to its owner.', at: ['site/[id]/page.zig'] });
  assert.match(ok.stdout, /evidence not found, left out: gone\.md:3, \.\.\/\.\.\/etc\/passwd, commit 1234567/);
  assert.match(ok.stdout, /\[pay\.ts:charge\] from sense/, 'a line number leads to its function; no evidence is common sense');
  assert.match(ok.stdout, /\[two\.ts:B\.run\]/);
  assert.match(ok.stdout, /\[site\/\[id\]\/page\.zig\]/, 'a language the index does not read takes rules as a file');
  const zig = add({ rule: 'A page never shows a price in the wrong currency.', at: ['site/[id]/page.zig:page'] }, { rule: 'Leaving a page saves nothing by itself.', at: ['site/[id]/page.zig:page'] });
  assert.equal(zig.stdout.match(/^\+ .*\[site\/\[id\]\/page\.zig\]/gm).length, 2, zig.stdout);
  assert.match(add({ rule: 'An order is never charged more than the total.', at: ['pay.ts:charge'], from: ['pay.ts:2'] }).stdout, /^= r\w+ already known/);
  const id = s.neurolane('learn', '--list').match(/(r\w{7}) \(assumed\): An order/)[1];
  assert.match(s.neurolane('learn', '--drop', id, '--note', 'tips are allowed'), /rejected/);
  assert.match(add({ rule: 'An order is never charged more than its total.', at: ['pay.ts:charge'] }).stdout, /was rejected: tips are allowed/);
  assert.doesNotMatch(s.neurolane('learn', '--list'), /An order/);
});

test('a learned rule follows its code: changed, moved, gone, kept, and a broken line', () => {
  const s = sandbox(); s.neurolane('init', '--vision', 'A shop');
  files(s, { 'pay.ts': SHOPS['pay.ts'].pay });
  s.neurolane('learn', '--add', '{"rule":"An order is never charged more than its total.","at":["pay.ts:charge"]}');
  assert.doesNotMatch(s.neurolane('check'), /rule r/);
  files(s, { 'pay.ts': SHOPS['pay.ts'].pay.replace('total - amount', 'total + amount') });
  const id = s.neurolane('check').match(/rule (r\w+) "An order.*its code changed since/)[1];
  s.neurolane('learn', '--keep', id);
  assert.doesNotMatch(s.neurolane('check'), /rule r/);
  assert.match(s.neurolane('learn', '--list'), /\(assumed\)/, 'keeping a rule is not a person confirming it');
  fs.mkdirSync(path.join(s.dir, 'lib')); fs.renameSync(path.join(s.dir, 'pay.ts'), path.join(s.dir, 'lib/pay.ts'));
  assert.match(s.neurolane('learn', '--list'), /lib\/pay\.ts:\d+ charge/);
  fs.rmSync(path.join(s.dir, 'lib/pay.ts'));
  assert.match(s.neurolane('check'), /rule r\w+: its code is gone \(pay\.ts:charge\)/);
  fs.appendFileSync(path.join(s.dir, 'brain/rules.jsonl'), '<<<<<<< HEAD\n');
  assert.match(spawnSync('node', ['brain/neurolane.mjs', 'check'], { cwd: s.dir, encoding: 'utf8' }).stdout, /1 line\(s\) are not a rule/);
  s.neurolane('learn', '--ok', id);
  assert.match(fs.readFileSync(path.join(s.dir, 'brain/rules.jsonl'), 'utf8'), /"confirmed"[\s\S]*<<<<<<< HEAD/, 'a line it cannot read is kept');
});

test('the worksheet gathers code, callers, tests, docs, history and handed-over material, and leaves secrets out', () => {
  const s = sandbox(); s.neurolane('init', '--vision', 'A shop');
  files(s, { 'pay.ts': SHOPS['pay.ts'].pay.replaceAll('charge', 'chargeOrder'), 'shop.ts': SHOPS['pay.ts'].shop.replaceAll('charge', 'chargeOrder'), 'test/pay.test.ts': 'import { chargeOrder } from "../pay";\n\ntest("never above the total", () => {\n  chargeOrder({ total: 1 }, 2);\n});\n', 'docs/money.txt': 'Refunds go through chargeOrder with a negative amount.\n', '.env': 'chargeOrder key hunter2-secret\n' });
  s.git('add', '-Af'); s.git('commit', '-qm', 'Cap chargeOrder at the total');
  const ticket = path.join(s.dir, '..', `${path.basename(s.dir)}-ticket.txt`);
  fs.writeFileSync(ticket, 'Support: chargeOrder took money twice when the page was reloaded.\n');
  const w = s.neurolane('learn', 'pay.ts:chargeOrder', '--from', ticket);
  for (const re of [/## pay\.ts:chargeOrder/, /used by:\n {2}shop\.ts:5 checkout/, /tests:\n {2}test\/pay\.test\.ts:4/, /docs\/money\.txt:1 Refunds go/, /ticket\.txt:1 Support/, /commit [0-9a-f]+ Cap chargeOrder/, /learn --add <<'RULES'/]) assert.match(w, re);
  assert.doesNotMatch(w, /hunter2/);
  assert.match(s.neurolane('learn', '--add', JSON.stringify({ rule: 'Loading a page again never charges twice.', at: ['pay.ts:chargeOrder'], from: [ticket] }), '--from', ticket), /from given /);
  // By itself it goes on to what it hasn't looked at.
  const seen = [s.neurolane('learn', '--count', '1'), s.neurolane('learn', '--count', '1'), s.neurolane('learn', '--count', '1')].map((x) => x.match(/^## (\S+)/m)?.[1] || x.trim().slice(0, 12));
  assert.deepEqual([...seen].sort(), ['Nothing left', 'pay.ts:unrelated', 'shop.ts:checkout']);
  fs.rmSync(ticket);
});

test('learn --run hands the worksheet to any agent command and keeps the rules it returns', () => {
  const s = sandbox(); s.neurolane('init', '--vision', 'A shop');
  files(s, { 'pay.ts': SHOPS['pay.ts'].pay });
  files(s, { 'agent.cjs': 'let t = ""; process.stdin.on("data", (d) => (t += d)).on("end", () => { if (!t.includes("## pay.ts:")) process.exit(3); console.log("Here you go:\\n```json\\n" + JSON.stringify({ rule: "An order is never charged more than its total.", at: ["pay.ts:charge"], from: ["pay.ts:2"] }) + "\\n```"); });\n' });
  assert.match(s.neurolane('learn', 'pay.ts', '--run', 'node agent.cjs'), /Round 1: .*1 new, 0 known, 0 refused/);
  const fail = spawnSync('node', ['brain/neurolane.mjs', 'learn', 'pay.ts:charge', '--run', 'exit 4'], { cwd: s.dir, encoding: 'utf8' });
  assert.equal(fail.status, 1);
  assert.match(fail.stderr, /agent command failed \(exit 4\)/);
});

test('ask names places it listed earlier in one line, only while the context surely holds them', () => {
  const s = sandbox(); seedCode(s);
  const asked = (session, ...a) => execFileSync('node', ['brain/neurolane.mjs', 'ask', ...a], { cwd: s.dir, encoding: 'utf8', env: { ...process.env, NEUROLANE_SESSION: session } });
  fs.writeFileSync(path.join(s.dir, 'src/server/reset.ts'), 'import { checkPassword } from "./validators/signup";\n\nexport function applyReset(token, pw) {\n  return checkPassword(pw);\n}\n');
  const q = 'how is the password length checked';
  asked('x', q);
  assert.match(asked('x', q), /more .*applyReset/, 'no hook told it when the context starts over: nothing is left out');
  s.hook('session', { session_id: 'y', source: 'startup' });
  assert.match(asked('y', q), /more .*applyReset/);
  const again = asked('y', q);
  assert.doesNotMatch(again, /more .*applyReset/);
  assert.match(again, /also \d+ place\(s\) listed earlier, best first: .*applyReset/);
  assert.match(asked('y', '--again', q), /more .*applyReset/);
  s.hook('session', { session_id: 'y', source: 'compact' });
  assert.match(asked('y', q), /more .*applyReset/, 'a compacted context lost them');
  s.hook('subagent', { session_id: 'y' });
  assert.match(asked('y', q), /more .*applyReset/, 'a subagent has seen none of them');
});

test('code edited after a question ranks higher the next time it is asked', () => {
  const s = sandbox(); s.neurolane('init', '--vision', 'A shop');
  files(s, { 'a.ts': '// Shipping cost of a parcel.\nexport function parcelCost(p) {\n  const w = p.weight;\n  return w * 2;\n}\n', 'b.ts': 'export function band(p) {\n  const k = p.kg;\n  return k > 3 ? 9 : 1;\n}\n' });
  const asked = (id) => execFileSync('node', ['brain/neurolane.mjs', 'ask', 'what is the shipping cost of a parcel'], { cwd: s.dir, encoding: 'utf8', env: { ...process.env, NEUROLANE_SESSION: id } });
  s.hook('session', { session_id: 'one', source: 'startup' });
  s.hook('prompt', { session_id: 'one', prompt: 'heavy parcels cost too little' });
  assert.doesNotMatch(asked('one'), /b\.ts/);
  s.hook('post-edit', { session_id: 'one', tool_input: { file_path: 'b.ts', new_string: 'return k > 3 ? 9 : 1;' } });
  assert.match(asked('two'), /at {3}b\.ts:1 band\(\)/);
  assert.match(s.neurolane('ask', '--stats'), /1 definition\(s\) edited, 0 of them named by the answer/);
  assert.equal(s.git('status', '--porcelain', '--', 'brain/.state'), '', 'what one machine learned is not committed');
});

test('ask --repo reads a repo that is not cloned, never runs it, and works offline from the last copy', () => {
  const s = sandbox(); s.neurolane('init', '--vision', 'A shop');
  const far = fs.mkdtempSync(path.join(os.tmpdir(), 'neurolane-far-')), cache = fs.mkdtempSync(path.join(os.tmpdir(), 'neurolane-cache-'));
  const git = (...a) => execFileSync('git', a, { cwd: far, stdio: 'pipe' }).toString().trim();
  git('init', '-q', '-b', 'main'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
  fs.writeFileSync(path.join(far, 'tax.py'), 'def sales_tax(order):\n    rate = order.rate\n    return rate\n');
  fs.symlinkSync('/etc/hostname', path.join(far, 'evil.py'));
  git('add', '-A'); git('commit', '-qm', 'tax');
  const run = (...a) => spawnSync('node', ['brain/neurolane.mjs', 'ask', ...a], { cwd: s.dir, encoding: 'utf8', env: { ...process.env, NEUROLANE_CACHE: cache } });
  const url = `file://${far}`, one = run('--repo', url, 'where is the sales tax worked out');
  assert.match(one.stdout, /at {3}tax\.py:1 sales_tax\(\)/, one.stderr);
  const copy = one.stdout.match(/files in (.+)/)[1].trim();
  assert.ok(!fs.lstatSync(path.join(copy, 'evil.py')).isSymbolicLink(), 'a link in the repo cannot point outside the copy');
  assert.equal(s.git('status', '--porcelain', '--', 'tax.py'), '');
  s.neurolane('eco', 'init', '--service', 'shop'); 
  assert.match(run('--repo', far, 'where is the sales tax worked out').stdout, /tax\.py:1/, 'a folder works too');
  fs.renameSync(far, `${far}-gone`);
  assert.match(run('--repo', url, 'where is the sales tax worked out').stdout, /offline: the copy fetched earlier[\s\S]*tax\.py:1/);
  const bad = run('--repo', 'nobody', 'where is tax');
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /not a peer/);
});

test('build --all goes from nothing to a built brain, one step at a time, and links what calls each other', () => {
  const s = sandbox();
  files(s, { 'src/pay/pay.ts': SHOPS['pay.ts'].pay, 'src/shop/shop.ts': 'import { charge, unrelated } from "../pay/pay";\n\nexport function checkout(cart) {\n  const order = cart.order;\n  return charge(order, 1) + unrelated(2);\n}\n', 'src/odd/tax.zig': 'fn tax() void {}\n', 'demo/try.ts': 'export function demo() {\n  return 1;\n}\n', 'test/pay.test.ts': 'import { charge } from "../src/pay/pay";\ncharge({ total: 1 }, 1);\n', 'README.md': 'A shop.\n' });
  const spec = path.join(s.dir, 'spec.txt'); fs.writeFileSync(spec, 'The charge function must take tips.\n');
  const build = (...a) => s.neurolane('build', '--all', ...a);
  assert.match(build(), /^Step: the vision/);
  const map = build('--vision', 'A shop', '--from', spec);
  assert.match(map, /Step: map the code\. 0 of 4 source files/, 'tests and docs need no note, an unknown language does');
  assert.match(map, /src\/odd|tax\.zig|\.\/\*\*|src\/\*\*/);
  assert.match(build('--skip', 'demo/**'), /0 of 3 source files/);
  const add = (id, p) => s.neurolane('add', id, '--kind', 'impl-be', '--parent', 'vision', '--title', id, '--summary', `The ${id}`, '--paths', p);
  add('be.pay', 'src/pay/**'); add('be.shop', 'src/shop/**');
  assert.match(build(), /2 of 3 source files belong to a neuron[\s\S]*tax\.zig|src\/odd/, 'goes on from what is there');
  add('be.tax', 'src/odd/**');
  const rules = build();
  assert.match(rules, /Linked 1 pair/);
  assert.match(fs.readFileSync(path.join(s.dir, 'brain/synapses.yaml'), 'utf8'), /from: be\.shop\n\s+to: be\.pay/);
  assert.match(rules, /Step: rules for be\.pay[\s\S]*spec\.txt:1 The charge function must take tips/, 'what was handed over is remembered');
  s.neurolane('learn', '--add', '{"rule":"An order is never charged more than its total.","at":["src/pay/pay.ts:charge"]}');
  assert.match(build(), /Step: rules for be\.shop/);
  assert.match(build(), /Step: what you were handed/);
  assert.match(build(), /Step: summaries/);
  s.neurolane('rollup', '--mark', 'vision');
  assert.match(build(), /The brain is built: 5 neurons over all 3 source files, 1 links, 1 rule\(s\), 1 of them assumed/);
  assert.match(build(), /The brain is built/, 'and stays built');
});

test('C and C++ definitions are found whatever their name, return type or layout', async () => {
  const { scanText } = await import('../engine/codeindex.mjs');
  const defs = (t, f) => scanText(t, f).slice(1).map((x) => `${x.kind} ${x.name} ${x.line}-${x.end}`);
  assert.deepEqual(defs(`struct Curl_creds;
CURLcode Curl_auth_get(struct Curl_easy *data,
                       struct Curl_creds *creds)
{
  if(data) { /* } */
    return go("}");
  }
}
static char *dup_name(const char *n)
{
#ifdef A
  if(n) {
#else
  if(!n) {
#endif
    return 0;
  }
  return 0;
}
int later(int a);
static const int sizes[] = { 1, 2 };
typedef struct { int x; } point_t;
`, 'a.c'), ['function Curl_auth_get 2-8', 'function dup_name 9-19', 'class point_t 22-22']);
  assert.deepEqual(defs(`namespace app {
class Cart : public Base {
 public:
  Cart(int n) : n_{n}, m_(0) {}
  int Total() const override { return n_; }
  void Add(int);
};
void Cart::Add(int n) {
  n_ += n;
}
template <typename T>
bool operator==(const T& a, const T& b) {
  return true;
}
}  // namespace app
TEST(CartTest, Adds) {
  Cart c(1);
}
`, 'a.cc'), ['class Cart 2-7', 'method Cart 4-4', 'method Total 5-5', 'method Add 8-10', 'function operator== 12-14', 'function CartTest.Adds 16-18']);
});

test('C++ links lead from a header to the methods and functions defined for it', async () => {
  const cc = await linksOf({
    'src/cart.h': 'class Cart {\n public:\n  void Add(int n);\n  int Total();\n};\nint tax_for(int n);\n',
    'src/cart.cc': '#include "cart.h"\nvoid Cart::Add(int n) {\n  Total();\n}\nint Cart::Total() {\n  return tax_for(1);\n}\nint tax_for(int n) {\n  return n;\n}\n',
    'src/shop.cc': '#include "cart.h"\nvoid Shop(int n) {\n  Cart cart;\n  cart.Add(n);\n  tax_for(n);\n}\n',
  });
  for (const l of ['src/cart.cc:Add -> src/cart.cc:Total', 'src/cart.cc:Total -> src/cart.cc:tax_for', 'src/shop.cc:Shop -> src/cart.cc:Add', 'src/shop.cc:Shop -> src/cart.cc:tax_for']) assert.ok(cc.includes(l), `${l}\n${cc.join('\n')}`);
  assert.ok(!cc.some((l) => l.startsWith('src/cart.h')), `a declaration is not a call\n${cc.join('\n')}`);
});

test('unnamed functions are named by what holds them or the call they are given to, in every language', async () => {
  const { scanText } = await import('../engine/codeindex.mjs');
  const { scanLinks } = await import('../engine/calls.mjs');
  // [file, text, the calls and the definition each one starts from]
  const cases = [
    ['a.js', "app.get('/users', async (req, res) => {\n  loadUsers(req);\n});\nemitter.on('close', function () {\n  cleanUp();\n});\nmodule.exports = function (o) {\n  return buildIt(o);\n};\nconst h = {\n  onOpen: function (e) { openIt(e); },\n  onClose: (e) => {\n    closeIt(e);\n  },\n};\ndescribe('Cart', function () {\n  it('adds', () => {\n    addItem(1);\n  });\n});\n", { loadUsers: 'GET /users', cleanUp: 'emitter.on "close"', buildIt: 'default', openIt: 'onOpen', closeIt: 'onClose', addItem: 'it "adds"' }],
    ['a.ts', 'export default async (c: Ctx): Promise<void> => {\n  await startIt(c);\n};\n', { startIt: 'default' }],
    ['a.go', 'package a\n\nvar handler = func(w W) {\n\tserveIt(w)\n}\n\nvar cmd = &Command{\n\tRun: func(a []string) {\n\t\trunIt(a)\n\t},\n}\n\nfunc outer() {\n\tgo func() {\n\t\tworkIt()\n\t}()\n}\n', { serveIt: 'handler', runIt: 'Run', workIt: 'outer' }],
    ['a.py', 'area = lambda r: compute_area(r)\nOPS = {\n    "add": lambda a, b: add_two(a, b),\n}\n\n\ndef outer(xs):\n    return sorted(xs, key=lambda x: rank_of(x))\n', { compute_area: 'area', add_two: 'add', rank_of: 'outer' }],
    ['a.kt', 'val greet = { name: String ->\n    sayHello(name)\n}\n', { sayHello: 'greet' }],
    ['A.java', 'class A {\n    private final Runnable job = () -> {\n        runJob();\n    };\n    void go() {\n        list.forEach(x -> handleOne(x));\n    }\n}\n', { runJob: 'job', handleOne: 'go' }],
    ['a.rb', 'describe "Cart" do\n  it "adds" do\n    add_item(1)\n  end\nend\nsquare = ->(x) { square_it(x) }\n', { add_item: 'it "adds"', square_it: 'square' }],
    ['a.php', "<?php\nRoute::get('/users', function () {\n    return load_users();\n});\n$triple = fn($x) => triple_it($x);\n", { load_users: 'Route::get "/users"', triple_it: 'triple' }],
    ['a.swift', 'let greet: (String) -> Void = { name in\n    sayHello(name)\n}\n', { sayHello: 'greet' }],
    ['a.cs', 'class A {\n    private readonly Func<int, int> twice = (x) => {\n        return TwiceIt(x);\n    };\n}\n', { TwiceIt: 'twice' }],
    ['a.cpp', 'auto twice = [](int x) {\n  return twice_it(x);\n};\nvoid run() {\n  each(a, [&](int x) { handle_one(x); });\n}\n', { twice_it: 'twice', handle_one: 'run' }],
    ['a.dart', "void main() {\n  test('adds', () {\n    addItem(1);\n  });\n}\n", { addItem: 'test "adds"' }],
    ['a.rs', 'fn run() {\n    items.iter().for_each(|x| handle_one(x));\n}\n', { handle_one: 'run' }],
  ];
  for (const [file, text, want] of cases) {
    const syms = scanText(text, file), sites = scanLinks(text, file, syms).sites;
    for (const [call, from] of Object.entries(want)) {
      const at = sites.find((x) => x[2] === call)?.[0];
      assert.equal(syms.find((s) => s.line === at && s.kind !== 'file')?.name, from, `${file}: ${call}`);
    }
  }
  const cut = scanText("describe('Cart', function () {\n  it('adds', () => {\n    addItem(1);\n  });\n});\n", 'b.js').slice(1);
  assert.deepEqual(cut.map((s) => [s.kind, s.name, s.line, s.end]), [['callback', 'describe "Cart"', 1, 5], ['callback', 'it "adds"', 2, 4]]);
});

// ---------- problems the first full builds found in 0.8.0 ----------
const LEAK = /zq7secret/;
test('secrets are hidden by name or by look, in any format, and nothing else is', async () => {
  const { redact } = await import('../engine/redact.mjs');
  const hidden = {
    '.bot.json': ['  "token": "123456789:zq7secretAbCd",', '{"bot":{"botToken":"zq7secret-x","chat":1}}', '{"note":"zq7secretA8f3K2m9Q4x7B1c6D5"}', '"password": "my zq7secret phrase",'],
    'a.yml': ['password: zq7secret and more', 'db_password: |\n  zq7secret\n  zq7secret\nnext: 1', '- name: DB_PASSWORD\n  value: zq7secret', 'url: postgres://bob:zq7secret@db/x', '{user: a, password: zq7secret, b: c}'],
    'a.xml': ['<password>zq7secret</password>', '<add key="ApiToken" value="zq7secret"/>', '<add cs="Server=x;Password=zq7secret;Db=y"/>'],
    'a.properties': ['spring.datasource.password=zq7secret'],
    '.npmrc': ['//r.org/:_authToken=zq7secret'],
    Dockerfile: ['ENV DB_PASS=zq7secret'],
    'a.sh': ['export API_TOKEN=zq7secret'],
    'a.ts': ['const password: string = "zq7secret";', 'const t = process.env.BOT_TOKEN || "zq7secret";', 'headers.set("X-Api-Key", "zq7secret")', 'fetch(u, { headers: { Authorization: "Bearer zq7secret" } })'],
    'a.py': ['os.environ.get("DB_PASSWORD", "zq7secret")', 'def f(password="zq7secret"):'],
    'a.go': ['token := "zq7secret"'],
    'a.sql': ["ALTER USER x IDENTIFIED BY 'zq7secret'"],
    'a.md': ['Log in with password: zq7secret and go', 'API key: `zq7secret`', 'curl --token zq7secret x', '-----BEGIN RSA PRIVATE KEY-----\nzq7secret\nzq7secret\n-----END RSA PRIVATE KEY-----'],
  };
  for (const [f, list] of Object.entries(hidden)) for (const t of list) {
    const r = redact(t, f);
    assert.doesNotMatch(r, LEAK, `${f}: ${t}`);
    assert.equal(r.split('\n').length, t.split('\n').length, 'line numbers stay right');
  }
  const kept = {
    'a.ts': ['const token = getToken(user);', 'function f(token: string, password: string): void {', 'if (token === "identifier") next();', 'token_budget: 1200, maxTokens = 4096', 'const secret = process.env.SECRET;', 'import x from "../../components/Header2/UserProfileCard3/index"'],
    'a.yml': ['password: ${DB_PASSWORD}', 'max_tokens: 4000'],
    'a.py': ['self.password = password', 'return check(token, "(")'],
    'a.md': ['Password: at least 8 characters, one digit', 'The token expires after 30 minutes.', 'https://x.org/a/commit/1b524053f2a9d7c8e6b5a4f3e2d1c0b9a8f7e6d5'],
  };
  for (const [f, list] of Object.entries(kept)) for (const t of list) assert.equal(redact(t, f), t, f);
  const t0 = Date.now();
  for (const t of ['password'.repeat(40000), 'token: a'.repeat(40000), '"'.repeat(200000), 'a:'.repeat(100000)]) for (const f of ['a.md', 'a.json']) redact(t, f);
  assert.ok(Date.now() - t0 < 5000, 'one very long line does not hang it');
});

test('no worksheet, answer or kept rule carries a secret from config, code, docs or history', () => {
  const s = sandbox(); s.neurolane('init', '--vision', 'A shop');
  files(s, { '.bot.json': '{\n  "chargeOrder": {\n    "botToken": "123456789:zq7secret"\n  }\n}\n',
    'pay.ts': '// chargeOrder signs with apiKey: "zq7secret"\nexport function chargeOrder(order, amount) {\n  const apiKey = "zq7secret";\n  const total = order.total;\n  return send(apiKey, total - amount);\n}\n',
    'shop.ts': 'import { chargeOrder } from "./pay";\nexport function checkout(cart) {\n  const o = cart.order;\n  return chargeOrder(o, { password: "zq7secret" });\n}\n',
    'docs/pay.md': 'To try chargeOrder use password: zq7secret in the test shop.\n' });
  s.git('add', '-Af'); s.git('commit', '-qm', 'chargeOrder: password=zq7secret for the demo');
  const w = s.neurolane('learn', 'pay.ts:chargeOrder');
  for (const re of [/\.bot\.json:1 .*"botToken": "<hidden>"/, /const apiKey = "<hidden>"/, /password: "<hidden>"/, /docs\/pay\.md:1 To try chargeOrder/, /commit \w+ chargeOrder: password=<hidden>/]) assert.match(w, re);
  assert.doesNotMatch(w, LEAK);
  assert.doesNotMatch(s.neurolane('ask', 'where is chargeOrder'), LEAK);
  s.neurolane('learn', '--add', '{"rule":"The demo shop only accepts password: zq7secret1","why":"token=zq7secret","at":["pay.ts:chargeOrder"]}');
  assert.match(fs.readFileSync(path.join(s.dir, 'brain/rules.jsonl'), 'utf8'), /<hidden>/);
  assert.doesNotMatch(fs.readFileSync(path.join(s.dir, 'brain/rules.jsonl'), 'utf8'), LEAK);
});

test('building again adds no more links, and one that was taken out stays out', () => {
  const s = sandbox(); s.neurolane('init', '--vision', 'A shop');
  // One module leans on six others: a build keeps the three it uses most.
  const mods = ['a', 'b', 'c', 'd', 'e', 'f'];
  for (const m of mods) { files(s, { [`src/${m}/${m}.ts`]: `export function ${m}One(x) {\n  const y = x;\n  return y;\n}\nexport function ${m}Two(x) {\n  const y = x;\n  return y;\n}\n` }); }
  files(s, { 'src/hub/hub.ts': `${mods.map((m) => `import { ${m}One, ${m}Two } from "../${m}/${m}";`).join('\n')}\nexport function run(x) {\n${mods.map((m) => `  ${m}One(x);\n  ${m}Two(x);`).join('\n')}\n}\n` });
  for (const m of [...mods, 'hub']) s.neurolane('add', `be.${m}`, '--kind', 'impl-be', '--parent', 'vision', '--title', m, '--summary', `The ${m}`, '--paths', `src/${m}/**`);
  const links = () => (fs.readFileSync(path.join(s.dir, 'brain/synapses.yaml'), 'utf8').match(/from: be\.hub\n\s+to: be\.\w/g) || []).map((x) => x.slice(-4));
  assert.match(s.neurolane('build', '--all'), /Linked 3 pair/);
  const first = links();
  for (let i = 0; i < 3; i++) assert.doesNotMatch(s.neurolane('build', '--all'), /Linked/);
  assert.deepEqual(links(), first);
  s.neurolane('unlink', 'be.hub', first[0], '--type', 'depends_on');
  assert.doesNotMatch(s.neurolane('build', '--all'), /Linked/);
  assert.deepEqual(links(), first.slice(1));
});

test('every name a worksheet or an answer shows is taken back as the code of a rule', async () => {
  const s = sandbox(); s.neurolane('init', '--vision', 'A shop');
  files(s, {
    'Pay.java': 'class Pay {\n  int charge(Order o) {\n    int t = o.total;\n    return t;\n  }\n  int charge(Order o, int tip) {\n    int t = o.total + tip;\n    return t;\n  }\n}\n',
    'srv.go': 'package a\n\nfunc (s *Shop) Run(x int) int {\n\ty := x\n\treturn y\n}\n\nfunc (c *Cart) Run(x int) int {\n\ty := x + 1\n\treturn y\n}\n',
    'app.js': "app.get('/users/:id', async (req, res) => {\n  const u = load(req);\n  res.send(u);\n});\nit('pays: twice', () => {\n  const a = 1;\n  check(a);\n});\n",
    'two.js': 'if (a) {\n  function pick(x) {\n    const y = x;\n    return y;\n  }\n} else {\n  function pick(x) {\n    const y = x + 1;\n    return y;\n  }\n}\n',
  });
  const { Brain } = await import('../engine/store.mjs');
  const { loadCodeIndex, allSymbols } = await import('../engine/codeindex.mjs');
  const { findCode, placeName, worksheet } = await import('../engine/learn.mjs');
  const b = new Brain(path.join(s.dir, 'brain')), code = loadCodeIndex(b);
  const syms = allSymbols(code).filter((x) => x.kind !== 'file' && !x.file.startsWith('brain/'));
  assert.ok(syms.length >= 9);
  for (const x of syms) for (const w of [placeName(b, code, x), `${x.file}:${x.line} ${x.name}`]) assert.deepEqual(findCode(b, code, w).map((h) => [h.file, h.line, h.name]), [[x.file, x.line, x.name]], w);
  const heads = [...worksheet(b, code, syms.filter((x) => /charge|Run|pick/.test(x.name))).text.matchAll(/^## (.+) \(lines/gm)].map((m) => m[1]);
  assert.equal(heads.length, 6);
  const add = (r) => spawnSync('node', ['brain/neurolane.mjs', 'learn', '--add', JSON.stringify(r)], { cwd: s.dir, encoding: 'utf8' }).stdout;
  const RULES = ['Money taken equals the total.', 'A tip is never dropped.', 'Shops open once.', 'Carts close late.', 'Choosing keeps order.', 'Zero stays allowed here.'];
  heads.forEach((h, i) => assert.match(add({ rule: RULES[i], at: [h] }), /^\+ r/, h));
  assert.match(add({ rule: 'Every form of paying writes a receipt.', at: ['Pay.java:Pay.charge'] }), /^\+ r\w+ .*\[Pay\.java:Pay\.charge/, 'a method with several forms is all of them');
  assert.match(add({ rule: 'Nothing runs at night.', at: ['srv.go:Run'] }), /refused.*write srv\.go:Shop\.Run or srv\.go:Cart\.Run/, 'a refusal names what to write');
  // Told apart by hash: a change to one form leaves the rule about the other alone.
  files(s, { 'Pay.java': fs.readFileSync(path.join(s.dir, 'Pay.java'), 'utf8').replace('o.total + tip', 'o.total - tip') });
  const list = s.neurolane('learn', '--list').split('\n');
  assert.doesNotMatch(list.find((l) => l.includes(RULES[0])), /changed/);
  assert.match(list.find((l) => l.includes(RULES[1])), /code changed since/);
  const id = list.find((l) => l.includes(RULES[1])).match(/r\w{7}/)[0];
  s.neurolane('learn', '--keep', id);
  assert.doesNotMatch(s.neurolane('learn', '--list').split('\n').find((l) => l.includes(RULES[1])), /changed/);
});
