// Agent hook handlers. They read the hook JSON on stdin and never need a server. Claude Code's
// dialect is the base (.claude/settings.json; Copilot CLI and Grok Build read it too); Codex speaks
// the same one (.codex/hooks.json) and Gemini CLI renames events (.gemini/settings.json): see
// AGENTS below. Agents without hooks call `gate` and `ignite` directly.
import fs from 'node:fs';
import path from 'node:path';
import { globMatch, isLive } from './store.mjs';
import { ignite, matchSeeds, formatIgnition, fmtShort, askIntents } from './ignite.mjs';
import { loadIndex, tokens } from './graph.mjs';
import { currentLane, openLane } from './lanes.mjs';
import { newFileAdvice, covers, submodulePaths } from './layout.mjs';
import { relatedPeers, formatPeers, unseen } from './peers.mjs';
import { ask, staleFacts, badText } from './ask.mjs';
import { loadCodeIndex, ownersOf, symbolsNamed, stripStrings } from './codeindex.mjs';

// Related lanes from other sessions not shown yet. Never lets a peer lookup break a hook.
function peerNotice(brain, opts) {
  try { return formatPeers(unseen(brain, relatedPeers(brain, opts))); } catch { return ''; }
}
import { titlesPointer } from './rules.mjs';
import { ecoNudge, ecoPointer, hasEco } from './ecosystem.mjs';
import { changesPointer } from './registry.mjs';

// The event the agent says it is running, so the answer names it back (Gemini runs the search
// hook after a tool, Claude before it).
let inEvent = '';
async function readStdin() {
  if (process.stdin.isTTY) return {};
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  let input = {};
  try { input = JSON.parse(data || '{}'); } catch { /* not JSON: no input */ }
  inEvent = typeof input.hook_event_name === 'string' ? input.hook_event_name : '';
  return input;
}

// Which agent runs the hook (`hook <name> --agent codex`), and how its dialect differs from
// Claude Code's: event names, and how a stop hook sends the agent back to work.
export const AGENTS = {
  claude: { events: {}, block: 'block' },
  codex: { events: {}, block: 'block' },
  gemini: { events: { UserPromptSubmit: 'BeforeAgent', PreToolUse: 'BeforeTool', PostToolUse: 'AfterTool', Stop: 'AfterAgent' }, block: 'deny' },
};
let agent = 'claude';
export function setAgent(brain, name = 'claude') {
  agent = AGENTS[name] ? name : 'claude';
  brain.hookAgent = agent;
}

const emit = (event, context) => {
  if (!context) return;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: inEvent || AGENTS[agent].events[event] || event, additionalContext: context } }));
};

// Each hook run leaves a heartbeat, so `doctor` can tell installed hooks from hooks that run.
// Shared by every session (not the per-session state); a failure here never breaks a hook.
const HEARTBEAT = 'hooks.json';
function beat(brain, event) {
  try {
    const f = path.join(brain.stateDir, HEARTBEAT);
    const cur = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {};
    (cur[brain.hookAgent || 'claude'] ||= {})[event] = Date.now();
    fs.mkdirSync(brain.stateDir, { recursive: true });
    fs.writeFileSync(f, JSON.stringify(cur));
  } catch { /* bookkeeping only */ }
}
export function heartbeats(brain) {
  try { return JSON.parse(fs.readFileSync(path.join(brain.stateDir, HEARTBEAT), 'utf8')); } catch { return {}; }
}

// The files a tool call edits. Claude and Gemini name one (file_path); Codex's apply_patch
// carries a patch whose "*** Update File: <path>" lines name them.
export function editedFiles(input) {
  const ti = input.tool_input || {};
  const one = ti.file_path || ti.notebook_path || ti.path;
  if (one && typeof one === 'string') return [one];
  const out = [];
  for (const v of Object.values(ti)) {
    if (typeof v !== 'string') continue;
    for (const m of v.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$|^\*\*\* Move to: (.+)$/gm)) out.push((m[1] || m[2]).trim());
  }
  return [...new Set(out)];
}

// The real location, also for a file that doesn't exist yet. A project opened through a symlink
// (macOS /var is /private/var) must not make every file look like it is outside the project.
function realPath(p) {
  const rest = [];
  for (let dir = path.resolve(p); ; dir = path.dirname(dir)) {
    try { return path.join(fs.realpathSync(dir), ...rest); } catch { /* not there yet: try its folder */ }
    if (dir === path.dirname(dir)) return path.resolve(p);
    rest.unshift(path.basename(dir));
  }
}

function relPath(brain, p) {
  if (!p) return null;
  const abs = path.isAbsolute(p) ? p : path.resolve(brain.root, p);
  return path.relative(realPath(brain.root), realPath(abs)).replace(/\\/g, '/');
}

// Code files changed since a moment, from git: the root repo and its submodules. Sees shell
// edits (sed, scripts) that never go through the Edit and Write hooks.
// Deleted files have no time: each is listed once (`seen` holds those already reported).
export function changedSince(brain, since, seen = null) {
  const subs = submodulePaths(brain);
  const out = [];
  for (const dir of ['', ...subs]) {
    const st = brain.git(['-C', path.join(brain.root, dir), '-c', 'core.quotePath=false', 'status', '--porcelain', '-z', '-uall', '--no-renames', '--ignore-submodules=all']);
    // brain.git trims, so the first entry can have lost a leading space.
    for (const e of (st || '').split('\0').filter(Boolean)) {
      const rel = path.posix.join(dir, e.replace(/^\s?[ MADRCUT?!]{1,2} /, ''));
      let st1; try { st1 = fs.statSync(path.join(brain.root, rel)); } catch {
        if (seen && /^\s?[ MARCU]?D|^\s?D/.test(e) && !seen.has(rel) && !isExempt(brain, rel)) { seen.add(rel); out.push(rel); }
        continue;
      }
      if (st1.isFile() && st1.mtimeMs >= since && !isExempt(brain, rel)) out.push(rel); // a nested repo shows up as a folder
    }
  }
  return out;
}

// The lines added to these files since the last commit (a new file: all of it), capped.
function addedCode(brain, files, max = 400_000) {
  let out = '';
  for (const rel of files) {
    if (out.length > max) break;
    const dir = path.dirname(path.join(brain.root, rel)), base = path.basename(rel);
    if (!fs.existsSync(path.join(dir, base))) continue;
    const tracked = brain.git(['-C', dir, 'ls-files', '--', base]);
    if (tracked) out += (brain.git(['-C', dir, 'diff', 'HEAD', '-U0', '--', base]) || '').split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).map((l) => l.slice(1)).join('\n');
    else out += fs.readFileSync(path.join(dir, base), 'utf8').slice(0, 100_000);
    out += '\n';
  }
  return out;
}

// The request this session is working on, kept by the prompt hook.
function lastAsk(brain) { const st = brain.loadState(); return st.ask ? { ask: st.ask, at: st.asked_at || 0 } : null; }

// The open lane, or one opened from the request itself, so a small change needs no extra step.
function laneFor(brain) {
  const lane = currentLane(brain);
  const a = lastAsk(brain);
  if (lane && a && brain.schema.lanes.auto_open !== false && ![lane.ask, ...(lane.asks || [])].includes(a.ask)) {
    lane.asks = [...(lane.asks || []), a.ask]; // a later request on the same branch joins its lane
    brain.saveLane(lane);
  }
  if (lane || brain.schema.lanes.auto_open === false || !brain.schema.lanes.required_for_code_edits) return lane;
  if (!a) return null;
  return openLane(brain, { ask: a.ask }).lane;
}

// The ecosystem is optional: a broken file there must never break a hook.
const safe = (fn) => { try { return fn(); } catch { return ''; } };

const isExempt = (brain, rel) => rel.startsWith('..') || (brain.schema.lanes.exempt_paths || []).some((g) => globMatch(g, rel));

// UserPromptSubmit: fire neurons for the prompt and remind about the lane protocol.
export async function onPrompt(brain) {
  const input = await readStdin();
  brain.session = input.session_id;
  beat(brain, 'UserPromptSubmit');
  if (!brain.exists()) return;
  const prompt = input.prompt || '';
  // The work is described in a file the ask names (a plan, a list of tickets): this hook sees only
  // the pointer, so the notes for each piece have to be fetched when that piece is up.
  const plan = safe(() => (prompt.match(/[\w./-]+\.(?:md|mdx|txt|rst)\b/gi) || []).find((f) => { const rel = relPath(brain, f); return rel && !rel.startsWith('..') && fs.statSync(path.join(brain.root, rel), { throwIfNoEntry: false })?.isFile(); }));
  const res = ignite(brain, { text: prompt, remember: !plan });
  // Such an ask is mostly words about working ("go through all of it"): only notes it names count.
  if (plan) { res.fired = res.fired.filter((f) => f.seed && f.why !== 'its text fits the ask').slice(0, 3); res.still = []; }
  if (prompt.trim()) {
    const st = brain.loadState();
    st.ask = prompt.trim().replace(/\s+/g, ' ').slice(0, 400);
    st.asked_at = Date.now();
    brain.saveState(st);
  }
  const parts = [];
  // A review or a question changes no code: one call answers it, and the lane and rule bookkeeping
  // below is noise. On a real-world review benchmark, brain notes plus commands cost 65% more
  // context than a plain agent for the same findings.
  const kind = readOnlyAsk(prompt);
  if (kind === 'review') {
    emit('UserPromptSubmit', safe(() => reviewPointer(brain)) || '');
    return;
  }
  if (kind === 'attack') {
    emit('UserPromptSubmit', `[brain] An audit of code that may already be broken: most bugs an audit misses sit in code nobody opened. If the code is too big for one agent to read in full and you can use subagents, divide it with \`${CLI} sweep --split\` and give each part to one. For entry points, guards and startup, run \`${CLI} attack\`. One call lists the use cases the code implements, the edge cases it can show from the code alone (FINDINGS, with the lines they rest on), GUARD GAPS to check and HUNT NEXT: entry points that change state, unguarded first. Verify each finding in the code, then work the hunt list: try to reach each change past its guards, and check what reads what it writes. Handled negatives (a validation error, a refusal) are not bugs. An audit needs no lane and no other brain commands.`);
    return;
  }
  const fired = formatIgnition(res);
  if (fired) parts.push(fired);
  if (kind === 'question') {
    const eco = safe(() => ecoPointer(brain, prompt));
    if (eco) parts.push(eco);
    if (!fired && tokens(prompt).length >= 3) parts.push(`[brain] No neuron matched. One call answers most questions: \`${CLI} ask "<the question>"\`.`);
    emit('UserPromptSubmit', parts.join('\n\n'));
    return;
  }
  const peers = peerNotice(brain, { lane: currentLane(brain), text: prompt });
  if (peers) parts.push(peers);
  const eco = safe(() => ecoPointer(brain, prompt));
  if (eco) parts.push(eco);
  const upstream = safe(() => (hasEco(brain) ? changesPointer(brain) : ''));
  if (upstream) parts.push(upstream);
  // A lane that opens by itself needs no word here: the protocol says so once. Only a repo that
  // blocks edits until one is opened by hand has something the agent must do now.
  if (brain.schema.lanes.required_for_code_edits && brain.schema.lanes.auto_open === false && !currentLane(brain)) {
    parts.push(`[brain] No change lane is open on branch ${brain.branch()}. If this request changes code: validate it against the neurons above, then run \`node brain/neurolane.mjs lane open --ask "<the ask>"\`, add provisional neurons/links for what changes, and mark replaced neurons with \`lane remove <id>\`. Code edits are blocked until the lane exists.`);
  }
  if (plan) parts.push(`[brain] ${plan} describes the work, and these notes know only your request. Before each step of it, run \`${CLI} ignite --text "<what that step asks>"\`: it brings the rules and code for that step.`);
  const titles = safe(() => { const st = brain.loadState(); if (st.titles) return ''; const t = titlesPointer(brain, CLI); if (t) { st.titles = Date.now(); brain.saveState(st); } return t; });
  if (titles) parts.push(titles);
  // Nothing matched: say once what to do instead of a blind code search.
  if (!fired && !plan && tokens(prompt).length >= 3) parts.unshift(`[brain] No neuron matched this request. Before searching the code, run \`${CLI} search <words>\` or \`${CLI} overview\`; if the brain lacks what you then find, add it.`);
  emit('UserPromptSubmit', parts.join('\n\n'));
}

const CLI = 'node brain/neurolane.mjs';

// Is this ask read-only? 'review' (it asks for a review, or what a change could break), 'question'
// (it asks where, how, why, what), or '' for anything else. A wrong 'review' hides the notes and
// rules a change needs, while a wrong '' only costs a few lines of context: so both need the
// sentence to be shaped like one, and doubt, or another language, is always ''.
const CHANGE_VERB = /\b(?:add|fix|implement|change|update|remove|delete|refactor|create|build|write|rename|migrate|make|move|replace|introduce|support|enable|disable|bump|upgrade|wire|hook up|clean up|address|resolve|apply|correct|handle|sort out|turn (?:on|off)|stop|start|allow|reject|prevent|convert|extend|improve|reduce|increase|let|set up|get rid of|switch|merge|revert|undo|adjust|tweak|rework|swap|drop|hide|limit|block|ensure|cache|log|retry|validate)(?:s|e?ing)?\b/i;
const POLITE = /^\s*(?:(?:hey|hi|ok(?:ay)?|so|now|also|and|then|please|pls|kindly)[,\s]+)*(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?|i(?:'d| would) like you to\s+|i want you to\s+|let'?s\s+)?(?:please\s+)?/i;
export function readOnlyAsk(text) {
  const t = String(text || '').trim();
  if (!t) return '';
  const core = t.replace(POLITE, ''), you = /^\s*(?:\w+[,\s]+)*(?:can|could|would|will)\s+you\b/i.test(t);
  // An audit of code as it is (no diff): main may already be broken. Self-attack answers it.
  if (/\b(?:edge cases?|hidden bugs?|existing bugs?|latent bugs?|bugs? (?:in|on) (?:main|the code(?:base)?|this (?:code(?:base)?|repo))|self-attack|security audit|(?:audit|attack|pentest|red-team)\s+(?:the|this|our|my)\s+(?:code(?:base)?|repo(?:sitory)?|app(?:lication)?|service|system|project|main)|where (?:it|the code|this) (?:already )?breaks)\b/i.test(core) && /\b(?:find|hunt|audit|look for|search|list|attack|scan|uncover|spot)\b/i.test(core) && !/\b(?:pull request|PRs?|diff|this change|the change|this commit)\b/i.test(core) && !CHANGE_VERB.test(core)) return 'attack';
  const review = /^(?:re-?)?(?:review|audit|vet|inspect|critique|look (?:over|through|at)|go (?:over|through)|check|double-check)\s+(?:(?:the|this|that|these|those|my|our|all|every|each|what|whether|if|for)\b|PRs?\b|pull requests?\b|MRs?\b|#?\d+|code\b|changes?\b|diffs?\b|commits?\b|branch\b)/i.test(core)
    && /\b(?:review|audit|vet|critique|PRs?|MRs?|pull requests?|merge requests?|diffs?|changes?|commits?|branch|patch|regressions?|break(?:s|ing|age)?|broke)\b/i.test(core)
    || /^(?:find|look for|hunt for|spot|list|tell me|show me)\b.{0,60}\b(?:regressions?|breaking changes?|what (?:broke|breaks|could break))\b/i.test(core)
    || /^(?:what|which|could|can|might|will|would|does|do|did|is|are|has)\b.{0,80}\b(?:break(?:s|ing)?|broken by|regress\w*)\b/i.test(core) && !/\b(?:is|are) (?:there )?(?:a |the )?(?:broken|regression)\b/i.test(core)
    || /\bsafe to (?:merge|ship|deploy|release)\b/i.test(core);
  // "what could break if we remove X" is still only a question; "review it and fix what you find" is not.
  if (review) return /\b(?:and|then|,)\s+(?:then\s+|also\s+)?(?:fix|add|implement|change|update|remove|refactor|correct|resolve|address|apply|clean|write|make)\b/i.test(core) || /^(?:review|audit|check)\s+(?:\w+\s+){0,3}(?:comments?|feedback|suggestions?|notes)\b/i.test(core) ? '' : 'review';
  if (CHANGE_VERB.test(core)) return '';
  if (/^(?:explain|describe|summari[sz]e|walk me through|tell me|show me|list (?:the|all|every)|find (?:out|where|who|which|what|the))\b/i.test(core)) return 'question';
  if (you) return '';
  if (/^(?:what|where|how|why|which|who|when|whose|is|are|was|were|does|did)\b/i.test(core)) return 'question';
  if (/^(?:do|can|could|should|would|will|has|have|may|might)\b/i.test(core) && /\?\s*$/.test(core)) return 'question';
  return '';
}

// For a review ask: the one command that answers it, and who owns what changed (ids only).
export function reviewPointer(brain) {
  let owners = [], rules = [];
  try {
    const idx = loadIndex(brain);
    const head = brain.git(['rev-parse', 'HEAD']);
    let base = head;
    for (const m of brain.mainRefs()) { const mb = brain.git(['merge-base', 'HEAD', m]); if (!mb) continue; base = mb; break; }
    const files = [...new Set([...(brain.git(['diff', '--name-only', base]) || '').split('\n'), ...(brain.git(['ls-files', '--others', '--exclude-standard']) || '').split('\n')])].filter((f) => f && !f.startsWith('brain/'));
    const count = new Map();
    for (const f of files) for (const id of ownersOf(idx, f)) count.set(id, (count.get(id) || 0) + 1);
    owners = [...count.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id).slice(0, 6);
    const r = new Set();
    for (const id of owners) for (const s of idx.synapses) { const o = s.from === id ? s.to : s.to === id ? s.from : null; if (o && idx.nodes[o]?.kind === 'concept' && isLive(idx.nodes[o])) r.add(o); }
    rules = [...r].slice(0, 5);
  } catch { /* the pointer alone still helps */ }
  return [
    `[brain] A review: run \`${CLI} review\` first (add \`--base <ref>\` for another base). One call lists what changed with its callers, calls that no longer fit, the startup path, facts the change touches and the owners. Then read the diff and the lines it names. A review needs no lane and no other brain commands.`,
    owners.length ? `Owners of the changed files: ${owners.join(', ')}${rules.length ? `. Rules on them: ${rules.join(', ')}` : ''} (\`read <id>\` for one you need).` : '',
  ].filter(Boolean).join('\n');
}

// What a session is told before its first request: only what no other note will say. The protocol is
// already in its instructions and each request brings its own notes, so a map of the whole brain here
// is context spent before anyone knows what it is for (measured: it raised tokens, not accuracy).
export function sessionNote(brain, source = '') {
  const lane = currentLane(brain);
  if (source !== 'compact') return lane ? `[brain] Open change lane on ${brain.branch()}: ${lane.name} (${lane.ask || 'no ask'}).` : '';
  // A compaction dropped the notes this work was relying on. Forget that they were shown, and bring
  // back the ones for the request in progress and the rules on the files changed so far.
  const st = brain.loadState();
  st.shown = {}; st.nodes = {}; delete st.search_notes; brain.saveState(st);
  const a = lastAsk(brain);
  const text = [a?.ask, ...(lane?.asks || []).slice(-1)].filter(Boolean).join('\n');
  const res = text ? safe(() => ignite(brain, { text })) : null;
  const fired = res ? formatIgnition(res, { header: false }) : '';
  const had = new Set((res?.fired || []).map((f) => f.id));
  const rules = lane ? (safe(() => finishRules(brain, lane, a?.ask)) || []).filter((n) => !had.has(n.id)) : [];
  return [
    lane ? `[brain] Open change lane on ${brain.branch()}: ${lane.name} (${lane.ask || 'no ask'}). Changed so far: ${(lane.files || []).slice(0, 12).join(', ') || 'nothing'}${(lane.files || []).length > 12 ? ` and ${lane.files.length - 12} more` : ''}.` : '',
    fired ? `[brain] Notes for the request you are working on:\n${fired}` : '',
    lane ? safe(() => titlesPointer(brain, CLI)) : '',
    rules.length ? `[brain] Rules on the files you changed:\n${rules.map((n) => `- ${n.id}: ${n.on_fire || n.summary || n.title}`).join('\n')}` : '',
  ].filter(Boolean).join('\n');
}

// SessionStart (startup, resume, clear, compact).
export async function onSession(brain) {
  const input = await readStdin();
  brain.session = input.session_id;
  beat(brain, 'SessionStart');
  if (!brain.exists()) return;
  const note = safe(() => sessionNote(brain, input.source));
  if (note) emit('SessionStart', note);
}

// The words a code search looks for: a Grep/Glob pattern, or a grep/rg/find command line.
const SEARCH_NOISE = new Set('ts tsx js jsx mjs cjs py java kt go rs rb php cs swift md json yaml yml xml html css scss src lib dist test tests spec main index the and'.split(' '));
export function searchWords(input) {
  const ti = input.tool_input || {};
  let q = [ti.pattern, ti.query, ti.glob].filter((x) => typeof x === 'string').join(' ');
  const cmd = typeof ti.command === 'string' ? ti.command : Array.isArray(ti.command) ? ti.command.join(' ') : '';
  if (!q && cmd) {
    // Only searching commands: rg, grep, git grep, ag, ack, find, fd. Their flags are dropped.
    const m = cmd.match(/(?:^|[;&|]\s*)(?:rg|grep|egrep|git\s+grep|ag|ack|find|fd)\s+(.*)$/m);
    if (!m) return '';
    q = m[1].split(/\s+/).filter((a) => !a.startsWith('-') && !/^[./~]/.test(a)).join(' ');
  }
  // Identifiers stay whole (they match neurons' symbols) and are also split into words (terms).
  // Dotted names (a config key such as jwt.expiration, grepped as jwt\.expiration) stay whole too.
  const dotted = (q.replace(/\\\./g, '.').match(/[A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*)+/g) || []).filter((w) => !/\.(java|kt|dart|m?[jt]sx?|py|go|rb|md|ya?ml|json|properties|xml|gradle|sh)$/i.test(w));
  const ids = [...dotted, ...(q.match(/[A-Za-z_][A-Za-z0-9_]{2,}/g) || []).filter((w) => /[a-z][A-Z]|_/.test(w))];
  const words = tokens(q.replace(/([a-z])([A-Z])/g, '$1 $2')).filter((w) => w.length > 2 && !SEARCH_NOISE.has(w) && !/^\d+$/.test(w));
  return [...new Set([...ids, ...words])].slice(0, 12).join(' ');
}

const SEARCH_NOTES_PER_ASK = 10, SEARCH_NOTES_AT_ONCE = 2;
const id0 = (words) => words.split(' ')[0];
// Every line of the repo that names a function, sorted by what it is: calls `name(`, uses without
// parentheses (passed as a callback, a method reference, a call in a language that needs none), and
// comments. It says how far it can be trusted: a name defined twice can't be told apart here.
export function mentionsOf(brain, id, defs, code = loadCodeIndex(brain, { quick: true })) {
  const esc = id.replace(/\$/g, '\\$');
  const lines = (brain.git(['grep', '-n', '-I', '--untracked', '-E', `(^|[^A-Za-z0-9_$])${esc}($|[^A-Za-z0-9_$])`]) || '').split('\n').filter(Boolean)
    .map((l) => l.match(/^(.*?):(\d+):(.*)$/)).filter((m) => m && (!m[1].startsWith('brain/') || code.files[m[1]]) && !defs.some((d) => d.file === m[1] && d.line === Number(m[2])));
  const calls = [], uses = [], said = [], call = new RegExp(`(^|[^\\w$])${esc}\\s*(?:<[^()]*>)?\\(`);
  for (const [, f, n, text] of lines) {
    const at = `${f}:${n}`, code = stripStrings(text).replace(/(^|\s)(?:\/\/|#(?![\w{[(!])).*$/, '$1');
    if (/\.(md|mdx|rst|txt)$/i.test(f) || /^\s*(?:\/\/|#(?!include|define)|\*|\/\*|--|<!--)/.test(text) || !new RegExp(`(^|[^\\w$])${esc}($|[^\\w$])`).test(code)) said.push(at);
    else if (call.test(code)) calls.push(at);
    else if (/^\s*(?:import|from|using|use|export\s*[{*]|require|#include)\b/.test(text)) continue;
    else uses.push(at);
  }
  const show = (xs, max) => xs.slice(0, max).join(', ') + (xs.length > max ? ` and ${xs.length - max} more` : '');
  const where = `defined ${defs.slice(0, 3).map((d) => `${d.file}:${d.line}`).join(', ')}${defs.length > 3 ? ` and ${defs.length - 3} more` : ''}`;
  return [where,
    calls.length ? `called at ${show(calls, 8)}` : `no \`${id}(\` call found by text`,
    uses.length ? `named without a call at ${show(uses, 4)}` : '',
    said.length ? `${said.length} mention(s) in comments, strings or docs` : '',
    new Set(defs.map((d) => d.file)).size > 1 ? `${defs.length} definitions share the name, so a call may reach any of them` : '',
    !calls.length ? 'reflection, dynamic calls and generated code are not seen' : ''].filter(Boolean).join('; ');
}

// PreToolUse on code search (Grep, Glob; a grep or rg in the shell): when neurons already cover
// what is searched for, say so next to the search, so the agent opens their files instead of
// sweeping the tree. Silent when nothing new matches; never blocks.
export async function onPreSearch(brain) {
  const input = await readStdin();
  brain.session = input.session_id;
  beat(brain, 'PreToolUse');
  if (!brain.exists()) return;
  const words = searchWords(input);
  if (!words) return;
  // Notes already shown since this request began are in the agent's context: never repeat them.
  const st0 = brain.loadState(), shown = st0.shown || {}, since = lastAsk(brain)?.at || 0;
  // A note here is one line that points, at most two a search and each once per request: a search is
  // often where a long job moves to a new part, so it must be cheap enough to stay on. Rules come in
  // full when their code is edited, so a line here does not count as having shown one. A read-only ask gets only
  // exact lines, never notes: `review` or `ask` already gave the map.
  const used = st0.search_notes && st0.search_notes.since === since ? st0.search_notes.n : 0;
  // The cap is on notes. Where the searched function is defined and called is an answer, and is
  // given to every search: stopping it would leave later searches looking like empty ones.
  const capped = used >= SEARCH_NOTES_PER_ASK;
  const readOnly = readOnlyAsk(st0.ask || '');
  const res = capped ? null : safe(() => ignite(brain, { text: words, brief: true, remember: false }));
  // Only neurons the searched words match themselves: a neighbour reached by spreading is
  // context for a request, not an answer to this search.
  const hits = readOnly ? [] : (res?.fired || []).filter((f) => f.seed).slice(0, SEARCH_NOTES_AT_ONCE).filter((f) => !(shown[f.id] >= since) && !(shown[`line:${f.id}`] >= since));
  // Where the searched names are defined, and the lines of the matching notes' code that fit the
  // words best: often the line the search was looking for.
  const at = capped ? '' : safe(() => {
    const r = ask(brain, words, { limit: 3 });
    const mine = new Set(hits.map((f) => f.id));
    const idx = r.idx;
    return r.lines.filter((x) => r.q.length && (words.split(' ').includes(x.name) || ownersOf(idx, x.file).some((o) => mine.has(o)))).slice(0, 3).map((x) => `${x.file}:${x.line} ${x.name}`).join(', ');
  });
  // A search for one defined function or method is a search for its callers: answer it. Every
  // call site, from one git grep, so the agent can skip its own sweep (and the read that follows).
  const callers = safe(() => {
    const id = words.split(' ')[0];
    if (!/^[A-Za-z_$][\w$]{3,}$/.test(id) || !/[a-z][A-Z]|_/.test(id)) return '';
    const code = loadCodeIndex(brain, { quick: true });
    const defs = symbolsNamed(code, id).filter((x) => ['function', 'method', 'constructor'].includes(x.kind));
    if (!defs.length) return '';
    return mentionsOf(brain, id, defs, code);
  });
  const key = `at:${words}`;
  if (!hits.length && (!at && !callers || shown[key] >= since)) return;
  { const st = brain.loadState(); st.shown = { ...(st.shown || {}), ...(at || callers ? { [key]: Date.now() } : {}), ...Object.fromEntries(hits.map((f) => [`line:${f.id}`, Date.now()])) }; if (hits.length || at) st.search_notes = { since, n: used + 1 }; brain.saveState(st); }
  const notes = hits.length ? `The files in brackets are where it lives (\`read <id>\` for the note):\n${hits.map(fmtShort).join('\n')}` : '';
  const lines = [at ? `Exact lines: ${at}` : '', callers ? `${id0(words)}: ${callers}` : ''].filter(Boolean).join('\n');
  emit('PreToolUse', `[brain] ${hits.length || at ? `The brain already covers "${words}". ` : ''}${notes}${lines ? `${notes ? '\n' : ''}${lines}` : ''}`);
}

// SubagentStart: a subagent never sees the prompt hook's notes. Give it the neurons the request
// fired, so its exploration starts from the brain too.
export async function onSubagent(brain) {
  const input = await readStdin();
  brain.session = input.session_id;
  beat(brain, 'SubagentStart');
  if (!brain.exists()) return;
  const a = lastAsk(brain);
  const res = a ? safe(() => ignite(brain, { text: a.ask, remember: false })) : null;
  const fired = res ? formatIgnition(res, { header: false }) : '';
  emit('SubagentStart', fired ? `[brain] Notes for the request you are helping with; open their \`code:\` files before you search:\n${fired}` : `[brain] \`${CLI} ignite --text "<your task>"\` says which code and rules it concerns: run it before you search.`);
}

// The change-lane gate, shared by the pre-edit hook and the `gate <path>` command
// (which agents without hooks run themselves). Returns 0 to allow, 2 to block.
// A file that doesn't exist yet is recorded as created by the lane; with `advise` the
// new-file warning is printed now (hookless agents), otherwise post-edit shows it.
export function gate(brain, file, { advise = false } = {}) {
  if (!brain.exists() || process.env.NEUROLANE_GATE === 'off') return 0;
  if (!brain.schema.lanes.required_for_code_edits) return 0;
  const rel = relPath(brain, file);
  if (!rel || isExempt(brain, rel)) return 0;
  const lane = currentLane(brain);
  if (lane) {
    if (!fs.existsSync(path.join(brain.root, rel))) {
      lane.created ||= [];
      if (!lane.created.includes(rel)) { lane.created.push(rel); brain.saveLane(lane); }
      if (advise) { const msg = newFileAdvice(brain, rel); if (msg) process.stdout.write(`${msg}\n`); }
    }
    return 0;
  }
  process.stderr.write(`Blocked by the brain's change-lane protocol: no open lane on branch ${brain.branch()}.\n`
    + `Before editing ${rel}: 1) validate the ask: node brain/neurolane.mjs ignite --text "<ask>" 2) node brain/neurolane.mjs lane open --ask "<ask>" `
    + `3) add provisional neurons/synapses for what changes (neurolane add / neurolane link) and mark replaced ones (neurolane lane remove <id>). Then retry the edit.\n`);
  return 2;
}

// PreToolUse (Edit/Write/MultiEdit/NotebookEdit): block code edits until a lane is open.
export async function onPreEdit(brain) {
  const input = await readStdin();
  brain.session = input.session_id;
  beat(brain, 'PreToolUse');
  const files = editedFiles(input);
  if (brain.exists() && process.env.NEUROLANE_GATE !== 'off' && files.some((f) => { const rel = relPath(brain, f); return rel && !isExempt(brain, rel); })) laneFor(brain);
  let code = 0;
  for (const f of files) code = Math.max(code, gate(brain, f));
  return code;
}

// PostToolUse: fire neurons that own the edited files and record them in the lane.
export async function onPostEdit(brain) {
  const input = await readStdin();
  brain.session = input.session_id;
  beat(brain, 'PostToolUse');
  if (!brain.exists()) return;
  const rels = editedFiles(input).map((f) => relPath(brain, f)).filter((r) => r && !r.startsWith('..'));
  const lane = currentLane(brain);
  const code = [], advice = [], src = [];
  for (const rel of rels) {
    const eco = rel.match(/^brain\/ecosystem\/(socket|plug)s\/(.+)\.ya?ml$/);
    if (eco) { if (lane) { lane.edges = [...new Set([...(lane.edges || []), `${eco[1]}/${eco[2]}`])]; brain.saveLane(lane); } continue; }
    if (rel.startsWith('brain/')) continue;
    src.push(rel);
    const first = lane && !lane.files.includes(rel);
    if (first) { lane.files.push(rel); brain.saveLane(lane); }
    // Warn once, right after the edit that created a file no neuron covers.
    if (first && (lane.created || []).includes(rel)) advice.push(newFileAdvice(brain, rel));
  }
  if (!src.length) return;
  const ti = input.tool_input || {};
  code.push(ti.new_string, ti.content, ti.new_source, ...(ti.edits || []).map((e) => e.new_string));
  // A patch (Codex apply_patch): its added lines are the new code.
  for (const v of Object.values(ti)) if (typeof v === 'string' && v.includes('*** Begin Patch')) code.push(v.split('\n').filter((l) => l.startsWith('+')).map((l) => l.slice(1)).join('\n'));
  const res = ignite(brain, { files: src, code: code.filter(Boolean).join('\n'), signal: 'code-change', brief: true });
  const st = brain.loadState(); st.edit_at = Date.now(); brain.saveState(st);
  const peers = peerNotice(brain, { lane, files: src });
  emit('PostToolUse', [...advice, formatIgnition(res), peers, ...src.map((rel) => safe(() => ecoNudge(brain, rel))), safe(() => factNudge(brain, src))].filter(Boolean).join('\n\n'));
}

// Facts that describe code in these files and no longer match it: said right after the edit, while
// the agent knows what it changed, so notes stay true without a separate pass.
export function factNudge(brain, files) {
  const st = brain.loadState(), since = st.facts_at || lastAsk(brain)?.at || 0;
  // Changed: its code is in a file just edited. Gone: the name left the code in this very edit
  // (a fact about code deleted long ago is check's business, not every later edit's).
  const code = loadCodeIndex(brain);
  st.facts_at = Date.now() + 1; brain.saveState(st); // after the rescan: what it removed is told now, once
  const gone = (b) => b.state === 'gone' && [b.name, b.name.split(/[.:]/).pop(), b.name.split(':')[0]].some((x) => Object.hasOwn(code.removed || {}, x) && code.removed[x] >= since || files.includes(x));
  const all = staleFacts(brain, code, undefined, { drift: true });
  const stale = all.filter((f) => f.bad.some((b) => b.at && files.includes(b.at.replace(/:\d+$/, '')) || gone(b)));
  // Logic changed under a fact with nothing tying the two: one line, not an alarm.
  const near = all.filter((f) => !f.bad.length && f.drift.some((b) => b.touch === 'nearby' && b.at && files.includes(b.at.replace(/:\d+$/, '')))).filter((f) => !(st.near_told || []).includes(f.text));
  if (near.length) { st.near_told = [...(st.near_told || []), ...near.map((f) => f.text)].slice(-100); brain.saveState(st); }
  const nearLine = near.length ? `[brain] The logic under ${near.length} fact(s) changed; confirm: ${near.slice(0, 3).map((f) => `${f.id} "${f.text}"`).join('; ')}${near.length > 3 ? `; ${near.length - 3} more in \`check\`` : ''}` : '';
  if (!stale.length) return nearLine;
  const lines = stale.slice(0, 4).map((f) => `- ${f.id}: "${f.text}" (${f.bad.map((b) => `${b.name} ${b.state}${b.why ? `: ${b.why}` : ''}`).join(', ')})`);
  return `[brain] Facts about code you just changed no longer match it:\n${lines.join('\n')}\nIf a fact still holds, run \`node brain/neurolane.mjs fact <id> --refresh\`; if not, fix it with \`fact <id> --remove N\` and add the new one.${stale.length > 4 ? `\n(${stale.length - 4} more: run check)` : ''}${nearLine ? `\n${nearLine}` : ''}`;
}

// PostToolUse (Bash): a command may have written code (sed, a script, a generator) that the
// Edit hooks never saw. Fire the neurons and rules for what it changed right away, so the
// agent fixes things while it is still in that code rather than at the finish.
export async function onPostBash(brain) {
  const input = await readStdin();
  brain.session = input.session_id;
  beat(brain, 'PostToolUse');
  if (!brain.exists()) return;
  const st = brain.loadState();
  const ask = lastAsk(brain);
  if (!ask) return;
  const since = Math.max(ask.at, st.bash_at || 0, st.edit_at || 0);
  const seen = new Set(st.deleted_seen || []);
  const files = changedSince(brain, since, seen).filter((f) => !f.startsWith('brain/'));
  st.bash_at = Date.now(); st.deleted_seen = [...seen].slice(-200); brain.saveState(st);
  if (!files.length) return;
  const lane = laneFor(brain);
  if (lane) { lane.files = [...new Set([...(lane.files || []), ...files])]; brain.saveLane(lane); }
  const res = ignite(brain, { files: files.slice(0, 20), code: addedCode(brain, files.slice(0, 20), 100_000), signal: 'code-change', brief: true });
  const fired = formatIgnition(res);
  const facts = safe(() => factNudge(brain, files));
  if (fired || facts) emit('PostToolUse', [fired && `[brain] That command changed ${files.length} file(s): ${files.slice(0, 5).join(', ')}${files.length > 5 ? ', ...' : ''}\n${fired}`, facts].filter(Boolean).join('\n\n'));
}

// Bookkeeping the agent used to do by hand: a new source file no neuron covers joins the neuron
// that covers most of the other files in this change. No clear owner: left for `check` to list.
export function cover(brain, lane, changed) {
  const live = [...brain.loadNodes().values()].filter((n) => isLive(n) && !['facet', 'concept', 'vision', 'domain'].includes(n.kind));
  const isTest = (f) => /(^|\/)(tests?|__tests__|integration_test)\/|[._-](test|spec)\.\w+$/i.test(f);
  const src = changed.filter((f) => !isTest(f));
  const fresh = src.filter((f) => !live.some((n) => covers(n, f)) && !brain.git(['-C', path.dirname(path.join(brain.root, f)), 'ls-files', '--', path.basename(f)]));
  if (!fresh.length || fresh.length > 20) return false;
  const score = live.map((n) => [n, src.filter((f) => covers(n, f)).length]).filter(([, c]) => c).sort((a, b) => b[1] - a[1]);
  if (!score.length || score[1]?.[1] === score[0][1]) return false;
  const n = score[0][0];
  n.receptors ||= {};
  n.receptors.paths = [...(n.receptors.paths || []), ...fresh];
  brain.saveNode(n);
  lane.auto_paths = [...(lane.auto_paths || []), ...fresh.map((f) => ({ id: n.id, path: f }))];
  return true;
}

// The rules (concept neurons) that clearly apply to a finished change: the new code uses what they
// name, a changed file is on their own paths, or they are pinned to this kind of ask (a bug fix...).
// Rules only linked to the touched area are shown while the agent writes there (post-edit and
// post-bash), where they cost no extra turn.
export function finishRules(brain, lane, ask = '') {
  const rules = new Map();
  if (lane.files?.length) {
    const seeds = matchSeeds(brain, loadIndex(brain), { files: lane.files, code: addedCode(brain, lane.files) });
    for (const [id] of [...seeds].sort((a, b) => b[1].score - a[1].score)) { const n = brain.get(id); if (n?.kind === 'concept' && rules.size < 4) rules.set(id, n); }
  }
  const intents = askIntents(brain.schema.ignition, ask || [lane.ask, ...(lane.asks || [])].filter(Boolean).join('\n'));
  const pinned = (n) => (n.pin_on || []).some((x) => intents.includes(x));
  if (intents.length) for (const n of brain.loadNodes().values()) if (isLive(n) && pinned(n)) rules.set(n.id, n);
  return [...rules.values()].sort((a, b) => pinned(b) - pinned(a)).slice(0, 6);
}

// Stop: before the agent says it is done, hand it the project rules that apply to what it
// changed that it hasn't seen yet, once per set of changed files; otherwise it stays silent.
export async function onStop(brain) {
  const input = await readStdin();
  brain.session = input.session_id;
  beat(brain, 'Stop');
  if (!brain.exists() || input.stop_hook_active) return;
  const ask = lastAsk(brain);
  const changed = ask ? changedSince(brain, ask.at) : [];
  const lane = changed.length ? laneFor(brain) : currentLane(brain);
  if (!lane) return;
  lane.files = [...new Set([...(lane.files || []), ...changed])];
  if (!lane.files.length) return;
  if (cover(brain, lane, changed)) brain.saveLane(lane);
  const key = [brain.session || '', ...[...lane.files].sort()].join('|');
  if (lane.finish_checked === key) return;
  const rules = finishRules(brain, lane, ask?.ask);
  lane.finish_checked = key;
  brain.saveLane(lane);
  // Only rules this session hasn't been shown: one it already saw it has weighed, and asking again
  // costs a whole turn that almost always answers "complies". The exception is a rule that names
  // files a change must touch (must_change): when none was touched, it was not followed.
  const shown = brain.loadState().shown || {};
  const intents = askIntents(brain.schema.ignition, ask?.ask || '');
  const missing = (n) => (changed.length && (n.pin_on || []).some((x) => intents.includes(x)) ? (n.must_change || []).filter((g) => !changed.some((f) => globMatch(g, f))) : []);
  const unseen = rules.filter((n) => !shown[n.id] || missing(n).length);
  if (!unseen.length) return;
  const st = brain.loadState();
  st.shown ||= {};
  for (const n of unseen) st.shown[n.id] = Date.now();
  brain.saveState(st);
  // A rule pinned to this kind of ask comes in full; the others as their one-line summary.
  const list = unseen.map((n) => `- ${n.id}: ${n.summary || n.title}${n.on_fire && n.pin_on?.length && !shown[n.id] ? `\n    now: ${n.on_fire}` : ''}${missing(n).length ? `\n    not changed yet: ${missing(n).join(', ')}` : ''}`).join('\n');
  process.stdout.write(JSON.stringify({
    decision: AGENTS[agent].block,
    reason: `[brain] Project rules that are new to you or not followed yet apply to your change (${lane.files.length} changed file(s)):\n${list}\nIf your change already follows them, finish now without comment. Otherwise fix only what breaks them.`,
  }));
}
