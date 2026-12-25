// `build --all`: the whole brain in one go. Each run does what needs no judgement by itself (indexes,
// layout, links between neurons read from the code), then prints the one next step that does:
// the vision, notes for code no neuron covers, rules for an area, summaries that went stale. The agent
// does the step and runs it again until it says the brain is built. What is done is read from the
// brain itself, so a build can stop anywhere and go on in another session.
import fs from 'node:fs';
import path from 'node:path';
import { isLive, globMatch, today } from './store.mjs';
import { buildIndex, loadIndex } from './graph.mjs';
import { loadCodeIndex, allSymbols, ownersOf, filesOwnedBy, isCodeFile } from './codeindex.mjs';
import { loadCalls } from './calls.mjs';
import { analyzeLayout, repoFiles, writeLayout, formatLayout, LAYOUT_ID } from './layout.mjs';
import { check, rollup, staleSummaries } from './maintenance.mjs';
import { TESTY } from './ask.mjs';
import { loadRules, placeRule, nextFocus, worksheet, markLooked } from './learn.mjs';

const CMD = 'node brain/neurolane.mjs';
const AGAIN = `Then run \`${CMD} build --all\` again.`;
// Text, data and assets: everything else with an extension may be source, in whatever language.
const NOT_SOURCE = /\.(md|mdx|markdown|txt|rst|adoc|org|json5?|jsonl|lock|sum|mod|csv|tsv|xml|ya?ml|toml|ini|cfg|conf|properties|env\w*|html?|css|s[ac]ss|less|svg|png|jpe?g|gif|webp|ico|bmp|pdf|woff2?|ttf|otf|eot|mp[34]|wav|ogg|zip|gz|tgz|jar|bin|exe|dll|so|map|snap|log|pem|key|crt|po|mo|pot|in|patch|diff|typed|example|sample|template)$/i;
const isSource = (f) => isCodeFile(f) || /[^/.][^/]*\.\w{1,10}$/.test(f) && !NOT_SOURCE.test(f);
const stateFile = (brain) => path.join(brain.stateDir, 'build.json');
const loadBuild = (brain) => { try { return JSON.parse(fs.readFileSync(stateFile(brain), 'utf8')); } catch { return {}; } };
const saveBuild = (brain, st) => { fs.mkdirSync(brain.stateDir, { recursive: true }); fs.writeFileSync(stateFile(brain), JSON.stringify(st)); };
const vision = (brain) => [...brain.loadNodes().values()].find((n) => n.kind === 'vision' && isLive(n));
// The vision covers everything and a facet or concept is about code, not its owner.
const owns = (n) => n && isLive(n) && !['vision', 'facet', 'concept'].includes(n.kind);

// Source files no neuron owns, grouped into folders small enough to describe in one note.
export function unmapped(brain, idx, { size = 25 } = {}) {
  const skip = vision(brain)?.unmapped || [];
  const src = repoFiles(brain).filter((f) => isSource(f) && !TESTY(f) && !skip.some((g) => globMatch(g, f)));
  const free = src.filter((f) => !ownersOf(idx, f).some((id) => owns(idx.nodes[id])));
  const out = [];
  const split = (dir, list) => {
    const subs = new Map(), here = [];
    for (const f of list) { const rest = f.slice(dir.length), cut = rest.indexOf('/'); if (cut < 0) here.push(f); else { const d = dir + rest.slice(0, cut + 1); (subs.get(d) || subs.set(d, []).get(d)).push(f); } }
    if (!here.length && subs.size === 1) { const [d, l] = [...subs][0]; split(d, l); return; } // the deepest folder that holds them all
    if (list.length <= size && dir || !subs.size) { out.push({ dir, files: list }); return; }
    if (here.length) out.push({ dir, files: here, only: true });
    for (const [d, l] of subs) split(d, l);
  };
  if (free.length) split('', free);
  return { total: src.length, areas: out.sort((a, b) => b.files.length - a.files.length) };
}

// How such a link says where it came from: `unlink` reads it too.
export const READ = '(read from the code)';
// Which neurons lean on which, counted from the calls between their code. Weighted low: it shows in
// links and impact, but is too weak to fire a neighbour on every prompt.
export function linkFromCode(brain, idx, code, { min = 2, each = 3 } = {}) {
  // At most `each` a neuron, counting the ones it has and the ones someone took out: a build that runs
  // again, step by step or next month, adds nothing for the same code.
  const out = new Map([...brain.loadNodes().values()].filter((n) => n.no_link?.length).map((n) => [n.id, n.no_link]));
  const refused = (a, b) => out.get(a)?.includes(b) || out.get(b)?.includes(a);
  const calls = loadCalls(brain, code), pairs = new Map();
  const owner = new Map();
  const of = (f) => { if (!owner.has(f)) { const o = ownersOf(idx, f).filter((id) => owns(idx.nodes[id])); owner.set(f, o.length === 1 ? o[0] : null); } return owner.get(f); };
  for (const s of allSymbols(code)) {
    if (TESTY(s.file)) continue;
    const a = of(s.file);
    if (a) for (const l of calls.from(s)) {
      const b = l.how === 'exact' && !TESTY(l.sym.file) ? of(l.sym.file) : null;
      if (!b || b === a) continue;
      const p = pairs.get(`${a} ${b}`) || { a, b, n: 0, to: new Map() };
      p.n += 1; p.to.set(l.sym.name, (p.to.get(l.sym.name) || 0) + 1);
      pairs.set(`${a} ${b}`, p);
    }
  }
  const syn = [...brain.loadSynapses()], joined = (a, b) => syn.some((s) => s.from === a && s.to === b || s.from === b && s.to === a) || idx.nodes[a].parent === b || idx.nodes[b].parent === a;
  const used = new Map(), added = [];
  for (const s of syn) if (s.type === 'depends_on') used.set(s.from, (used.get(s.from) || 0) + 1);
  for (const [id, no] of out) used.set(id, (used.get(id) || 0) + no.length);
  for (const p of [...pairs.values()].sort((x, y) => y.n - x.n)) {
    if (p.n < min || (used.get(p.a) || 0) >= each || joined(p.a, p.b) || refused(p.a, p.b)) continue;
    used.set(p.a, (used.get(p.a) || 0) + 1);
    const names = [...p.to].sort((x, y) => y[1] - x[1]).slice(0, 3).map(([n]) => n);
    added.push({ from: p.a, to: p.b, type: 'depends_on', weight: 0.35, note: `calls ${names.join(', ')} ${READ}` });
    syn.push(added[added.length - 1]);
  }
  return added;
}

// One step. link(from, to, flags) is the CLI's own, so a lane records what is added.
export function buildAll(brain, { from = [], rules = 12, skip = [], link }) {
  const st = loadBuild(brain), out = [];
  if (from.length) { st.from = [...new Set([...(st.from || []), ...from.map((f) => path.resolve(f))])]; saveBuild(brain, st); }
  const handed = (st.from || []).filter((f) => fs.existsSync(f));
  const v = brain.exists() ? vision(brain) : null;
  if (!v) return `Step: the vision. Read the README and the entry points, then say in one or two sentences what this product is and for whom:\n${CMD} build --all --vision "<the vision>"\nDon't ask the person unless the repo really doesn't say.`;
  if (skip.length) { v.unmapped = [...new Set([...(v.unmapped || []), ...skip])]; v.updated = today(); brain.saveNode(v); }

  const lay = analyzeLayout(repoFiles(brain));
  if (brain.get(LAYOUT_ID)?.on_fire !== formatLayout(lay).onFire) { writeLayout(brain, lay); out.push('Recorded the repo layout.'); }
  buildIndex(brain);
  let idx = loadIndex(brain);
  const code = loadCodeIndex(brain), calls = loadCalls(brain, code);

  const { total, areas } = unmapped(brain, idx);
  const left = areas.reduce((n, a) => n + a.files.length, 0);
  if (left) {
    const tops = (a) => { const mine = new Set(a.files); return allSymbols(code).filter((s) => mine.has(s.file) && !['file', 'key'].includes(s.kind) && !s.nested).map((s) => [s.name, calls.to(s).filter((l) => !mine.has(l.sym.file)).length + calls.to(s).length / 4]).sort((x, y) => y[1] - x[1]).slice(0, 5).map(([n]) => n); };
    const show = areas.slice(0, 12), known = Object.values(idx.nodes).filter((n) => owns(n)).slice(0, 40).map((n) => n.id);
    out.push(`Step: map the code. ${total - left} of ${total} source files belong to a neuron. Not yet (${areas.length} area(s)${areas.length > 12 ? ', the 12 largest' : ''}):`,
      ...show.map((a) => { const t = tops(a); return `- ${a.only || !a.dir ? `${a.dir || './'}* (${a.files.length} files here: ${a.files.slice(0, 12).map((f) => path.posix.basename(f)).join(', ')}${a.files.length > 12 ? ', ...' : ''})` : `${a.dir}** (${a.files.length} file(s)${a.files.length < 4 ? `: ${a.files.map((f) => f.slice(a.dir.length)).join(', ')}` : ''})`}${t.length ? `: ${t.join(', ')}` : ''}`; }),
      known.length ? `Neurons so far: ${known.join(', ')}` : '',
      `Think in what the product does, not in folders: first the domains under ${v.id}, then the parts that carry each one. Join areas that do one job, split one that does several. Read the main file of each before you write. Chain the commands in one call:`,
      `${CMD} add <kind>.<slug> --kind domain|epic|story|task|impl-fe|impl-be|impl-integration|impl-infra --parent <id> --title "..." --summary "<=40 words: what it is and why it matters>" --on-fire "<=60 words: how it works today, limits, what a change costs>" --terms "<words people use>" --symbols "<key names>" --paths "<globs>"`,
      `An area that is part of a neuron that exists: \`update <id> --paths "<all its globs>"\`. Code not worth a note (examples, generated): \`build --all --skip "<glob>,<glob>"\`. ${AGAIN}`);
    return out.filter(Boolean).join('\n');
  }

  const added = linkFromCode(brain, idx, code);
  if (added.length) {
    for (const s of added) link(s.from, s.to, { type: s.type, weight: s.weight, note: s.note });
    out.push(`Linked ${added.length} pair(s) of neurons whose code calls each other.`);
    buildIndex(brain); idx = loadIndex(brain);
  }

  // Rules: one area after another, the one whose code matters most first, up to a limit a build can
  // afford. The rest gets its rules as people work there.
  const offered = new Set(st.offered || []), covered = new Set(loadRules(brain).rules.flatMap((r) => placeRule(brain, code, r).syms.map((s) => s.file)));
  const todo = Object.values(idx.nodes).filter((n) => owns(n) && !offered.has(n.id)).map((n) => ({ id: n.id, files: filesOwnedBy(idx, code, n.id) })).filter((a) => a.files.size && ![...a.files].some((f) => covered.has(f)));
  if (offered.size < rules && todo.length) {
    const weight = (a) => allSymbols(code).filter((s) => a.files.has(s.file) && !TESTY(s.file)).reduce((n, s) => n + calls.to(s).length, 0);
    for (const a of todo.map((x) => [x, weight(x)]).sort((x, y) => y[1] - x[1]).map(([x]) => x)) {
      const focus = nextFocus(brain, code, { within: a.files, n: 5 });
      offered.add(a.id);
      if (!focus.length) continue;
      const w = worksheet(brain, code, focus, { handed, reply: 'add' });
      markLooked(brain, code, w.used);
      saveBuild(brain, { ...st, offered: [...offered] });
      const more = Math.min(rules - offered.size, todo.length - 1);
      out.push(`Step: rules for ${a.id}${more > 0 ? ` (up to ${more} more area(s) after this)` : ''}. Nothing worth keeping is a fine answer.`, w.text, AGAIN);
      return out.join('\n');
    }
    saveBuild(brain, { ...st, offered: [...offered] });
  }

  // The worksheets quote only what matched some code: the rest of what was handed over still counts.
  if (handed.length && !st.given) {
    saveBuild(brain, { ...st, offered: [...offered], given: true });
    return [...out, `Step: what you were handed (${handed.join(', ')}). Skim it for promises no rule holds yet (\`learn --list\`) and add those with \`learn --add\`, naming the file in "from". ${AGAIN}`].join('\n');
  }

  const stale = staleSummaries(brain, idx);
  if (stale.length) {
    const fresh = stale.filter((id) => !brain.get(id).children_hash);
    return [...out, `Step: summaries. ${fresh.length === stale.length ? 'Say in each parent what its branches now hold; leave one that already does.' : ''}`, rollup(brain), `For each: \`update <id> --summary "..."\` if it needs it, then \`rollup --mark <id>\`. ${AGAIN}`].join('\n');
  }
  const r = check(brain);
  if (r.errors.length) return [...out, 'Step: fix these.', ...r.errors.map((e) => `- ${e}`), AGAIN].join('\n');

  const live = Object.values(idx.nodes).filter(isLive), rs = loadRules(brain).rules.filter((x) => x.state !== 'rejected');
  const assumed = rs.filter((x) => x.state === 'assumed').length;
  fs.rmSync(stateFile(brain), { force: true });
  return [...out, `The brain is built: ${live.length} neurons over all ${total} source files, ${idx.synapses.length} links, ${rs.length} rule(s)${assumed ? `, ${assumed} of them assumed` : ''}.${r.warnings.length ? ` ${r.warnings.length} warning(s): run check.` : ''}`,
    `Tell the person what you mapped in a few lines, with the rules you are least sure of (\`learn --list\`): they confirm with \`learn --ok <id>\` or reject with \`learn --drop <id>\`. If this service talks to others, offer the brain-eco skill.`].join('\n');
}
