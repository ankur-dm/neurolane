#!/usr/bin/env node
// How accurate is `review`? Measures one package, given one or more of its unpacked releases, oldest first:
//   false alarms  real release-to-release diffs, which shipped: any reported break is probably wrong
//   recall        a required parameter planted into definitions that have callers elsewhere:
//                 reported as a break, listed as "not checked", or missed without a word
// Usage: node scripts/bench/review-accuracy.mjs [--brain <dir>] [--plants 15] [--seed 42] <release dir>...
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scanText } from '../../brain/engine/codeindex.mjs';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i < 0 ? fallback : args.splice(i, 2)[1];
};
const BRAIN = path.resolve(opt('--brain', path.join(path.dirname(fileURLToPath(import.meta.url)), '../../brain')));
const PLANTS = Number(opt('--plants', 15));
let seed = Number(opt('--seed', 42));
const random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;

// The parameter planted at the front of a signature, per language the plants know how to write.
const PARAM = { py: 'zz_new, ', go: 'zzNew int, ', java: 'int zzNew, ', kt: 'zzNew: Int, ', ts: 'zzNew: number, ' };
const extOf = (f) => f.split('.').pop();
const isTest = (f) => /(^|\/)(tests?|spec|_?examples?)\/|_test\.go$|(^|\/)test_/.test(f);
const isDefLine = (l) => /\b(def|func|function|fun)\s/.test(l);
const isComment = (l) => /^\s*(#|\/\/|\*)/.test(l);
const callOf = (name) => new RegExp(`(?<![\\w$])${name.replace(/\$/g, '\\$&')}\\(`);

// Release archives wrap the code in folders of one entry each (and the folder names carry the
// version): start below them, so the same file has the same path in every release.
function unwrap(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  return entries.length === 1 && entries[0].isDirectory() ? unwrap(path.join(dir, entries[0].name)) : dir;
}

function load(release) {
  const root = unwrap(release), files = {};
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (!/^(node_modules|dist|docs?)$/.test(e.name)) walk(p); }
      else if (PARAM[extOf(e.name)] && !/\.d\.ts$/.test(e.name)) files[path.relative(root, p)] = fs.readFileSync(p, 'utf8');
    }
  };
  walk(root);
  return files;
}

// A throwaway repo with the files committed and a fresh brain from BRAIN's engine.
function sandbox(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-accuracy-'));
  for (const part of ['neurolane.mjs', 'engine', 'setup']) fs.cpSync(path.join(BRAIN, part), path.join(dir, 'brain', part), { recursive: true });
  const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  const write = (f, text) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); };
  const nl = (...a) => spawnSync('node', ['brain/neurolane.mjs', ...a], { cwd: dir, encoding: 'utf8', maxBuffer: 1 << 28 }).stdout;
  for (const [f, text] of Object.entries(files)) write(f, text);
  git('init', '-q', '-b', 'main');
  nl('init', '--vision', 'accuracy check');
  git('add', '-A');
  git('-c', 'user.name=bench', '-c', 'user.email=bench@neurolane.invalid', 'commit', '-qm', 'base');
  return { dir, write, review: () => JSON.parse(nl('review', '--json')), drop: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

// Definitions a plant can go in: one definition of the name in the package, called outside its own line.
function plantable(files) {
  const code = Object.entries(files).filter(([f]) => !isTest(f)), count = new Map(), found = [];
  const defs = Object.entries(files).flatMap(([f, text]) => scanText(text, f).map((d) => ({ ...d, file: f })));
  for (const d of defs) count.set(d.name, (count.get(d.name) || 0) + 1);
  for (const d of defs) {
    if (isTest(d.file) || !['function', 'method'].includes(d.kind) || !d.sig || count.get(d.name) > 1) continue;
    if (/^__|^constructor$/.test(d.name) || d.name.length < 3 || !callOf(d.name).test(files[d.file].split('\n')[d.line - 1])) continue;
    const called = code.some(([f, text]) => text.split('\n').some((l, i) => callOf(d.name).test(l) && !(f === d.file && i === d.line - 1) && !isComment(l) && !isDefLine(l)));
    if (called) found.push(d);
  }
  return found;
}

function plant(text, d) {
  const lines = text.split('\n'), param = PARAM[extOf(d.file)];
  const head = lines[d.line - 1], at = head.search(callOf(d.name)) + d.name.length + 1, rest = head.slice(at);
  if (!rest.trim()) { // parameters start on the next line
    lines.splice(d.line + (/^\s*(self|cls),\s*$/.test(lines[d.line]) ? 1 : 0), 0, `    ${param.trim()}`);
  } else {
    const self = rest.match(/^\s*(self|cls)\s*,?\s*/), after = self ? rest.slice(self[0].length) : rest;
    lines[d.line - 1] = head.slice(0, at) + (self ? `${self[1]}, ` : '') + (/^\s*\)/.test(after) ? param.replace(/, $/, '') : param) + after;
  }
  return lines.join('\n');
}

const releases = args;
if (!releases.length) { console.error('usage: review-accuracy.mjs [--brain <dir>] [--plants 15] [--seed 42] <release dir>...'); process.exit(1); }

const first = load(releases[0]), pool = plantable(first), box = sandbox(first);
const picks = [];
while (picks.length < PLANTS && pool.length) picks.push(pool.splice(Math.floor(random() * pool.length), 1)[0]);
const got = { break: [], 'not checked': [], missed: [] };
for (const d of picks) {
  box.write(d.file, plant(first[d.file], d));
  const o = box.review();
  const how = o.breaks.some((b) => b.name === d.name) ? 'break' : (o.not_checked || []).some((b) => b.name === d.name) ? 'not checked' : 'missed';
  got[how].push(`${d.name} (${d.file}:${d.line})`);
  box.write(d.file, first[d.file]);
}
box.drop();
console.log(`planted ${picks.length}: ${got.break.length} reported as breaks, ${got['not checked'].length} listed as not checked, ${got.missed.length} missed`);
for (const m of got.missed) console.log(`  missed ${m}`);

let before = first;
for (const release of releases.slice(1)) {
  const after = load(release), b = sandbox(before);
  for (const f of Object.keys(before)) if (!(f in after)) fs.rmSync(path.join(b.dir, f));
  for (const [f, text] of Object.entries(after)) b.write(f, text);
  const o = b.review();
  console.log(`diff to ${path.basename(release)}: ${o.files.length} files, ${o.changed.length} definitions changed, ${o.breaks.length} alarm(s)`);
  for (const x of o.breaks) console.log(`  ${x.file}:${x.line} ${x.name}: ${x.why}`);
  b.drop();
  before = after;
}
