// Claude Code hook handlers. Wired in .claude/settings.json; they read the hook
// JSON on stdin and never need a server. Agents without hooks call `gate` and `ignite` directly.
import fs from 'node:fs';
import path from 'node:path';
import { globMatch, isLive } from './store.mjs';
import { ignite, matchSeeds, formatIgnition, askIntents } from './ignite.mjs';
import { loadIndex } from './graph.mjs';
import { currentLane, openLane } from './lanes.mjs';
import { newFileAdvice, covers } from './layout.mjs';
import { relatedPeers, formatPeers, unseen } from './peers.mjs';

// Related lanes from other sessions not shown yet. Never lets a peer lookup break a hook.
function peerNotice(brain, opts) {
  try { return formatPeers(unseen(brain, relatedPeers(brain, opts))); } catch { return ''; }
}
import { ecoNudge, ecoPointer, hasEco } from './ecosystem.mjs';
import { changesPointer } from './registry.mjs';

async function readStdin() {
  if (process.stdin.isTTY) return {};
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  try { return JSON.parse(data || '{}'); } catch { return {}; }
}

const emit = (event, context) => {
  if (!context) return;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: context } }));
};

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
export function changedSince(brain, since) {
  const subs = (brain.git(['config', '-f', '.gitmodules', '--get-regexp', '^submodule\\..*\\.path$']) || '').split('\n').map((l) => l.split(/\s+/).slice(1).join(' ')).filter((d) => d && fs.existsSync(path.join(brain.root, d, '.git')));
  const out = [];
  for (const dir of ['', ...subs]) {
    const st = brain.git(['-C', path.join(brain.root, dir), '-c', 'core.quotePath=false', 'status', '--porcelain', '-z', '-uall', '--no-renames', '--ignore-submodules=all']);
    // brain.git trims, so the first entry can have lost a leading space.
    for (const e of (st || '').split('\0').filter(Boolean)) {
      const rel = path.posix.join(dir, e.replace(/^\s?[ MADRCUT?!]{1,2} /, ''));
      let st1; try { st1 = fs.statSync(path.join(brain.root, rel)); } catch { continue; }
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
  if (!brain.exists()) return;
  const prompt = input.prompt || '';
  const res = ignite(brain, { text: prompt });
  if (prompt.trim()) {
    const st = brain.loadState();
    st.ask = prompt.trim().replace(/\s+/g, ' ').slice(0, 400);
    st.asked_at = Date.now();
    brain.saveState(st);
  }
  const parts = [];
  const fired = formatIgnition(res);
  if (fired) parts.push(fired);
  if (fired && res.fired.some((f) => f.n.receptors?.paths?.length)) parts.push('[brain] Open the code: files above directly; a small change needs no brain commands.');
  const peers = peerNotice(brain, { lane: currentLane(brain), text: prompt });
  if (peers) parts.push(peers);
  const eco = safe(() => ecoPointer(brain, prompt));
  if (eco) parts.push(eco);
  const upstream = safe(() => (hasEco(brain) ? changesPointer(brain) : ''));
  if (upstream) parts.push(upstream);
  if (brain.schema.lanes.required_for_code_edits && !currentLane(brain)) {
    parts.push(brain.schema.lanes.auto_open === false
      ? `[brain] No change lane is open on branch ${brain.branch()}. If this request changes code: validate it against the neurons above, then run \`node brain/neurolane.mjs lane open --ask "<the ask>"\`, add provisional neurons/links for what changes, and mark replaced neurons with \`lane remove <id>\`. Code edits are blocked until the lane exists.`
      : `[brain] No change lane is open on branch ${brain.branch()}: one opens by itself from this request on your first edit. Small change (a fix, or code a neuron above already covers): just make it, and \`update\` a neuron only if what it says is no longer true. New capability, or one that replaces or conflicts with a neuron: add, link or \`lane remove\` neurons as the protocol says.`);
  }
  emit('UserPromptSubmit', parts.join('\n\n'));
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
  const file = input.tool_input?.file_path || input.tool_input?.notebook_path;
  if (brain.exists() && process.env.NEUROLANE_GATE !== 'off') {
    const rel = relPath(brain, file);
    if (rel && !isExempt(brain, rel)) laneFor(brain);
  }
  return gate(brain, file);
}

// PostToolUse: fire neurons that own the edited file and record it in the lane.
export async function onPostEdit(brain) {
  const input = await readStdin();
  brain.session = input.session_id;
  if (!brain.exists()) return;
  const rel = relPath(brain, input.tool_input?.file_path || input.tool_input?.notebook_path);
  if (!rel || rel.startsWith('..')) return;
  const eco = rel.match(/^brain\/ecosystem\/(socket|plug)s\/(.+)\.ya?ml$/);
  if (eco) {
    const l = currentLane(brain);
    if (l) { l.edges = [...new Set([...(l.edges || []), `${eco[1]}/${eco[2]}`])]; brain.saveLane(l); }
    return;
  }
  if (rel.startsWith('brain/')) return;
  const lane = currentLane(brain);
  const first = lane && !lane.files.includes(rel);
  if (first) { lane.files.push(rel); brain.saveLane(lane); }
  // Warn once, right after the edit that created a file no neuron covers.
  const advice = first && (lane.created || []).includes(rel) ? newFileAdvice(brain, rel) : '';
  const ti = input.tool_input || {};
  const code = [ti.new_string, ti.content, ti.new_source, ...(ti.edits || []).map((e) => e.new_string)].filter(Boolean).join('\n');
  const res = ignite(brain, { files: [rel], code, signal: 'code-change', brief: true });
  const st = brain.loadState(); st.edit_at = Date.now(); brain.saveState(st);
  const peers = peerNotice(brain, { lane, files: [rel] });
  emit('PostToolUse', [advice, formatIgnition(res), peers, safe(() => ecoNudge(brain, rel))].filter(Boolean).join('\n\n'));
}

// PostToolUse (Bash): a command may have written code (sed, a script, a generator) that the
// Edit hooks never saw. Fire the neurons and rules for what it changed right away, so the
// agent fixes things while it is still in that code rather than at the finish.
export async function onPostBash(brain) {
  const input = await readStdin();
  brain.session = input.session_id;
  if (!brain.exists()) return;
  const st = brain.loadState();
  const ask = lastAsk(brain);
  if (!ask) return;
  const since = Math.max(ask.at, st.bash_at || 0, st.edit_at || 0);
  const files = changedSince(brain, since).filter((f) => !f.startsWith('brain/'));
  st.bash_at = Date.now(); brain.saveState(st);
  if (!files.length) return;
  const lane = laneFor(brain);
  if (lane) { lane.files = [...new Set([...(lane.files || []), ...files])]; brain.saveLane(lane); }
  const res = ignite(brain, { files: files.slice(0, 20), code: addedCode(brain, files.slice(0, 20), 100_000), signal: 'code-change', brief: true });
  const fired = formatIgnition(res);
  if (fired) emit('PostToolUse', `[brain] That command changed ${files.length} file(s): ${files.slice(0, 5).join(', ')}${files.length > 5 ? ', ...' : ''}\n${fired}`);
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

// The rules (concept neurons) that apply to a lane's work: those its touched files reach
// through the graph, and those pinned to the kind of ask it was opened for (a bug fix...).
export function finishRules(brain, lane) {
  const rules = new Map();
  // Rules the new code itself calls for come first: the surest sign that they apply.
  if (lane.files?.length) {
    const seeds = matchSeeds(brain, loadIndex(brain), { code: addedCode(brain, lane.files) });
    for (const [id] of [...seeds].sort((a, b) => b[1].score - a[1].score).slice(0, 4)) rules.set(id, brain.get(id));
  }
  if (lane.files?.length) {
    const res = ignite(brain, { files: lane.files, signal: 'code-change', remember: false });
    for (const f of res.fired) if (f.n.kind === 'concept') rules.set(f.id, f.n);
  }
  const asks = [lane.ask, ...(lane.asks || [])].filter(Boolean).join('\n');
  const intents = askIntents(brain.schema.ignition, asks);
  if (intents.length) {
    for (const n of brain.loadNodes().values()) {
      if (isLive(n) && (n.pin_on || []).some((x) => intents.includes(x))) rules.set(n.id, n);
    }
  }
  if (asks) {
    const res = ignite(brain, { text: asks, remember: false });
    for (const f of res.fired) if (f.n.kind === 'concept') rules.set(f.id, f.n);
  }
  const pinned = (n) => (n.pin_on || []).some((x) => intents.includes(x));
  return [...rules.values()].sort((a, b) => pinned(b) - pinned(a)).slice(0, 6);
}

// Stop: before the agent says it is done, hand it the project rules that apply to what it
// changed that it hasn't seen yet, once per set of changed files; otherwise it stays silent.
export async function onStop(brain) {
  const input = await readStdin();
  brain.session = input.session_id;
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
  const rules = finishRules(brain, lane);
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
    decision: 'block',
    reason: `[brain] Project rules that are new to you or not followed yet apply to your change (${lane.files.length} changed file(s)):\n${list}\nIf your change already follows them, finish now without comment. Otherwise fix only what breaks them.`,
  }));
}
