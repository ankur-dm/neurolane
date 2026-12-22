// `neurolane install`: wire the brain into one or more AI coding agents.
// The CLI itself works in any agent that can run a shell command. What differs per
// platform is where the agent reads its instructions, its skills and (if any) its hooks.
import fs from 'node:fs';
import path from 'node:path';
import { UserError } from './store.mjs';
import { VERSION } from './version.mjs';
import { heartbeats } from './hooks.mjs';

// Each target says which instruction file gets the protocol block, where skills go, and which
// hook config it gets. Claude Code gets the skills as /brain-* slash commands (the same text), so
// it needs no separate skills folder. Instructions alone are advice an agent can skip; the hooks
// are what puts the brain in front of it on every task, so every agent that has hooks gets them.
export const TARGETS = {
  claude: { label: 'Claude Code', instructions: 'CLAUDE.md', commands: '.claude/commands', hooks: '.claude/settings.json', dialect: 'claude' },
  codex: { label: 'OpenAI Codex', instructions: 'AGENTS.md', skills: '.agents/skills', hooks: '.codex/hooks.json', dialect: 'codex' },
  agents: { label: 'AGENTS.md agents (Cursor, OpenCode, Amp, Jules, Kiro, Goose, Aider and other open-source agents)', instructions: 'AGENTS.md', skills: '.agents/skills' },
  gemini: { label: 'Gemini CLI', instructions: 'GEMINI.md', skills: '.gemini/skills', hooks: '.gemini/settings.json', dialect: 'gemini' },
  // Copilot CLI also reads the Claude Code hooks in .claude/settings.json.
  copilot: { label: 'GitHub Copilot', instructions: 'AGENTS.md', skills: '.github/skills', hooks: '.claude/settings.json', dialect: 'claude' },
};
export const DEFAULT_TARGETS = ['claude', 'codex', 'agents'];

// The hooks per dialect: [event, tool matcher or null, neurolane hook]. One table, so every
// agent gets the same set: session start (open lane, and the notes back after a compaction), prompt ignition, subagent notes, search pointers,
// edit gate and notes, shell-edit notes and the finish check.
const EDIT = { claude: 'Edit|Write|MultiEdit|NotebookEdit', codex: 'apply_patch|Edit|Write', gemini: 'write_file|replace' };
export const HOOKS = {
  claude: [['SessionStart', null, 'session'], ['UserPromptSubmit', null, 'prompt'], ['SubagentStart', null, 'subagent'],
    ['PreToolUse', EDIT.claude, 'pre-edit'], ['PreToolUse', 'Grep|Glob', 'pre-search'],
    ['PostToolUse', EDIT.claude, 'post-edit'], ['PostToolUse', 'Bash', 'post-bash'], ['Stop', null, 'stop']],
  codex: [['SessionStart', null, 'session'], ['UserPromptSubmit', null, 'prompt'], ['SubagentStart', null, 'subagent'],
    ['PreToolUse', EDIT.codex, 'pre-edit'], ['PreToolUse', 'Bash|exec_command', 'pre-search'],
    ['PostToolUse', EDIT.codex, 'post-edit'], ['PostToolUse', 'Bash|exec_command', 'post-bash'], ['Stop', null, 'stop']],
  // Gemini adds context after a tool, not before it, so its search notes come with the results.
  gemini: [['SessionStart', null, 'session'], ['BeforeAgent', null, 'prompt'],
    ['BeforeTool', EDIT.gemini, 'pre-edit'], ['AfterTool', 'glob|search_file_content|grep_search', 'pre-search'],
    ['AfterTool', EDIT.gemini, 'post-edit'], ['AfterTool', 'run_shell_command', 'post-bash'], ['AfterAgent', null, 'stop']],
};
// Where each agent's hook runs the CLI from: the project root as that agent knows it.
const ROOT = { claude: '$CLAUDE_PROJECT_DIR', codex: '$(git rev-parse --show-toplevel)', gemini: '$GEMINI_PROJECT_DIR' };

export function hookConfig(dialect) {
  const root = ROOT[dialect];
  const hooks = {};
  for (const [event, matcher, name] of HOOKS[dialect]) {
    const cmd = `node "${root}/brain/neurolane.mjs" hook ${name}${dialect === 'claude' ? '' : ` --agent ${dialect}`} --brain "${root}/brain"`;
    (hooks[event] ||= []).push({ ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command: cmd }] });
  }
  return { hooks };
}

const BEGIN = '<!-- neurolane:begin';
const END = '<!-- neurolane:end -->';
const LEGACY_HEADING = '# Working in this repo: the brain comes first';

export function parseTargets(v) {
  if (v === undefined || v === true) return DEFAULT_TARGETS;
  const list = String(v).split(',').map((s) => s.trim()).filter(Boolean);
  const out = list.includes('all') ? Object.keys(TARGETS) : list;
  const bad = out.filter((t) => !TARGETS[t]);
  if (bad.length) throw new UserError(`Unknown install target ${bad.join(', ')}. Known: ${Object.keys(TARGETS).join(', ')}, all.`);
  return [...new Set(out)];
}

// Turn a Claude slash command (frontmatter: description, argument-hint; body uses $ARGUMENTS)
// into an Agent Skills SKILL.md, the format Claude, Codex, Gemini CLI, Copilot and others read.
export function commandToSkill(name, md) {
  const m = md.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  const fm = {};
  if (m) for (const line of m[1].split('\n')) { const i = line.indexOf(':'); if (i > 0) fm[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
  let body = (m ? m[2] : md).trim();
  const hint = fm['argument-hint'];
  if (/\$ARGUMENTS/.test(body)) {
    body = body.replace(/"\$ARGUMENTS"|`\$ARGUMENTS`|\$ARGUMENTS/g, '<input>');
    body = `<input> is what the user asked this skill to work on${hint ? `: ${hint.replace(/[<>]/g, '')}` : ''}. It may be empty.\n\n${body}`;
  }
  const desc = `${fm.description || name}. Part of neurolane (node brain/neurolane.mjs).`;
  return `---\nname: ${name}\ndescription: ${JSON.stringify(desc)}\nmetadata:\n  neurolane-version: "${VERSION}"\n---\n\n${body}\n`;
}

function writeBlock(file, protocol) {
  const block = `${BEGIN} v${VERSION}: managed by \`node brain/neurolane.mjs install\`; edits inside this block are overwritten -->\n${protocol.trim()}\n${END}\n`;
  const cur = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const b = cur.indexOf(BEGIN), e = cur.indexOf(END);
  if (b >= 0 && e > b) { fs.writeFileSync(file, cur.slice(0, b) + block + cur.slice(e + END.length).replace(/^\n/, '')); return 'updated'; }
  if (cur.includes(LEGACY_HEADING)) return 'kept (it already has the neurolane protocol without markers; replace it with the block to get updates)';
  fs.writeFileSync(file, cur ? `${cur.replace(/\n*$/, '\n\n')}${block}` : block);
  return cur ? 'appended' : 'created';
}

const isOurs = (h) => JSON.stringify(h).includes('brain/neurolane.mjs');

// Merge neurolane's hooks into an agent's config file and keep everything else in it.
function installHooks(dialect, file) {
  const ours = hookConfig(dialect);
  const cur = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  cur.hooks ||= {};
  // Take out every neurolane command first (an event can have several), then add today's set.
  // Other hooks stay, also when they share an entry with one of ours.
  for (const event of Object.keys(cur.hooks)) {
    cur.hooks[event] = cur.hooks[event].map((e) => (isOurs(e) ? { ...e, hooks: (e.hooks || []).filter((h) => !isOurs(h)) } : e)).filter((e) => !Array.isArray(e.hooks) || e.hooks.length);
    if (!cur.hooks[event].length && !ours.hooks[event]) delete cur.hooks[event];
  }
  for (const [event, entries] of Object.entries(ours.hooks)) (cur.hooks[event] ||= []).push(...entries);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(cur, null, 2)}\n`);
}

export function install(brain, targets = DEFAULT_TARGETS) {
  const setup = path.join(brain.dir, 'setup');
  const claudeSrc = path.join(setup, 'claude');
  const protocol = fs.readFileSync(path.join(setup, 'protocol.md'), 'utf8');
  const cmdFiles = fs.readdirSync(path.join(claudeSrc, 'commands')).filter((f) => f.endsWith('.md')).sort();
  const at = (rel) => path.join(brain.root, rel);
  const out = [`neurolane ${VERSION}:`];
  const doneInstr = new Map(), doneSkills = new Set(), doneHooks = new Set();
  for (const t of targets) {
    const spec = TARGETS[t];
    const did = [];
    if (!doneInstr.has(spec.instructions)) doneInstr.set(spec.instructions, writeBlock(at(spec.instructions), protocol));
    did.push(`${spec.instructions} ${doneInstr.get(spec.instructions)}`);
    if (spec.skills && !doneSkills.has(spec.skills)) {
      for (const f of cmdFiles) {
        const name = f.replace(/\.md$/, '');
        const dir = at(path.join(spec.skills, name));
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'SKILL.md'), commandToSkill(name, fs.readFileSync(path.join(claudeSrc, 'commands', f), 'utf8')));
      }
      doneSkills.add(spec.skills);
    }
    if (spec.skills) did.push(`${cmdFiles.length} skills in ${spec.skills}/`);
    if (spec.commands) {
      fs.mkdirSync(at(spec.commands), { recursive: true });
      for (const f of cmdFiles) fs.copyFileSync(path.join(claudeSrc, 'commands', f), path.join(at(spec.commands), f));
      did.push(`/brain-* commands in ${spec.commands}/`);
    }
    if (spec.hooks) {
      if (!doneHooks.has(spec.hooks)) { installHooks(spec.dialect, at(spec.hooks)); doneHooks.add(spec.hooks); }
      did.push(`hooks in ${spec.hooks}`);
    }
    out.push(`- ${spec.label}: ${did.join(', ')}.`);
  }
  out.push('Restart your agents to load them.');
  if (targets.includes('codex')) out.push('Codex runs project hooks only once you trust them: open /hooks in Codex and approve the neurolane ones.');
  if (targets.some((t) => !TARGETS[t].hooks)) out.push('Agents without hooks follow the protocol by hand: it tells them to run ignite and gate themselves.');
  out.push('Then run `node brain/neurolane.mjs doctor` after a first prompt to see that the hooks really run.');
  return out.join('\n');
}

// `doctor`: is each installed agent really wired, and do its hooks run? Installed config that
// never runs (agent not restarted, Codex hooks not trusted, an old block) looks like it works
// and silently leaves the agent on its own; this says which, and how to fix it.
export function doctor(brain, { now = Date.now() } = {}) {
  const at = (rel) => path.join(brain.root, rel);
  const read = (rel) => { try { return fs.readFileSync(at(rel), 'utf8'); } catch { return ''; } };
  const beats = heartbeats(brain);
  const ago = (t) => { const m = Math.round((now - t) / 60000); return m < 1 ? 'just now' : m < 120 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
  const out = [`neurolane ${VERSION} doctor (${brain.root}):`];
  let ok = true, any = false;
  for (const [t, spec] of Object.entries(TARGETS)) {
    const instr = read(spec.instructions);
    const block = instr.match(/<!-- neurolane:begin v([\w.-]+)/);
    const hooksFile = spec.hooks ? read(spec.hooks) : '';
    const hooked = hooksFile.includes('brain/neurolane.mjs');
    const skills = spec.skills ? fs.existsSync(at(path.join(spec.skills, 'brain-change', 'SKILL.md'))) : spec.commands ? fs.existsSync(at(path.join(spec.commands, 'brain-change.md'))) : false;
    // A shared file (AGENTS.md, .agents/skills, .claude/settings.json) says little about which
    // agent installed it: a target counts as installed by what only it writes.
    const own = t === 'codex' ? hooked : t === 'copilot' || t === 'agents' ? skills : hooked || skills || !!block;
    if (!own) continue;
    any = true;
    const issues = [], fine = [];
    if (!block && !instr.includes(LEGACY_HEADING)) issues.push(`no protocol in ${spec.instructions}`);
    else if (block && block[1] !== VERSION) issues.push(`${spec.instructions} has the v${block[1]} protocol`);
    else fine.push(spec.instructions);
    if ((spec.skills || spec.commands) && !skills) issues.push('skills missing'); else if (skills) fine.push('skills');
    if (spec.hooks) {
      const want = HOOKS[spec.dialect].map(([, , n]) => `hook ${n} `);
      const missing = want.filter((w) => !hooksFile.includes(w));
      if (!hooked) issues.push(`no hooks in ${spec.hooks}`);
      else if (missing.length) issues.push(`hooks in ${spec.hooks} are from an older version (missing ${missing.map((m) => m.trim().slice(5)).join(', ')})`);
      else fine.push(`hooks in ${spec.hooks}`);
      const b = beats[spec.dialect === 'claude' ? 'claude' : spec.dialect] || {};
      const last = Math.max(0, ...Object.values(b));
      if (hooked && !last) issues.push(`its hooks have never run here. Restart ${spec.label}${t === 'codex' ? ' and trust the hooks with /hooks' : ''}, then send a prompt and run doctor again`);
      else if (last) fine.push(`hooks last ran ${ago(last)} (${Object.keys(b).sort().join(', ')})`);
    } else fine.push('no hooks on this platform: the protocol tells it to run ignite and gate itself');
    if (issues.length) ok = false;
    out.push(`- ${spec.label}: ${issues.length ? `NEEDS ATTENTION: ${issues.join('; ')}.` : 'ok.'}${fine.length ? ` ${fine.join(', ')}.` : ''}`);
  }
  if (!any) { ok = false; out.push('- No agent is wired yet. Run: node brain/neurolane.mjs install'); }
  else if (!ok) out.push('Fix: node brain/neurolane.mjs install (then restart the agents).');
  return { ok, text: out.join('\n') };
}
