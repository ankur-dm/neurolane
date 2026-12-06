// Claude Code hook handlers. Wired in .claude/settings.json; they read the hook
// JSON on stdin and never need a server. Agents without hooks call `gate` and `ignite` directly.
import fs from 'node:fs';
import path from 'node:path';
import { globMatch } from './store.mjs';
import { ignite, formatIgnition } from './ignite.mjs';
import { currentLane } from './lanes.mjs';
import { newFileAdvice } from './layout.mjs';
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

function relPath(brain, p) {
  if (!p) return null;
  const abs = path.isAbsolute(p) ? p : path.resolve(brain.root, p);
  return path.relative(brain.root, abs).replace(/\\/g, '/');
}

// The ecosystem is optional: a broken file there must never break a hook.
const safe = (fn) => { try { return fn(); } catch { return ''; } };

const isExempt = (brain, rel) => rel.startsWith('..') || (brain.schema.lanes.exempt_paths || []).some((g) => globMatch(g, rel));

// UserPromptSubmit: fire neurons for the prompt and remind about the lane protocol.
export async function onPrompt(brain) {
  const input = await readStdin();
  if (!brain.exists()) return;
  const prompt = input.prompt || '';
  const res = ignite(brain, { text: prompt });
  const parts = [];
  const fired = formatIgnition(res);
  if (fired) parts.push(fired);
  const peers = peerNotice(brain, { lane: currentLane(brain), text: prompt });
  if (peers) parts.push(peers);
  const eco = safe(() => ecoPointer(brain, prompt));
  if (eco) parts.push(eco);
  const upstream = safe(() => (hasEco(brain) ? changesPointer(brain) : ''));
  if (upstream) parts.push(upstream);
  if (brain.schema.lanes.required_for_code_edits && !currentLane(brain)) {
    parts.push(`[brain] No change lane is open on branch ${brain.branch()}. If this request changes code: validate it against the neurons above, then run \`node brain/neurolane.mjs lane open --ask "<the ask>"\`, add provisional neurons/links for what changes, and mark replaced neurons with \`lane remove <id>\`. Code edits are blocked until the lane exists.`);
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
  return gate(brain, input.tool_input?.file_path || input.tool_input?.notebook_path);
}

// PostToolUse: fire neurons that own the edited file and record it in the lane.
export async function onPostEdit(brain) {
  const input = await readStdin();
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
  const res = ignite(brain, { files: [rel], signal: 'code-change' });
  const peers = peerNotice(brain, { lane, files: [rel] });
  emit('PostToolUse', [advice, formatIgnition(res), peers, safe(() => ecoNudge(brain, rel))].filter(Boolean).join('\n\n'));
}
