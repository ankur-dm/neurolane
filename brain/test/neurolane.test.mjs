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
  assert.equal(JSON.parse(fs.readFileSync(path.join(s.dir, '.claude/settings.json'), 'utf8')).hooks.PreToolUse.length, 1);
  assert.throws(() => s.neurolane('install', '--target', 'nope'), /Unknown install target/);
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
