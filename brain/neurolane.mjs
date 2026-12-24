#!/usr/bin/env node
// neurolane: the neural knowledge graph CLI. Zero dependencies, Node 18+.
// Run from anywhere inside the repo: node brain/neurolane.mjs <command> [args]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Brain, UserError, DEFAULT_SCHEMA, OLD_TUNING, today, findBrain } from './engine/store.mjs';
import { stringifyYaml } from './engine/yaml.mjs';
import { buildIndex, loadIndex, overview, expand, pathTo, readNode, links, search, impact, pack } from './engine/graph.mjs';
import { ignite, formatIgnition } from './engine/ignite.mjs';
import { review, formatCodeReview, reviewJson } from './engine/review.mjs';
import { bootMap, formatBoot, writeBoot, BOOT_ID } from './engine/boot.mjs';
import { bootAdd } from './engine/launch.mjs';
import { tableList, tablePage, runChecks } from './engine/tables.mjs';
import { splitRelease, releasePart, releaseLeft } from './engine/release.mjs';
import { rules, rulesFor, gaps, ruleTitles, readMany } from './engine/rules.mjs';
import { startProbe, pass, suspect, judge, verdict, probeReport } from './engine/probe.mjs';
import { sweep, pick, split, partFiles, unread, sweepStatus, forget, readShare } from './engine/sweep.mjs';
import { pathLeads, leadLine, lookup, changeLeads, mixed, factMap, answer } from './engine/habits.mjs';
import { attackMap, formatAttack, writeUsecases, USECASES_ID } from './engine/attack.mjs';
import { ask, formatAnswer, answerJson, staleFacts, stampFact, parseFact, buildCodeIndex } from './engine/ask.mjs';
import { loadCodeIndex, filesOwnedBy, HASH_V } from './engine/codeindex.mjs';
import { openLane, currentLane, currentLane as laneOf, markRemoval, mergeLane, syncMain, promoteLane, promoteMerged, dropLane, laneStatus } from './engine/lanes.mjs';
import { check, rollup } from './engine/maintenance.mjs';
import { onPrompt, onPreEdit, onPostEdit, onPostBash, onStop, onSession, onPreSearch, onSubagent, gate, setAgent } from './engine/hooks.mjs';
import { install, parseTargets, doctor } from './engine/install.mjs';
import { writeViewer } from './engine/viewer.mjs';
import { analyzeLayout, formatLayout, repoFiles, writeLayout, LAYOUT_ID } from './engine/layout.mjs';
import { VERSION } from './engine/version.mjs';
import { publishLane, relatedPeers, formatPeers, collectPeers } from './engine/peers.mjs';
import { loadOwn, initEco, addEco, updateEco, removeEco, addPeer, exportCard, checkEco, overviewEco, showEco, impactEco, join, formatJoin, loadPeers, ecoDir, findConnection, formatConnections, showConnection, interdeps, formatInterdeps, markOk, discoverLocal, recordDiscovery, reviewNeeded, formatReview, redundantCopies, contractFor, resolvePeers, formatPeerStatus, updatePeers, mapPeer } from './engine/ecosystem.mjs';
import { registryDir, registryCardsFor, dependents, formatDependents, publish, changes, formatChanges, formatNeighbourhood, cascade, formatCascade, readObserved, observed, formatObserved } from './engine/registry.mjs';

const HELP = `neurolane ${VERSION}: neural knowledge graph for AI agents (no server, files in brain/)

Explore (pull)
  overview [--all]                      vision and top branches, summaries only
  expand <id> [--depth N] [--all]       branches and facets of a neuron
  read <id> [--tier summary|digest|full]
  read <id> <id> ...                    several notes at once, one line each; short names from
                                        rules --titles work too
  path <id>                             breadcrumb from the vision down
  links <id> [--type T]                 synapses with their notes
  ask "<question>" [--json] [--limit 3] one call for a question: the owning neuron, the code lines
                                        (file:line, what they call), the sentences that answer,
                                        rules and links; flags notes whose code changed since
  review [--base <ref>] [--json] [--limit 25]
                                        one call to review a change: the diff against the base
                                        (default: where this branch left main, else HEAD), each
                                        changed definition with its callers, calls whose arguments
                                        no longer fit the signature they call, facts the change
                                        touches, and the neurons and rules that own the files
  review --split [n] [--base <ref>]     a change too big for one reader (a release, a long branch):
                                        cut it into n even parts, one per agent, each changed place
                                        with the unchanged code that relies on it. Then each agent:
                                        review --part <number>, again until it is done;
                                        review --left names what no agent was shown
  boot [--write] [--depth 4] [--json] [--limit 30]
                                        how the system starts: every launcher in the repo (Dockerfile,
                                        Makefile, justfile, scripts, npm, compose, CI, k8s, systemd,
                                        platform files, console scripts, main classes) followed to
                                        the code it runs, plus mains and server starts in the code;
                                        the chain of definitions they call, env vars read on the way
                                        (required when read with no default), compose services, and
                                        the start commands it could not trace. review ranks changes
                                        on this path first. --write saves it as facet.boot (init
                                        does this when the brain is built)
  attack [--write] [--json] [--limit 25]
                                        self-attack: treat the code as possibly broken, find its use
                                        cases (routes, commands, jobs -> guards they pass, changes they
                                        make) and the edge cases it already has: paths that reach a
                                        change without the guard the others pass, calls that don't fit
                                        their definition, keys read as always present that the rest of
                                        the code treats as optional, accepted-value tables missing a
                                        form something sends. Handled negatives are not findings.
                                        --write saves the use cases as facet.usecases
  sweep <folder|file|file:fn,fn> ...    read code without reading it twice: only its logic (no comments,
                                        imports, log lines), and only what no session was shown since
                                        it changed. ?? lines: what similar places do that this doesn't
  sweep --split [n]                     an audit of the whole codebase: divide it into n even parts, one
                                        per agent, neighbours together; without n, parts one agent can
                                        read in full. Then each agent: sweep --part <number>, again
                                        until it is done. Only code not read since it changed counts
  sweep --left [folder ...]             what nobody has read yet: folders, or a folder's functions
  sweep [--only <folder,...>]           no choice of your own: the next page, most telling code first.
                                        --status: how much was shown; --again: start over;
                                        --chars 28000: page size
  rules [--kept 1,3-5] [--broken 2]     check the facts neurons hold: the next page of rules, each with
                                        all the code it is about. Verdicts are kept in brain/rules.json
                                        until that code changes; --status: how many are checked;
                                        --for <files, folders or @list>: only the rules about them, no
                                        code (--page n). Cheapest way to read code knowing its rules
                                        --titles [--page n]: every team rule by its title, to choose
                                        the ones that bind a job and read them in one call
                                        --gaps [page]: functions no rule is about, to write rules for
  probe start [--base <ref>] [folder ...] [--all]
                                        a fault hunt by many agents: cut a release (--base) or the
                                        product as it is (around its tables; --all: file by file) into
                                        parts, and say which agents to start on them
  probe pass <a|b|c> [--share 1/2]      a strong model reads all of it, page by page, new, changed and
                                        least read code first, and files doubts:
                                        probe suspect <file:line> "<what breaks>" --why "<the code>"
  probe judge [--share 1/3]             a strong model gets each doubt with its code, and answers:
                                        probe verdict <n> real|old|no|open "<evidence>" ...
  probe report                          what is real, already so before, open, and not read by anyone;
                                        keeps what was read and refuted in brain/checks/ for next time
  tables [folder]                       every table the product keeps, and how many places make, change
                                        and remove its records
  tables <name> <name> ...              what those tables promise (columns, rules, what points at them)
                                        beside every place that makes, reads, changes or removes their
                                        records: enough to derive what should obviously work
  checks run ["<test command>"] [--with <files>] [--base <older ref>]
                                        run such checks on this code and on an older version: failing on
                                        both is a bug nobody knew, failing only now a regression. Kept in
                                        brain/checks.json; without a command all kept ones run again
  habits <name> [--full]                the common-sense path: where a thing lives and its lookalikes
                                        (--full: who creates, sets, checks, computes from, removes it)
  habits <file>[:line] | --diff [--base R] | --scan [folder] [--limit 20]
                                        places that break a habit of the code like them: a step, an
                                        argument, a class member, a boundary or a condition that most
                                        others have. At most 3 lines for a file or a change
  habits --ok <file:line> "why"         this difference is right: kept in brain/answers.json, and not
                                        asked again until that function changes
  habits --map [folder|file] [--limit 120]
                                        for an audit: one line per function that looks up or changes
                                        stored things, with the rules it declares, what it looks up
                                        by, the conditions it tests and what it changes, side by side
  boot add "<command or file>" [--why ...] [--dir <folder>]
                                        record a way it starts that the repo can't show (brain/boot.yaml)
  search <words>                        find neurons (same ranking as ask), with their best code line
  impact <id> [--threshold 0.2] [--signal product-change]
  pack <id> [--budget 4000]             minimal context for a job, within a token budget
  layout [--write]                      folders, naming and test placement of this repo;
                                        --write saves it as facet.layout for agents to follow

Self-ignition (push)
  ignite --text "..." | --files a,b [--signal S] [--dry]

Write
  init [--vision "..."]                 create brain/ with schema and a vision neuron
  add <id> --kind K --parent P --title T --summary S [--on-fire N] [--terms a,b:0.8]
      [--symbols X,Y] [--paths "src/**"] [--status S] [--refs r1,r2] [--tags t] [--fires-on s1,s2]
      [--threshold 0.3] [--permanent]   (inside an open lane, new neurons are provisional)
  update <id> --field value ... [--note "changelog line"]
  fact <id> "<text with @symbol anchors>"   add a fact tied to the code it describes; anchors
                                        are stamped with the code's hash, so ask and check flag
                                        the fact when that code changes
  fact <id> --list | --refresh [N] | --remove N
  index                                 build or refresh the code index now (ask and hooks do it
                                        by themselves; the prompt hook builds a cold one in the background)
  link <from> <to> --type T [--weight 0.8] [--note "..."] [--direction both|forward] [--conducts a,b]
  unlink <from> <to> --type T

Change lanes (every code change goes through one)
  lane open --ask "..." [--connection "<id>"]
                                        validate the ask and open a lane for this branch;
                                        --connection scopes it to one plug-to-socket connection
  lane status [name] | lane list
  lane peers [--text "..."] [--files a,b] [--all]
                                        other sessions' open lanes that relate to this change
                                        (other branches, pushed or local, and other worktrees),
                                        labelled CONFLICTS, OVERLAPS, BUILDS ON or BUILT ON;
                                        --all also lists unrelated ones with their score
  lane remove <id> [--reason R] [--superseded-by a,b]   mark a neuron for removal
  lane merge [name]                     on merge to main: removals become obsolete
  lane sync                             on main: merge every lane that arrived via a merge
  lane promote [name|--merged]          on production deploy: provisional becomes permanent
  lane drop [name]                      closed branch, revert or rollback: undo the lane
  gate <path>                           exit 2 with the reason if editing <path> needs a lane that isn't open;
                                        for a new file no neuron covers, print what to extend instead

Ecosystem (a service's edges, in brain/ecosystem/; never loaded by ignite)
  eco init --service <name> [--summary S] [--owner O] [--runtime R]
      [--plug-base /api] [--socket-base /api]   path prefix the code leaves out (baseURL, context path)
      [--tier edge|core|data] [--registry <folder>]
  eco add socket|plug <id> --sig "http POST /v1/orders" [--summary S] [--fields a:string!,b:int]
      [--returns x:string] [--version 1.0.0] [--clients a,b] [--target svc] [--expects ^1.2]
      [--auth A] [--limits L] [--config K] [--paths "src/**"] [--owner O] [--source S]
      [--calls plug,plug] [--any-of "a,b;c,d"] (socket) [--via socket] [--timeout-ms N]
      [--retries 3:exponential:429] [--base /api] [--external] (plug) [--passthrough] (the data
      flows on unchanged, so a contract change cascades at full strength). Fields: name:type, "!" required,
      "?" optional (reads only), enum(A,B) and list<T> allowed.
  eco update <id> --field value ...     change given fields only (lane drop restores the old file)
  eco remove <id>                       delete a socket or plug (lane drop restores it)
  eco overview                          sockets, plugs, ops and peers, one line each
  eco show <id> | eco show ops/<devops|config|security|limits>
  eco check                             validate against neurolane-eco/v1
  eco export                            write card.json (the published plug) and its fingerprint
  eco peer add <name> <git url[#ref] | path> [--ref main]
                                        another service: a link (only the link and a pinned commit are
                                        stored; its brain/ecosystem is fetched on demand into a cache
                                        keyed by commit) or a local repo, ecosystem folder or card.json
  eco peers [update [name]]             each peer's status (resolved, cached, inferred, unmapped,
                                        unresolved); update moves link pins to their ref's latest commit
  eco peer map <name>                   start an inferred map of a linked repo with no ecosystem
                                        (kept in the cache, never written to that repo)
  eco join [peer ...] [--with path,path] [--budget 2000]
                                        pair plugs to sockets across services, judge each pair,
                                        and list how connections depend on each other
  eco connections [--with ...]          every plug-to-socket connection, its verdict and lanes
  eco connection "<id or part>"         one connection alone: both ends, verdict, dependencies
  eco impact <socket-id> [--with ...]   clients, upstream and downstream connections a change reaches
  eco ok <id> [--note "..."]            this lane reviewed a socket/plug and it is unchanged
  eco contract <plug>                   the provider's contract for a plug, read where it lives (no copy)

Ecosystem registry (many services: --registry <folder>, NEUROLANE_REGISTRY or service.yaml registry:)
  eco publish [--main] [--copy]         publish this service: a link and commit when brain/ecosystem is
                                        committed and pushed, else a copy of the card; from an open lane
                                        it goes in flight; clients whose connection changed are notified
  eco dependents [socket] [--observed traffic]
                                        who calls this service: registry, peers and traffic; checks
                                        known_clients; search terms for callers nobody registered
  eco changes [--seen]                  upstream changes that reached this service's plugs, and open
                                        lanes elsewhere that would change them
  eco neighbourhood [--hops 1]          services within k hops, read from the index only
  eco join|connections|impact --registry R [--hops 1]   join with registry cards (k hops when given)
  eco cascade <socket> [--service S] [--kind contract|latency] [--decay 0.5] [--threshold 0.2]
                                        how far a change travels upstream: tiers, indirect chains,
                                        diamonds (routes), cycles; hubs summarised
  eco observed <traffic file>           traffic (gateway logs, OTel) vs declared: seen-but-undeclared,
                                        declared-but-unseen. Lines: "client server METHOD /path [count]"
  eco discover --local <dir,dir> [--add]
                                        find other services' brains and API specs on disk
                                        (ask the person which folders first); --add makes them peers

Lifecycle and health
  check                                 validate; list stale summaries and obsolete candidates
  rollup [--mark <id>]                  list parents whose summaries need rewriting
  archive <id>                          move an obsolete neuron to brain/_archive (ask first)
  build                                 rebuild index.json and receptors.json
  view                                  write brain/viewer.html (open it in a browser)

Setup
  install [--target claude,codex,agents,gemini,copilot|all]
                                        wire the protocol, skills and hooks into your agents
                                        (default: claude,codex,agents). Rerun after every upgrade.
  doctor                                check each installed agent: instructions, skills, hooks,
                                        and whether its hooks have actually run
  version                               print the installed neurolane version

Hooks (called by the agents' hook configs that install writes)
  hook session | prompt | pre-search | subagent | pre-edit | post-edit | post-bash | stop [--agent claude|codex|gemini]`;

function parseArgs(argv) {
  const pos = [], flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const eq = k.indexOf('=');
      if (eq >= 0) flags[k.slice(0, eq)] = k.slice(eq + 1);
      else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) flags[k] = argv[++i];
      else flags[k] = true;
    } else pos.push(a);
  }
  return { pos, flags };
}
const list = (v) => (v === undefined || v === true ? undefined : String(v).split(',').map((s) => s.trim()).filter(Boolean));
const num = (v, d) => (v === undefined || v === true ? d : Number(v));

function init(brain, flags) {
  fs.mkdirSync(brain.nodesDir, { recursive: true });
  fs.mkdirSync(brain.lanesDir, { recursive: true });
  const sp = path.join(brain.dir, 'schema.yaml');
  if (!fs.existsSync(sp)) {
    // Tuning values stay out of the file, so a later release can still improve them.
    const schema = structuredClone(DEFAULT_SCHEMA);
    for (const k of [...Object.keys(OLD_TUNING), 'rule_lines']) delete schema.ignition[k];
    fs.writeFileSync(sp, `# Registry for the brain. Add kinds, facets, synapse types or signals here; no code changes needed.\n# How many notes fire (top_k, full_notes, concept_slots, rule_lines, content_weight) follows the release unless set under ignition.\n${stringifyYaml(schema)}`);
  }
  if (!fs.existsSync(brain.synFile())) fs.writeFileSync(brain.synFile(), 'synapses: []\n');
  const gi = path.join(brain.dir, '.gitignore');
  if (!fs.existsSync(gi)) fs.writeFileSync(gi, '.state/\nviewer.html\n');
  brain.invalidate();
  brain._schema = null;
  if (flags.vision && !brain.get('vision')) {
    brain.saveNode({ id: 'vision', kind: 'vision', title: flags.title || 'Vision', lifecycle: 'active', version: 1, created: today(), updated: today(),
      summary: String(flags.vision), receptors: { terms: [], symbols: [], paths: [] }, body: `## Digest\n\n${flags.vision}\n` });
  }
  // Building the brain records how the system starts (facet.boot) when the repo has code.
  let boot = '';
  try { if (!brain.get(BOOT_ID)) { const b = bootMap(brain); if (b.entries.length || b.launch?.untraced.length) { const n = writeBoot(brain, b); boot = ` Recorded how it starts in ${BOOT_ID}${b.launch?.untraced.length ? ` (${b.launch.untraced.length} start command(s) not traced: run boot to see them)` : ''}.`; void n; } } } catch { /* no code yet */ }
  // And the use cases the code implements (facet.usecases), for self-attack.
  try { if (!brain.get(USECASES_ID)) { const a = attackMap(brain); if (a.cases.length) { writeUsecases(brain, a); boot += ` Recorded ${a.cases.length} use case(s) in ${USECASES_ID}.`; } } } catch { /* no code yet */ }
  buildIndex(brain);
  return `Brain ready at ${path.relative(process.cwd(), brain.dir) || '.'}.${boot} Next: neurolane layout --write to record the repo's structure, then /brain-map to grow it, or neurolane add ...`;
}

function addNode(brain, id, f) {
  if (!id) throw new UserError('Usage: neurolane add <id> --kind K --parent P --title T --summary S');
  if (brain.get(id)) throw new UserError(`${id} already exists. Use: neurolane update ${id} --field value`);
  const kind = f.kind || 'task';
  if (!brain.schema.kinds.includes(kind)) throw new UserError(`Unknown kind "${kind}". Known: ${brain.schema.kinds.join(', ')}. Add new kinds in brain/schema.yaml.`);
  if (f.parent && !brain.get(f.parent)) throw new UserError(`Parent "${f.parent}" does not exist.`);
  if (!f.parent && kind !== 'vision') throw new UserError('Every neuron except the vision needs --parent.');
  const lane = f.permanent ? null : currentLane(brain);
  const n = {
    id, kind, title: f.title || id, parent: f.parent, lifecycle: lane ? 'provisional' : 'active', status: f.status,
    lane: lane?.name, version: 1, created: today(), updated: today(), summary: f.summary || '', on_fire: f['on-fire'],
    receptors: { terms: list(f.terms) || [], symbols: list(f.symbols) || [], paths: list(f.paths) || [] },
    fires_on: list(f['fires-on']), threshold: f.threshold !== undefined ? Number(f.threshold) : undefined,
    refs: list(f.refs) || [], tags: list(f.tags) || [], owner: f.owner,
    body: `## Digest\n\n${f.digest || ''}\n\n## Body\n\n${f.body || ''}\n`,
  };
  brain.saveNode(n);
  if (lane) { lane.nodes.push(id); brain.saveLane(lane); }
  const words = (n.summary.match(/\S+/g) || []).length;
  return `Added ${id} (${kind}, ${n.lifecycle}${lane ? ` in lane ${lane.name}` : ''}).${words > brain.schema.summary_words.summary ? ` Warning: summary is ${words} words.` : ''}`;
}

const SCALAR_FIELDS = ['title', 'parent', 'kind', 'status', 'summary', 'on-fire', 'owner', 'threshold', 'lifecycle'];
function updateNode(brain, id, f) {
  const n = brain.require(id);
  const changed = [];
  for (const k of SCALAR_FIELDS) if (f[k] !== undefined) {
    const key = k.replace('-', '_');
    n[key] = key === 'threshold' ? Number(f[k]) : f[k];
    changed.push(key);
  }
  for (const k of ['terms', 'symbols', 'paths']) if (f[k] !== undefined) { n.receptors[k] = list(f[k]); changed.push(k); }
  for (const k of ['refs', 'tags', 'fires-on', 'superseded-by']) if (f[k] !== undefined) { n[k.replace('-', '_')] = list(f[k]); changed.push(k); }
  if (f.digest !== undefined) {
    n.body = /^##\s+Digest/m.test(n.body) ? n.body.replace(/(^##\s+Digest\s*\n)([\s\S]*?)(?=^##\s|$(?![\s\S]))/m, `$1\n${f.digest}\n\n`) : `## Digest\n\n${f.digest}\n\n${n.body}`;
    changed.push('digest');
  }
  if (!changed.length) throw new UserError('Nothing to update. Pass fields such as --summary, --on-fire, --terms, --status.');
  if (f.lifecycle && !brain.schema.lifecycle.includes(f.lifecycle)) throw new UserError(`Unknown lifecycle ${f.lifecycle}.`);
  n.version = (n.version || 1) + 1;
  n.updated = today();
  n.changelog = [...(n.changelog || []), `${today()} v${n.version}: ${f.note || `updated ${changed.join(', ')}`}`];
  brain.saveNode(n);
  // Record it in the open lane so parallel sessions can see which neurons this branch reshapes.
  const lane = currentLane(brain);
  if (lane && !(lane.nodes || []).includes(id) && !(lane.updates || []).includes(id)) {
    lane.updates = [...(lane.updates || []), id];
    brain.saveLane(lane);
  }
  return `Updated ${id} to v${n.version} (${changed.join(', ')}).`;
}

// Facts tied to code: "<text> @symbol" lines on a neuron, each anchor stamped with that code's
// hash so ask and check can tell when the code changed after the fact was written.
function factCmd(brain, pos, f) {
  const [id, ...rest] = pos;
  if (!id) throw new UserError('Usage: neurolane fact <id> "<text with @symbol anchors>" | --list | --refresh [N] | --remove N');
  const n = brain.require(id);
  const facts = [...(n.facts || [])];
  const code = loadCodeIndex(brain);
  const show = () => facts.length ? facts.map((x, i) => `${i + 1}. ${x}`).join('\n') : `${id} has no facts yet.`;
  if (f.list) {
    const bad = new Map(staleFacts(brain, code, [n]).map((s) => [s.text, s]));
    const old = (x) => parseFact(x).anchors.some((a) => a.hash && (a.v || 1) !== HASH_V);
    return facts.length ? facts.map((x, i) => { const s = bad.get(parseFact(x).text); return `${i + 1}. ${x}${s ? `  STALE: ${s.bad.map((b) => `${b.name} ${b.state}${b.why ? ` (${b.why})` : ''}`).join(', ')}` : old(x) ? '  UNVERIFIED: stamped by an older neurolane; check it, then --refresh' : ''}`; }).join('\n') : `${id} has no facts yet.`;
  }
  let msg, note;
  if (f.remove !== undefined) {
    const i = Number(f.remove) - 1;
    if (!(i >= 0 && i < facts.length)) throw new UserError(`No fact ${f.remove} on ${id}.\n${show()}`);
    const [gone] = facts.splice(i, 1);
    msg = `Removed fact ${i + 1} from ${id}: ${gone}`; note = 'removed a fact';
  } else if (f.refresh !== undefined) {
    const which = f.refresh === true ? facts.map((_, i) => i) : [Number(f.refresh) - 1];
    const missing = [];
    for (const i of which) { if (!facts[i]) continue; const st = stampFact(brain, code, n, facts[i]); facts[i] = st.text; missing.push(...st.missing); }
    msg = `Re-stamped ${which.length} fact(s) on ${id} against the code as it is now.${missing.length ? ` Not found in the code: ${[...new Set(missing)].join(', ')}.` : ''}`; note = 'facts re-checked against the code';
  } else {
    const text = (f.text && f.text !== true ? f.text : rest.join(' ')).trim();
    if (!text) throw new UserError('Give the fact text, e.g. neurolane fact <id> "stop hook lists only unseen rules @onStop"');
    const st = stampFact(brain, code, n, text);
    facts.push(st.text);
    msg = `Added fact ${facts.length} to ${id}: ${st.text}${st.anchors.length ? '' : '\n  (no @anchors: it will never be flagged as stale. Name the function, class or file it describes with @name.)'}${st.missing.length ? `\n  Not found in the code: ${st.missing.join(', ')}` : ''}`; note = 'added a fact';
  }
  n.facts = facts.length ? facts : undefined;
  n.version = (n.version || 1) + 1;
  n.updated = today();
  n.changelog = [...(n.changelog || []), `${today()} v${n.version}: ${f.note && f.note !== true ? f.note : note}`];
  brain.saveNode(n);
  const lane = currentLane(brain);
  if (lane && !(lane.nodes || []).includes(id) && !(lane.updates || []).includes(id)) { lane.updates = [...(lane.updates || []), id]; brain.saveLane(lane); }
  return msg;
}

function link(brain, from, to, f) {
  if (!from || !to || !f.type) throw new UserError('Usage: neurolane link <from> <to> --type T [--weight W] [--note "..."]');
  brain.require(from); brain.require(to);
  if (!brain.schema.synapse_types[f.type]) throw new UserError(`Unknown synapse type "${f.type}". Known: ${Object.keys(brain.schema.synapse_types).join(', ')}. Add new types in brain/schema.yaml.`);
  const syn = brain.loadSynapses();
  const lane = f.permanent ? null : currentLane(brain);
  const s = { from, to, type: f.type, weight: num(f.weight, brain.schema.synapse_types[f.type].weight), note: f.note || undefined,
    direction: f.direction, conducts: list(f.conducts) };
  if (lane) { s.provisional = true; s.lane = lane.name; }
  const clean = Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined));
  const i = syn.findIndex((x) => brain.synKey(x) === brain.synKey(clean));
  if (i >= 0) syn[i] = { ...syn[i], ...clean }; else syn.push(clean);
  brain.saveSynapses();
  if (lane && !lane.links.includes(brain.synKey(clean))) { lane.links.push(brain.synKey(clean)); brain.saveLane(lane); }
  return `${i >= 0 ? 'Updated' : 'Linked'} ${from} -${f.type}-> ${to}${lane ? ` (temporary, lane ${lane.name})` : ''}.`;
}

function unlink(brain, from, to, f) {
  const syn = brain.loadSynapses();
  const before = syn.length;
  const keep = syn.filter((s) => !(s.from === from && s.to === to && (!f.type || s.type === f.type)));
  syn.length = 0; syn.push(...keep);
  brain.saveSynapses();
  return `Removed ${before - keep.length} synapse(s).`;
}

// Connection id -> lanes changing it: this checkout's open lanes plus other sessions' (parallel lanes).
function lanesByConnection(brain) {
  const m = new Map();
  const add = (name, ids) => { for (const id of ids || []) m.set(id, [...new Set([...(m.get(id) || []), name])]); };
  for (const l of brain.listLanes().filter((x) => x && x.status === 'open')) add(l.name, l.connections);
  try { for (const p of collectPeers(brain)) add(p.name, p.connections); } catch { /* peers are best effort */ }
  return m;
}

function eco(brain, [sub, ...args], f) {
  // Pointed at another folder (an inferred map of a peer), eco commands never touch this branch's lane.
  const currentLane = (b) => (process.env.NEUROLANE_ECO_DIR ? null : laneOf(b));
  const peersFor = (own, names) => [...loadPeers(brain, own, names), ...(list(f.with) || []).map((p) => loadPeers(brain, {}, [path.resolve(p)])[0])];
  // Cards to join: this service, its peers and --with paths, and with --registry the registry's
  // cards (only those within --hops of this service when given). A service appears once.
  const everything = (names = []) => {
    const own = loadOwn(brain);
    const reg = f.registry ? registryDir(brain, f.registry) : null;
    const fromReg = reg ? registryCardsFor(reg, own, f.hops === undefined ? undefined : num(f.hops, 1)).slice(1) : [];
    const seen = new Set();
    const resolved = resolvePeers(brain, own, names);
    const cards = [own, ...resolved.filter((p) => p.card).map((p) => p.card), ...(list(f.with) || []).map((p) => loadPeers(brain, {}, [path.resolve(p)])[0]), ...fromReg].filter((c) => !seen.has(c.service) && seen.add(c.service));
    return { own, cards, j: join(cards), peerNote: formatPeerStatus(resolved) };
  };
  switch (sub) {
    case 'init': {
      const dir = initEco(brain, { service: f.service, summary: f.summary, owner: f.owner, repo: f.repo, runtime: f.runtime, plugBase: f['plug-base'], socketBase: f['socket-base'], tier: f.tier === true ? undefined : f.tier, registry: f.registry === true ? undefined : f.registry });
      return `Created ${path.relative(process.cwd(), dir)} for ${f.service}. Next: eco add socket|plug <id> --sig "..." for each inbound and outbound integration (the brain-eco skill walks through it, including optional discovery), fill ops/*.yaml, then eco export.`;
    }
    case 'add': {
      const lane = currentLane(brain);
      const it = addEco(brain, args[0], args[1], f, lane);
      if (lane) { lane.edges = [...new Set([...(lane.edges || []), `${it.direction}/${it.id}`])]; brain.saveLane(lane); }
      return `Added ${it.direction} ${it.id} (${it.signature})${it.lane ? `, provisional in lane ${it.lane}` : ''}. Link the neuron that owns its code: neurolane update <neuron> --refs eco:${it.direction}/${it.id} (or give both the same --paths). Run eco export when the lane's edges are final.`;
    }
    case 'update': { const it = updateEco(brain, args[0], f, currentLane(brain)); return `Updated ${it.direction} ${it.id} (${it.signature}).${it.direction === 'socket' ? ' If its shape changed, bump --version too.' : ''}`; }
    case 'remove': { const key = removeEco(brain, args[0], currentLane(brain)); return `Removed ${key}.${currentLane(brain) ? ' lane drop restores it.' : ''}`; }
    case 'overview': case undefined: return overviewEco(loadOwn(brain));
    case 'show': return showEco(loadOwn(brain), args[0]);
    case 'export': { const { file, card } = exportCard(brain); return `Wrote ${path.relative(process.cwd(), file)}: ${card.sockets.length} socket(s), ${card.plugs.length} plug(s), fingerprint ${card.fingerprint}.`; }
    case 'check': {
      const r = checkEco(brain, repoFiles(brain));
      const review = reviewNeeded(brain, currentLane(brain));
      if (review.length) r.warnings.push(formatReview(review));
      try { const { own, cards, j } = everything(); if (cards.length > 1) r.warnings.push(...redundantCopies(own, j)); } catch { /* peers are optional here */ }
      const out = [];
      if (r.errors.length) out.push('Errors:', ...r.errors.map((e) => `  - ${e}`));
      if (r.warnings.length) out.push('Warnings:', ...r.warnings.map((e) => `  - ${e}`));
      if (r.errors.length) process.exitCode = 1;
      return out.join('\n') || 'Ecosystem is valid.';
    }
    case 'ok': { const it = markOk(brain, currentLane(brain), args[0], f.note === true ? '' : f.note); return `Recorded: ${it.direction} ${it.id} reviewed in this lane.`; }
    case 'peer': {
      if (args[0] === 'map') {
        const dir = mapPeer(brain, args[1], { service: f.service });
        return `Inferred map for ${args[1]} at ${dir} (in the cache, never in that repo). Read its code, then add what you find there with the same commands, pointed at that folder:\n  NEUROLANE_ECO_DIR=${dir} node brain/neurolane.mjs eco add socket|plug <id> --sig "..." ...\nJoins mark it (inferred map) until the repo publishes its own brain/ecosystem, which then replaces it.`;
      }
      if (args[0] !== 'add') throw new UserError('Usage: neurolane eco peer add <name> <git url[#ref] | path> [--ref main] | eco peer map <name>');
      const r = addPeer(brain, args[1], args[2], { ref: f.ref });
      const what = r.card ? `${r.card.service}: ${r.card.sockets.length} socket(s), ${r.card.plugs.length} plug(s)` : formatPeerStatus([r]).split('\n')[1].trim();
      return `Peer ${args[1]} -> ${args[2]}${r.commit ? ` pinned at ${r.commit.slice(0, 7)}` : ''} (${what}).${r.link ? ' Only the link is stored; its ecosystem is fetched when needed.' : ''} Run eco join.`;
    }
    case 'peers': {
      if (args[0] === 'update') {
        const r = updatePeers(brain, args.slice(1));
        return r.map((x) => `${x.name}: ${x.error ? `not updated (${x.error})` : x.from === x.to ? `already at ${x.to.slice(0, 7)}` : `${x.from ? x.from.slice(0, 7) : '(unpinned)'} -> ${x.to.slice(0, 7)}`}`).join('\n') || 'No linked peers.';
      }
      return formatPeerStatus(resolvePeers(brain, loadOwn(brain)), { all: true }) || 'No peers. Add one: eco peer add <name> <git url | path>';
    }
    case 'dependents': {
      const own = loadOwn(brain);
      const reg = registryDir(brain, f.registry, { need: false });
      const obs = f.observed && f.observed !== true ? readObserved(path.resolve(f.observed)) : [];
      return formatDependents(dependents(own, { reg: reg && fs.existsSync(reg) ? reg : null, peers: loadPeers(brain, own), obs, socketId: args[0] }));
    }
    case 'join': {
      const { cards, j, peerNote } = everything(args);
      if (cards.length < 2 && !peerNote) throw new UserError('Nothing to join with. Add a peer (eco peer add <name> <path>) or pass --with <path>.');
      if (cards.length < 2) return peerNote;
      return [formatJoin(cards, j, { budget: num(f.budget, 2000) }), peerNote].filter(Boolean).join('\n');
    }
    case 'connections': {
      const { cards, j } = everything(args);
      const deps = formatInterdeps(interdeps(cards, j), { max: 999 });
      return `${formatConnections(j, lanesByConnection(brain))}${deps ? `\n${deps}` : ''}`;
    }
    case 'connection': {
      const { cards, j } = everything();
      return showConnection(cards, j, findConnection(j, args.join(' ')), lanesByConnection(brain));
    }
    case 'impact': { const { own } = everything(); return impactEco(own, peersFor(own, []), args[0], lanesByConnection(brain)); }
    case 'contract': { const { own, j } = everything(); return contractFor(own, j, args[0]); }
    case 'publish': {
      const reg = registryDir(brain, f.registry);
      const lane = f.main ? null : currentLane(brain);
      const r = publish(brain, reg, { lane, copy: !!f.copy });
      const where = path.relative(process.cwd(), r.file);
      const how = r.stored === 'copy' || r.mode === 'card' ? ` Stored a copy of the card because ${r.why}; once it is committed and pushed, publishing stores only a link.` : '';
      if (r.unchanged) return `Unchanged (same fingerprint): nothing written to ${where}.${r.pruned?.length ? ` Pruned in-flight lane(s): ${r.pruned.join(', ')}.` : ''}`;
      if (r.mode === 'inflight') return `Published in flight to ${where}${how ? '' : ' (link only)'}: clients see what lane ${lane.name} would change (eco changes) without it replacing the running card. Publish again with --main after the merge (the deploy step does this).`;
      const out = [`Published ${where}${r.mode === 'link' ? ' (link and commit only; the card is read from the repo)' : ''}.${how}${r.pruned?.length ? ` Pruned in-flight lane(s): ${r.pruned.join(', ')}.` : ''}`];
      out.push(r.notices.length ? `Notified ${new Set(r.notices.map((n) => n.to)).size} client(s):` : 'No client connection changed, so nobody was notified.');
      for (const n of r.notices) out.push(`  - ${n.conn}: ${n.before} -> ${n.after}${n.version ? `, version ${n.version}` : ''}`);
      return out.join('\n');
    }
    case 'changes': return formatChanges(changes(brain, registryDir(brain, f.registry), { markSeen: !!f.seen }));
    case 'neighbourhood': case 'neighborhood': return formatNeighbourhood(registryDir(brain, f.registry), loadOwn(brain), num(f.hops, 1), num(f.budget, 2000));
    case 'cascade': {
      if (!args[0]) throw new UserError('Usage: neurolane eco cascade <socket> [--service S] [--kind contract|latency] [--decay 0.5] [--threshold 0.2] [--hops 8] [--registry R]');
      const { own, cards } = everything();
      return formatCascade(cascade(cards, f.service && f.service !== true ? f.service : own.service, args[0], { kind: f.kind === 'latency' ? 'latency' : 'contract', decay: num(f.decay, 0.5), threshold: num(f.threshold, 0.2), hops: num(f.depth, 8) }));
    }
    case 'observed': {
      if (!args[0]) throw new UserError('Usage: neurolane eco observed <traffic file> [--registry R | --with ...]');
      const { cards } = everything();
      return formatObserved(observed(cards, readObserved(path.resolve(args[0]))));
    }
    case 'discover': {
      const folders = list(f.local) || [];
      const { brains, specs } = discoverLocal(brain, folders, { depth: num(f.depth, 4) });
      const out = [`Scanned ${folders.join(', ')}:`];
      out.push(brains.length ? `Services with an ecosystem (${brains.length}):` : 'No other service brains found.');
      for (const b of brains) out.push(`  - ${b.card?.service || '(unreadable)'} at ${b.dir}${b.card ? ` (${b.card.sockets.length} socket(s), ${b.card.plugs.length} plug(s))` : ''}`);
      if (specs.length) out.push(`API spec files (${specs.length}), candidates for sockets/plugs or for a peer's brain:`, ...specs.slice(0, 20).map((x) => `  - ${x}`), ...(specs.length > 20 ? [`  +${specs.length - 20} more`] : []));
      if (f.add) {
        for (const b of brains.filter((x) => x.card?.service)) addPeer(brain, b.card.service, path.relative(brain.root, b.dir) || '.');
        out.push(`Added ${brains.filter((x) => x.card?.service).length} peer(s). Run eco join.`);
      } else if (brains.length) out.push('Add them as peers with --add, after the person agrees.');
      recordDiscovery(brain, 'local', { folders });
      return out.join('\n');
    }
    default: throw new UserError(`Unknown eco command "${sub}". Known: init, add, update, remove, overview, show, check, export, ok, peer add, join, connections, connection, contract, impact, peers, peer map, dependents, publish, changes, neighbourhood, cascade, observed, discover. Data lives in ${path.relative(process.cwd(), ecoDir(brain))}.`);
  }
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { pos, flags } = parseArgs(rest);
  const brain = new Brain(flags.brain ? path.resolve(flags.brain) : findBrain());
  brain.onSaveLane = (lane) => publishLane(brain, lane);
  if (cmd === 'version' || cmd === '--version' || cmd === '-v') return console.log(VERSION);
  if (!cmd || cmd === 'help' || flags.help) return console.log(HELP);
  if (cmd === 'hook') {
    setAgent(brain, flags.agent);
    if (pos[0] === 'session') return onSession(brain);
    if (pos[0] === 'pre-search') return onPreSearch(brain);
    if (pos[0] === 'subagent') return onSubagent(brain);
    if (pos[0] === 'prompt') return onPrompt(brain);
    if (pos[0] === 'pre-edit') { process.exitCode = await onPreEdit(brain); return; }
    if (pos[0] === 'post-edit') return onPostEdit(brain);
    if (pos[0] === 'post-bash') return onPostBash(brain);
    if (pos[0] === 'stop') return onStop(brain);
    throw new UserError('hook session | prompt | pre-search | subagent | pre-edit | post-edit | post-bash | stop [--agent claude|codex|gemini]');
  }
  if (cmd === 'init') return console.log(init(brain, flags));
  if (cmd === 'install') return console.log(install(brain, parseTargets(flags.target)));
  if (cmd === 'doctor') { const r = doctor(brain); console.log(r.text); if (!r.ok) process.exitCode = 1; return; }
  if (cmd === 'gate') {
    if (!pos[0]) throw new UserError('Usage: neurolane gate <path>');
    process.exitCode = gate(brain, pos[0], { advise: true });
    if (!process.exitCode) console.log(`OK to edit ${pos[0]}.`);
    return;
  }
  if (!brain.exists()) throw new UserError('No brain here yet. Run: node brain/neurolane.mjs init --vision "..."');
  const idx = () => loadIndex(brain);
  const all = !!flags.all;
  switch (cmd) {
    case 'build': { const i = buildIndex(brain); return console.log(`Indexed ${Object.keys(i.nodes).length} neurons, ${i.synapses.length} synapses.`); }
    case 'overview': return console.log(overview(brain, idx(), { all }));
    case 'expand': return console.log(expand(brain, idx(), pos[0], { depth: num(flags.depth, 1), all }));
    case 'read': {
      if (pos.length > 1 || pos[0] && !brain.get(pos[0])) return console.log(readMany(brain, pos));
      const text = readNode(brain, pos[0], flags.tier || 'summary');
      const own = filesOwnedBy(idx(), loadCodeIndex(brain, { quick: true }), pos[0]);
      return console.log([text, own?.size ? readShare(brain, [...own]) : ''].filter(Boolean).join('\n'));
    }
    case 'path': return console.log(pathTo(idx(), pos[0]).map((n, i) => `${'  '.repeat(i)}- ${n.id}: ${n.summary || n.title}`).join('\n'));
    case 'links': return console.log(links(brain, idx(), pos[0], { type: flags.type }));
    case 'search': {
      if (all) {
        const r = search(idx(), pos.join(' '), { all });
        return console.log(r.length ? r.map((n) => `- ${n.id} (${n.kind}, ${n.lifecycle}): ${n.summary || n.title}`).join('\n') : 'No matches.');
      }
      const res = ask(brain, pos.join(' '), { limit: num(flags.limit, 8) });
      return console.log(res.top.length ? res.top.map((t) => `- ${t.n.id} (${t.n.kind}, ${t.n.lifecycle}): ${t.n.summary || t.n.title}${t.syms[0] ? `\n    at ${t.syms[0].s.file}:${t.syms[0].s.line} ${t.syms[0].s.name}` : ''}`).join('\n') : 'No matches.');
    }
    case 'ask': {
      const q = flags.text && flags.text !== true ? flags.text : pos.join(' ');
      if (!q.trim()) throw new UserError('Usage: neurolane ask "<question>" [--json] [--limit 3]');
      const res = ask(brain, q, { limit: num(flags.limit, 3) });
      return console.log(flags.json ? JSON.stringify(answerJson(res), null, 1) : formatAnswer(brain, res));
    }
    case 'review': {
      if (flags.split) return console.log(splitRelease(brain, { base: flags.base === true ? undefined : flags.base, n: num(flags.split === true ? undefined : flags.split, undefined) }));
      if (flags.part) return console.log(releasePart(brain, num(flags.part, 0), { chars: num(flags.chars, undefined) }));
      if (flags.left) return console.log(releaseLeft(brain));
      const r = review(brain, { base: flags.base === true ? undefined : flags.base, limit: num(flags.limit, 25) });
      return console.log(flags.json ? JSON.stringify(reviewJson(r), null, 1) : formatCodeReview(r));
    }
    case 'boot': {
      if (pos[0] === 'add') { if (!pos[1]) throw new UserError('Usage: boot add "<command or file>" [--why "..."] [--dir <folder>]'); return console.log(bootAdd(brain, pos.slice(1).join(' '), { why: flags.why === true ? '' : flags.why || '', dir: flags.dir === true ? '' : flags.dir || '' })); }
      const b = bootMap(brain, { depth: num(flags.depth, 4) });
      if (flags.write) { const n = writeBoot(brain, b); buildIndex(brain); return console.log(`${n.version > 1 ? 'Refreshed' : 'Wrote'} ${BOOT_ID}: ${n.on_fire}${b.launch?.untraced.length ? `\nNot traced (find what each starts, then boot add "<command or file>" --why "..."):\n${b.launch.untraced.slice(0, 10).map((u) => `  ${u.file}:${u.line} ${u.name}: ${u.cmd}`).join('\n')}` : ''}`); }
      return console.log(flags.json ? JSON.stringify({ entries: b.entries, chain: b.chain.map((c) => ({ depth: c.depth, file: c.s.file, line: c.s.line, name: c.s.name, via: c.via })), env: b.env, infra: b.infra, launchers: b.launch?.kinds, untraced: b.launch?.untraced }, null, 1) : formatBoot(b, { limit: num(flags.limit, 30) }));
    }
    case 'attack': {
      const a = attackMap(brain, { depth: num(flags.depth, 3) });
      if (flags.write && !a.cases.length) return console.log('No entry surfaces (routes, commands, jobs) found, so no use cases to record.');
      if (flags.write) { const n = writeUsecases(brain, a); buildIndex(brain); return console.log(`${n.version > 1 ? 'Refreshed' : 'Wrote'} ${USECASES_ID}: ${n.on_fire}`); }
      return console.log(flags.json ? JSON.stringify({ findings: a.findings, claims: a.claims, usecases: a.cases.map((u) => ({ file: u.s.file, line: u.s.line, name: u.s.name, kind: u.kind, guards: [...u.guards], writes: [...u.writes] })) }, null, 1) : formatAttack(a, { limit: num(flags.limit, 25) }));
    }
    case 'sweep': {
      const clean = (xs) => xs.filter((x) => typeof x === 'string').flatMap((x) => x.split(',')).map((d) => d.replace(/^\.\//, '').replace(/\/$/, '')).filter((d) => d && d !== '.');
      const dirs = clean([flags.only, flags.status, flags.again]);
      if (flags.again) forget(brain, dirs);
      if (flags.split) return console.log(split(brain, num(flags.split === true ? undefined : flags.split, 0), { dirs: clean([...pos, flags.only]) }));
      if (flags.part) { const f = partFiles(brain, +flags.part); if (!f) throw new UserError('No such part. Divide the code first: sweep --split [number of agents]'); return console.log(pick(brain, f, { chars: num(flags.chars, undefined), quiet: true })); }
      if (flags.left) return console.log(unread(brain, [...dirs, ...clean([flags.left]), ...clean(pos)]));
      if (pos.length && !flags.status) return console.log(pick(brain, pos, { chars: num(flags.chars, undefined) }));
      return console.log(flags.status ? sweepStatus(brain, dirs.length ? dirs : clean(pos)) : sweep(brain, dirs, { chars: num(flags.chars, undefined), peek: !!flags.peek }).text);
    }
    case 'rules':
      if (flags.for) {
        const where = [flags.for, ...pos].filter((x) => x !== true).flatMap((x) => (String(x).startsWith('@') ? fs.readFileSync(String(x).slice(1), 'utf8').split('\n') : [x])).map((x) => String(x).trim().replace(/^\.\//, '')).filter(Boolean);
        if (!where.length) throw new UserError('Usage: rules --for <file or folder or @list of files> ... [--page n]');
        return console.log(rulesFor(brain, where, { page: num(flags.page, 1), chars: num(flags.chars, undefined) }));
      }
      if (flags.titles) return console.log(ruleTitles(brain, { page: num(flags.page, 1), chars: num(flags.chars, undefined) }));
      if (flags.gaps) return console.log(gaps(brain, { page: num(flags.gaps === true ? 1 : flags.gaps, 1), chars: num(flags.chars, undefined) }));
      return console.log(rules(brain, { kept: flags.kept, broken: flags.broken, chars: num(flags.chars, undefined), status: !!flags.status }));
    case 'tables': {
      const [one] = pos;
      return console.log(!one || fs.existsSync(path.join(brain.root, one)) ? tableList(brain, one || '') : tablePage(brain, pos, { chars: num(flags.chars, undefined) }));
    }
    case 'probe': {
      const [step, ...rest] = pos;
      if (step === 'start') return console.log(startProbe(brain, { base: flags.base === true ? 'HEAD' : flags.base, dirs: rest.map((d) => d.replace(/^\.\//, '').replace(/\/$/, '')), chars: num(flags.chars, undefined), all: !!flags.all }));
      if (step === 'pass') return console.log(pass(brain, rest[0], { share: flags.share === true ? '' : flags.share }));
      if (step === 'suspect') return console.log(suspect(brain, rest[0], rest.slice(1).join(' '), { why: flags.why === true ? '' : flags.why, by: flags.by === true ? '' : flags.by }));
      if (step === 'judge') return console.log(judge(brain, { share: flags.share === true ? '' : flags.share }));
      if (step === 'verdict') return console.log(verdict(brain, rest));
      if (step === 'report') return console.log(probeReport(brain));
      throw new UserError('Usage: probe start [--base <ref>] [folder ...] | pass <a|b|c> [--share 1/2] | suspect <file:line> "..." --why "..." | judge [--share 1/3] | verdict <n> real|old|no|open "..." | report');
    }
    case 'checks': {
      if (pos.shift() !== 'run') throw new UserError('Usage: checks run ["<test command>"] [--with <test files>] [--base <older ref>]');
      return console.log(runChecks(brain, { cmd: pos[0], base: flags.base === true ? undefined : flags.base, files: flags.with && flags.with !== true ? String(flags.with).split(',') : [] }));
    }
    case 'habits': {
      const show = (xs, n) => xs.slice(0, n).map(leadLine).join('\n');
      if (flags.diff) { const xs = changeLeads(brain, { base: flags.base === true ? undefined : flags.base }); return console.log(show(xs, num(flags.limit, 3)) || 'Nothing in this change breaks a habit of the code around it.'); }
      if (flags.ok) { const w = flags.ok === true ? pos.shift() : flags.ok; if (!w || !pos.length) throw new UserError('Usage: habits --ok <file:line> "why the difference is right"'); return console.log(answer(brain, String(w).replace(/^\.\//, ''), pos.join(' '))); }
      if (flags.map) return console.log(factMap(brain, flags.map === true ? '' : String(flags.map).replace(/^\.\//, ''), { limit: num(flags.limit, 120) }));
      if (flags.scan) {
        const dir = flags.scan === true ? '' : String(flags.scan).replace(/^\.\//, ''), xs = mixed(pathLeads(brain, { only: (x) => x.f.file.startsWith(dir) })), n = num(flags.limit, 20);
        return console.log(xs.length ? `${Math.min(n, xs.length)} of ${xs.length} places that differ from the code like them, strongest first. Each is a question to check, not a bug.\n${show(xs, n)}` : 'No place here differs from the code like it.');
      }
      if (!pos[0]) throw new UserError('Usage: habits <name> [--full] | habits <file> | habits --diff [--base <ref>] | habits --scan [folder] [--limit 20]');
      const [file, line] = pos[0].split(/:(?=\d+$)/);
      if (fs.existsSync(path.join(brain.root, file)) && /\.\w+$/.test(file)) return console.log(show(pathLeads(brain, { only: (x) => x.f.file === file && (!line || (x.f.line <= +line && (x.f.end || x.line) >= +line)) }), num(flags.limit, 3)) || 'Nothing here differs from the code like it.');
      return console.log(lookup(brain, pos[0], { full: !!flags.full }));
    }
    case 'fact': return console.log(factCmd(brain, pos, flags));
    case 'index': { const r = buildCodeIndex(brain); if (!flags.quiet) console.log(`Code index: ${r.files} files, ${r.symbols} symbols, ${r.ms} ms (brain/.index/).${r.skipped ? `\nNot indexed: ${r.skipped}. Search those with grep.` : ''}`); return; }
    case 'impact': return console.log(impact(brain, idx(), pos[0], { threshold: num(flags.threshold, 0.2), signal: flags.signal }));
    case 'pack': return console.log(pack(brain, idx(), pos[0], { budget: num(flags.budget, 4000) }));
    case 'ignite': {
      let text = flags.text === true ? '' : flags.text || pos.join(' ');
      if (!text && !flags.files && !process.stdin.isTTY) { for await (const c of process.stdin) text += c; }
      const res = ignite(brain, { text, files: list(flags.files) || [], signal: flags.signal, remember: !flags.dry });
      return console.log(formatIgnition(res) || 'Nothing fired. Add receptors (--terms, --symbols, --paths) to the neurons that should own this.');
    }
    case 'layout': {
      const a = analyzeLayout(repoFiles(brain));
      if (!flags.write) { const { onFire, digest } = formatLayout(a); return console.log(`${onFire}\n\n${digest}\n\nSave it as ${LAYOUT_ID} with: neurolane layout --write`); }
      const n = writeLayout(brain, a);
      buildIndex(brain);
      return console.log(`${n.version > 1 ? 'Refreshed' : 'Wrote'} ${LAYOUT_ID}: ${n.on_fire}`);
    }
    case 'eco': return console.log(eco(brain, pos, flags));
    case 'add': return console.log(addNode(brain, pos[0], flags));
    case 'update': return console.log(updateNode(brain, pos[0], flags));
    case 'link': return console.log(link(brain, pos[0], pos[1], flags));
    case 'unlink': return console.log(unlink(brain, pos[0], pos[1], flags));
    case 'lane': {
      const [sub, arg] = pos;
      if (sub === 'open') {
        const { lane, reused, res } = openLane(brain, { ask: flags.ask === true ? '' : flags.ask || pos.slice(1).join(' ') });
        let conn = '';
        if (flags.connection && flags.connection !== true) {
          const own = loadOwn(brain);
          const cards = [own, ...loadPeers(brain, own, [])];
          const j = join(cards);
          const p = findConnection(j, flags.connection);
          lane.connections = [...new Set([...(lane.connections || []), p.id])];
          const mine = [p.from === own && `plug/${p.plug.id}`, p.to === own && `socket/${p.socket.id}`].filter(Boolean);
          lane.edges = [...new Set([...(lane.edges || []), ...mine])];
          brain.saveLane(lane);
          const deps = interdeps(cards, j).filter((d) => d.conns.includes(p.id));
          conn = `\nScoped to connection ${p.id} (${p.verdict}).${deps.length ? `\n${formatInterdeps(deps)}` : ''}\nOther connections of the same socket stay out of this lane; run eco impact ${p.socket.id} before changing the socket's contract.`;
        }
        const fired = formatIgnition(res, { header: false });
        const lay = brain.get(LAYOUT_ID);
        const layout = lay?.on_fire ? `Repo layout (${LAYOUT_ID}): ${lay.on_fire}` : `No layout recorded yet: run neurolane layout --write so new files follow this repo's structure.`;
        const peers = formatPeers(relatedPeers(brain, { lane }), { max: 5 });
        return console.log(`${reused ? 'Added the ask to open' : 'Opened'} lane ${lane.name} on branch ${lane.branch}.${conn}\n${fired ? `Validated against these neurons:\n${fired}` : 'No existing neuron fired: check search/overview for an owner before adding neurons for it.'}\n${layout}${peers ? `\n${peers}` : ''}\nNext: update the neurons that own this (neurolane update), add provisional neurons only for new capabilities (neurolane add), temporary synapses (neurolane link), and mark replaced neurons (neurolane lane remove <id>). Then edit the files under code:, creating new files only beside their siblings.`);
      }
      if (sub === 'peers') {
        const text = flags.text === true ? '' : flags.text || '';
        const rels = relatedPeers(brain, { lane: currentLane(brain), text, files: list(flags.files) || [], all: !!flags.all });
        if (flags.all) return console.log(rels.length ? rels.map((r) => `${formatPeers([r], { header: false, findings: 5 })}\n    relevance ${r.score.toFixed(2)}`).join('\n') : 'No other open lanes found.');
        return console.log(formatPeers(rels, { max: 10, findings: 5 }) || 'No other session\'s open lane relates to this change.');
      }
      if (sub === 'status' || !sub) return console.log(laneStatus(brain, arg));
      if (sub === 'list') return console.log(brain.listLanes().filter(Boolean).map((l) => `- ${l.name} (${l.branch}): ${l.status}, opened ${l.opened}: ${l.ask}`).join('\n') || 'No lanes.');
      if (sub === 'remove') { const l = markRemoval(brain, arg, { reason: flags.reason, supersededBy: flags['superseded-by'] }); return console.log(`${arg} marked for removal in lane ${l.name}. It leaves the graph when the branch merges to main.`); }
      if (sub === 'merge') { const l = mergeLane(brain, arg); return console.log(`Lane ${l.name}: ${l.status}. ${l.removals.length} neuron(s) now obsolete.`); }
      if (sub === 'sync') { if (flags['if-main'] && !brain.mainBranches().includes(brain.branch())) return; const ls = syncMain(brain); return console.log(ls.length ? `Merged lanes: ${ls.map((l) => l.name).join(', ')}` : 'No open lanes arrived via merge.'); }
      if (sub === 'promote') {
        const ls = flags.merged ? promoteMerged(brain) : [promoteLane(brain, arg)];
        return console.log(ls.length ? `Promoted: ${ls.map((l) => `${l.name} (${l.nodes.length} neurons, ${l.links.length} synapses)`).join(', ')}` : 'No merged lanes waiting for deploy.');
      }
      if (sub === 'drop') { const l = dropLane(brain, arg); return console.log(`Lane ${l.name} dropped: removed ${l.nodes.length} provisional neuron(s) and ${l.links.length} temporary synapse(s); restored ${l.removals.length}.`); }
      throw new UserError('lane open|status|list|peers|remove|merge|sync|promote|drop');
    }
    case 'check': {
      const r = check(brain);
      const out = [];
      if (r.errors.length) out.push('Errors:', ...r.errors.map((e) => `  - ${e}`));
      if (r.warnings.length) out.push('Warnings:', ...r.warnings.map((e) => `  - ${e}`));
      if (r.candidates.length) out.push('Obsolete candidates (review with /brain-prune):', ...r.candidates.map((e) => `  - ${e}`));
      console.log(out.join('\n') || 'Brain is healthy.');
      if (r.errors.length) process.exitCode = 1;
      return;
    }
    case 'rollup': return console.log(rollup(brain, { mark: flags.mark }));
    case 'archive': {
      const n = brain.require(pos[0]);
      if (n.lifecycle !== 'obsolete') throw new UserError(`${pos[0]} is ${n.lifecycle}; only obsolete neurons can be archived.`);
      brain.archiveNode(pos[0]);
      buildIndex(brain);
      return console.log(`Archived ${pos[0]} to brain/_archive/. Its id stays reserved.`);
    }
    case 'view': { const f = writeViewer(brain, buildIndex(brain)); return console.log(`Wrote ${path.relative(process.cwd(), f)}. Open it in a browser.`); }
    default: throw new UserError(`Unknown command "${cmd}".\n\n${HELP}`);
  }
}

main().catch((e) => {
  if (e instanceof UserError) { console.error(e.message); process.exitCode = 1; }
  else { console.error(e.stack || e); process.exitCode = 1; }
});

export const __file = fileURLToPath(import.meta.url);
