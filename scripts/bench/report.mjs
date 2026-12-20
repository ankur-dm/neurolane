// Turn engine and agent rows into a side-by-side comparison: report.md (for people),
// results.json and results.csv (for anything else). Means over repeats; each metric
// also shows its change against the first version listed (the baseline).

const mean = (xs) => { const v = xs.filter((x) => typeof x === 'number' && Number.isFinite(x)); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
const rate = (xs) => { const v = xs.filter((x) => typeof x === 'boolean'); return v.length ? v.filter(Boolean).length / v.length : null; };
const sd = (xs) => { const v = xs.filter((x) => typeof x === 'number'); if (v.length < 2) return null; const m = mean(v); return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1)); };

// [key, label, kind, better]: kind picks the aggregate and the format; better is
// 'up' or 'down' (which direction is an improvement) for the arrows.
export const ENGINE_METRICS = [
  ['contextTokens', 'Context injected per prompt (tokens)', 'num', 'down'],
  ['neuronsFired', 'Neurons fired', 'num', null],
  ['precision', 'Ignition precision', 'pct', 'up'],
  ['recall', 'Ignition recall', 'pct', 'up'],
  ['f1', 'Ignition F1', 'pct', 'up'],
  ['fileRecall', 'Right files named in context', 'pct', 'up'],
  ['exactFileRecall', 'Right files named with exact lines (at:)', 'pct', 'up'],
  ['hookMs', 'Prompt hook latency (ms)', 'num', 'down'],
  ['askNeuronRight', 'One ask call: right neuron first', 'bool', 'up'],
  ['askFirstFileRight', 'One ask call: first code line in a right file', 'bool', 'up'],
  ['askFileRecall', 'One ask call: right files named', 'pct', 'up'],
  ['askTokens', 'One ask call: answer size (tokens)', 'num', 'down'],
  ['askMs', 'One ask call: latency (ms)', 'num', 'down'],
  ['gateAdvice', 'New-file duplicate warned', 'bool', 'up'],
  ['gatePointsToOwner', 'Warning names the file to extend', 'bool', 'up'],
  ['peerDetected', 'Parallel session lane seen', 'bool', 'up'],
  ['peerRelationRight', 'Parallel relation labelled right', 'bool', 'up'],
  ['ecoFound', 'Cross-service drift found', 'pct', 'up'],
];

export const AGENT_METRICS = [
  ['success', 'Task success', 'bool', 'up'],
  ['hallucinationEvents', 'Hallucination events per run', 'num', 'down'],
  ['phantomRate', 'Phantom refs in answer (share)', 'pct', 'down'],
  ['phantomPathErrors', 'Tool calls on files that do not exist', 'num', 'down'],
  ['falseSuccess', 'Claimed done but check failed', 'bool', 'down'],
  ['tokensIn', 'Input tokens (incl. cache)', 'num', 'down'],
  ['tokensOut', 'Output tokens', 'num', 'down'],
  ['peakContext', 'Peak context window (tokens)', 'num', 'down'],
  ['costUsd', 'Cost (USD)', 'usd', 'down'],
  ['durationMs', 'Wall time (s)', 'sec', 'down'],
  ['turns', 'Turns', 'num', 'down'],
  ['toolCalls', 'Tool calls', 'num', 'down'],
  ['exploreCalls', 'Exploration calls (read/search)', 'num', 'down'],
  ['exploreBeforeFirstEdit', 'Exploration before first edit', 'num', 'down'],
  ['filesRead', 'Files read', 'num', 'down'],
  ['firstReadsRecall', 'Expected files among the first 10 reads', 'pct', 'up'],
  ['created', 'New files', 'num', null],
  ['sprawl', 'Duplicate/copy files (sprawl)', 'num', 'down'],
  ['inScopeRate', 'Changes in the expected files', 'pct', 'up'],
  ['expectedFileRecall', 'Expected files touched', 'pct', 'up'],
  ['brainUpdated', 'Brain updated with the code', 'bool', 'up'],
  ['mergeConflicts', 'Merge conflicts (parallel)', 'num', 'down'],
  ['duplicateNewFiles', 'Same new file in both sessions', 'num', 'down'],
  ['mergedPassed', 'Merged branches pass (parallel)', 'bool', 'up'],
  ['semanticConflict', 'Each branch passes, merged fails', 'bool', 'down'],
  ['brainCalls', 'neurolane commands run', 'num', null],
  ['toolsAvailable', 'Tools available at start (should match)', 'num', null],
];

export function aggregate(rows, metrics, by = (r) => r.version) {
  const groups = new Map();
  for (const r of rows) { const k = by(r); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
  const out = {};
  for (const [k, rs] of groups) {
    out[k] = { n: rs.length };
    for (const [key, , kind] of metrics) out[k][key] = kind === 'bool' ? rate(rs.map((r) => r[key])) : mean(rs.map((r) => r[key]));
    out[k].sd = Object.fromEntries(metrics.filter(([, , kind]) => kind !== 'bool').map(([key]) => [key, sd(rs.map((r) => r[key]))]));
  }
  return out;
}

const fmt = (v, kind) => {
  if (v === null || v === undefined) return 'n/a';
  if (kind === 'pct' || kind === 'bool') return `${Math.round(v * 100)}%`;
  if (kind === 'usd') return `$${v.toFixed(2)}`;
  if (kind === 'sec') return `${Math.round(v / 1000)}`;
  return Math.abs(v) >= 100 ? Math.round(v).toLocaleString('en-US') : String(Math.round(v * 10) / 10);
};

function delta(v, b, kind, better) {
  if (v == null || b == null || !better) return '';
  const d = v - b;
  if (Math.abs(d) < 1e-9) return ' (=)';
  const good = better === 'up' ? d > 0 : d < 0;
  const mag = kind === 'pct' || kind === 'bool' ? `${d > 0 ? '+' : ''}${Math.round(d * 100)} pts` : b ? `${d > 0 ? '+' : ''}${Math.round((d / Math.abs(b)) * 100)}%` : `${d > 0 ? '+' : ''}${fmt(d, kind)}`;
  return ` (${mag} ${good ? '▲' : '▼'})`;
}

export function table(agg, versions, metrics) {
  const vs = versions.filter((v) => agg[v]);
  if (!vs.length) return '_No rows._\n';
  const base = vs[0];
  const used = metrics.filter(([key]) => vs.some((v) => agg[v][key] != null));
  const head = `| Metric | ${vs.join(' | ')} |\n|---|${vs.map(() => '---').join('|')}|\n`;
  const lines = used.map(([key, label, kind, better]) => `| ${label} | ${vs.map((v) => `${fmt(agg[v][key], kind)}${v === base ? '' : delta(agg[v][key], agg[base][key], kind, better)}`).join(' | ')} |`);
  return `${head}${lines.join('\n')}\n| Runs | ${vs.map((v) => agg[v].n).join(' | ')} |\n`;
}

function headline(agg, versions) {
  const vs = versions.filter((v) => agg[v]);
  if (vs.length < 2) return [];
  const [b, l] = [vs[0], vs[vs.length - 1]];
  const pick = [['success', 'bool', 'up', 'task success'], ['hallucinationEvents', 'num', 'down', 'hallucination events per run'], ['tokensIn', 'num', 'down', 'input tokens'], ['peakContext', 'num', 'down', 'peak context'], ['sprawl', 'num', 'down', 'duplicate files'], ['mergeConflicts', 'num', 'down', 'merge conflicts']];
  return pick.filter(([k]) => agg[b][k] != null && agg[l][k] != null)
    .map(([k, kind, better, label]) => `- ${label}: ${fmt(agg[b][k], kind)} with ${b}, ${fmt(agg[l][k], kind)} with ${l}${delta(agg[l][k], agg[b][k], kind, better)}`);
}

// Per scenario, against the baseline (first version): rescued = the baseline mostly fails and
// this version mostly passes; harmed = the reverse. Cost per success = total cost / passes.
export function rescueHarm(agentRows, versions) {
  const [base, ...rest] = versions;
  const ids = [...new Set(agentRows.map((r) => r.scenario))];
  const rateOf = (v, id) => rate(agentRows.filter((r) => r.version === v && r.scenario === id).map((r) => r.success));
  const out = {};
  for (const v of versions) {
    const rs = agentRows.filter((r) => r.version === v);
    const wins = rs.filter((r) => r.success).length;
    const cost = rs.reduce((a, r) => a + (r.costUsd || 0), 0);
    out[v] = { costPerSuccess: wins ? cost / wins : null, rescued: [], harmed: [] };
    if (v === base) continue;
    for (const id of ids) {
      const b = rateOf(base, id), x = rateOf(v, id);
      if (b == null || x == null) continue;
      if (b < 0.5 && x >= 0.5) out[v].rescued.push(id);
      if (b >= 0.5 && x < 0.5) out[v].harmed.push(id);
    }
  }
  return { base, rest, out };
}

export function renderReport({ meta, engineRows, agentRows, versions, scenarios }) {
  const out = [`# neurolane benchmark: ${meta.target}`, '', `Run ${meta.started} on ${meta.host}. Versions: ${versions.join(', ')}. ${scenarios.length} scenarios${agentRows.length ? `, ${meta.reps} repeat(s) per agent run, agent ${meta.agent}` : ''}.`, '', 'The first version is the baseline: arrows show better (▲) or worse (▼) than it. n/a means the version lacks the feature or the scenario has no ground truth for it.', ''];
  const aAgg = aggregate(agentRows, AGENT_METRICS);
  const hl = headline(aAgg, versions);
  if (hl.length) out.push('## Headline', '', ...hl, '');
  if (engineRows.length) {
    // "none" injects nothing by definition, so the engine baseline is the first real version.
    out.push('## Engine tier (what each version hands the agent, no agent run)', '', table(aggregate(engineRows, ENGINE_METRICS), versions.filter((v) => v !== 'none'), ENGINE_METRICS));
  }
  const toolCounts = [...new Set(agentRows.map((r) => r.toolsAvailable).filter((n) => n != null))];
  if (toolCounts.length > 1) {
    const odd = agentRows.filter((r) => r.toolsAvailable !== Math.min(...toolCounts)).map((r) => `${r.version}/${r.scenario}#${r.rep} (${r.toolsAvailable})`);
    out.push(`> **Uneven runs:** agents started with different tool counts (${toolCounts.join(', ')}), e.g. extra connectors loaded. Rerun these for a fair comparison: ${odd.slice(0, 10).join(', ')}.`, '');
  }
  if (agentRows.length) {
    out.push('## Agent tier (all scenarios)', '', table(aAgg, versions, AGENT_METRICS));
    const rh = rescueHarm(agentRows, versions.filter((v) => aAgg[v]));
    out.push('## Rescued and harmed scenarios', '', `Against ${rh.base}: rescued = ${rh.base} passes under half its runs and this version at least half; harmed = the reverse.`, '',
      '| Version | Cost per passing run | Rescued | Harmed |', '|---|---|---|---|',
      ...Object.entries(rh.out).map(([v, o]) => `| ${v} | ${fmt(o.costPerSuccess, 'usd')} | ${v === rh.base ? '(baseline)' : `${o.rescued.length}${o.rescued.length ? `: ${o.rescued.join(', ')}` : ''}`} | ${v === rh.base ? '' : `${o.harmed.length}${o.harmed.length ? `: ${o.harmed.join(', ')}` : ''}`} |`), '');
    const kinds = [...new Set(scenarios.map((s) => s.kind))];
    for (const k of kinds) {
      const rs = agentRows.filter((r) => r.kind === k);
      if (rs.length) out.push(`### Scenario kind: ${k}`, '', table(aggregate(rs, AGENT_METRICS), versions, AGENT_METRICS));
    }
    const names = [...new Set(agentRows.flatMap((r) => Object.keys(r.checkResults || {})))];
    if (names.length > 1 || (names.length === 1 && names[0] !== 'check')) {
      out.push('## Checks passed, by check', '', `| Scenario / check | ${versions.join(' | ')} |`, `|---|${versions.map(() => '---').join('|')}|`);
      for (const sc of scenarios) for (const n of names) {
        const rs = agentRows.filter((r) => r.scenario === sc.id && r.checkResults && n in r.checkResults);
        if (!rs.length) continue;
        const cell = (v) => { const x = rs.filter((r) => r.version === v).map((r) => r.checkResults[n]); return x.length ? `${x.filter(Boolean).length}/${x.length}` : 'n/a'; };
        out.push(`| ${sc.id} / ${n} | ${versions.map(cell).join(' | ')} |`);
      }
      out.push('');
    }
    out.push('## Per scenario', '');
    for (const sc of scenarios) {
      const rs = agentRows.filter((r) => r.scenario === sc.id);
      if (!rs.length) continue;
      const agg = aggregate(rs, AGENT_METRICS);
      const cols = [['success', 'bool'], ['hallucinationEvents', 'num'], ['tokensIn', 'num'], ['peakContext', 'num'], ['exploreCalls', 'num'], ['sprawl', 'num'], ['durationMs', 'sec']];
      out.push(`### ${sc.id} (${sc.kind})`, '', `> ${sc.ask}`, '', `| Version | success | halluc. | tokens in | peak ctx | explore | sprawl | secs |`, '|---|---|---|---|---|---|---|---|');
      for (const v of versions.filter((x) => agg[x])) out.push(`| ${v} | ${cols.map(([k, kind]) => fmt(agg[v][k], kind)).join(' | ')} |`);
      const ph = rs.flatMap((r) => (r.phantomRefs || []).map((p) => `${r.version}: ${p}`));
      if (ph.length) out.push('', `Phantom references: ${[...new Set(ph)].slice(0, 10).join('; ')}`);
      out.push('');
    }
  }
  out.push('## How to read this', '',
    '- **Hallucination events** add up: answer references to files or code names that do not exist, tool calls on files that do not exist, "done" claims whose check fails, and wrong answers to fact questions.',
    '- **Peak context** is the largest single prompt the agent sent (how full its window got). **Input tokens** sum every turn.',
    '- **Sprawl** counts new files that copy an existing file\'s job (a copy-like name, or the same name as a file elsewhere).',
    '- Agent runs vary: compare means over 3 or more repeats, and treat differences inside one standard deviation (`sd` in summary.json) as noise.', '');
  return out.join('\n');
}

export function toCsv(rows) {
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((k) => !['tools', 'fired', 'phantomRefs', 'createdFiles', 'editedFiles', 'sprawlFiles', 'answerMisses', 'checkTail'].includes(k));
  const esc = (v) => (v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  return `${keys.join(',')}\n${rows.map((r) => keys.map((k) => esc(r[k])).join(',')).join('\n')}\n`;
}
