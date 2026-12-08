// `neurolane install`: wire the brain into one or more AI coding agents.
// The CLI itself works in any agent that can run a shell command. What differs per
// platform is where the agent reads its instructions, its skills and (if any) its hooks.
import fs from 'node:fs';
import path from 'node:path';
import { UserError } from './store.mjs';
import { VERSION } from './version.mjs';

// Each target says which instruction file gets the protocol block, where skills go,
// and whether Claude-style hooks and slash commands are installed. Claude Code gets the
// skills as /brain-* slash commands (the same text), so it needs no separate skills folder.
export const TARGETS = {
  claude: { label: 'Claude Code', instructions: 'CLAUDE.md', commands: '.claude/commands', hooks: '.claude/settings.json' },
  agents: { label: 'AGENTS.md agents (OpenAI Codex, Cursor, Copilot, OpenCode, Amp, Jules, Kiro, Goose, Aider and other open-source agents)', instructions: 'AGENTS.md', skills: '.agents/skills' },
  gemini: { label: 'Gemini CLI', instructions: 'GEMINI.md', skills: '.gemini/skills' },
  copilot: { label: 'GitHub Copilot', instructions: 'AGENTS.md', skills: '.github/skills' },
};
export const DEFAULT_TARGETS = ['claude', 'agents'];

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

function installClaudeHooks(src, file) {
  const ours = JSON.parse(fs.readFileSync(path.join(src, 'settings.json'), 'utf8'));
  const cur = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  cur.hooks ||= {};
  // Take out every neurolane command first (an event can have several), then add today's set.
  // Other hooks stay, also when they share an entry with one of ours.
  const isOurs = (h) => JSON.stringify(h).includes('brain/neurolane.mjs');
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
  const doneInstr = new Map(), doneSkills = new Set();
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
    if (spec.hooks) { installClaudeHooks(claudeSrc, at(spec.hooks)); did.push(`hooks in ${spec.hooks}`); }
    out.push(`- ${spec.label}: ${did.join(', ')}.`);
  }
  out.push(targets.includes('claude') ? 'Restart your agent to load them.' : 'Restart your agent to load them. These agents have no neurolane hooks: the protocol tells them to run ignite and gate themselves.');
  return out.join('\n');
}
