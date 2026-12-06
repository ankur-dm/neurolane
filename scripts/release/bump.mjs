#!/usr/bin/env node
// Prepare a release: set the version everywhere and roll CHANGELOG "Unreleased" into it.
// Usage: node scripts/release/bump.mjs <major|minor|patch|X.Y.Z[-pre]>
// Then: commit "Release vX.Y.Z" in a PR and merge it; on main, .github/workflows/release.yml
// sees the new version, tests, builds, tags vX.Y.Z and publishes the GitHub Release.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SEMVER, readVersions } from './lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const fail = (m) => { console.error(m); process.exit(1); };

const arg = process.argv[2];
if (!arg) fail('Usage: node scripts/release/bump.mjs <major|minor|patch|X.Y.Z[-pre]>');
const { pkg: cur } = readVersions(ROOT);
const m = cur.match(SEMVER);
if (!m) fail(`package.json version ${cur} is not semver.`);
const [maj, min, pat] = m.slice(1, 4).map(Number);
const next = { major: `${maj + 1}.0.0`, minor: `${maj}.${min + 1}.0`, patch: `${maj}.${min}.${pat + 1}` }[arg] || arg;
if (!SEMVER.test(next)) fail(`${next} is not a semver version.`);

const clPath = path.join(ROOT, 'CHANGELOG.md');
const cl = fs.readFileSync(clPath, 'utf8');
if (cl.includes(`## [${next}]`)) fail(`CHANGELOG.md already has a section for ${next}.`);
const un = cl.match(/## \[Unreleased\]\n([\s\S]*?)(?=\n## \[|\n\[[^\]]+\]:|$)/);
if (!un || !un[1].trim()) fail('CHANGELOG.md has nothing under "## [Unreleased]". Describe the changes there first.');

const date = new Date().toISOString().slice(0, 10);
const repo = 'https://github.com/ankur-dm/neurolane';
let out = cl.replace(/## \[Unreleased\]\n[\s\S]*?(?=\n## \[|\n\[[^\]]+\]:|$)/, `## [Unreleased]\n\n## [${next}] - ${date}\n${un[1].replace(/\s+$/, '')}\n`);
out = out.replace(/^\[Unreleased\]:.*$/m, `[Unreleased]: ${repo}/compare/v${next}...HEAD\n[${next}]: ${repo}/${cur === next ? 'releases/tag/v' + next : `compare/v${cur}...v${next}`}`);
fs.writeFileSync(clPath, out);

const pj = path.join(ROOT, 'package.json');
fs.writeFileSync(pj, fs.readFileSync(pj, 'utf8').replace(/"version":\s*"[^"]+"/, `"version": "${next}"`));
const vf = path.join(ROOT, 'brain/engine/version.mjs');
fs.writeFileSync(vf, fs.readFileSync(vf, 'utf8').replace(/VERSION\s*=\s*'[^']+'/, `VERSION = '${next}'`));

console.log(`Bumped ${cur} -> ${next}. Next: commit "Release v${next}" and merge it to main.
The release workflow then tags v${next} and publishes the GitHub Release.`);
