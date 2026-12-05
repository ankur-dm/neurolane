#!/usr/bin/env node
// Build the release archives for the current version into dist/:
//   neurolane-vX.Y.Z.tar.gz, neurolane-vX.Y.Z.zip, SHA256SUMS, RELEASE_NOTES.md
// Each archive has one top folder, neurolane-vX.Y.Z/, holding brain/ (the CLI, engine,
// skills, hooks and protocol, never any user data) plus README, CHANGELOG and LICENSE.
// Usage: node scripts/release/build.mjs [--tag vX.Y.Z]   (with --tag, fail unless it matches)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readVersions, changelogSection } from './lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const fail = (m) => { console.error(m); process.exit(1); };

const { pkg, engine } = readVersions(ROOT);
if (pkg !== engine) fail(`Version mismatch: package.json has ${pkg}, brain/engine/version.mjs has ${engine}. Run scripts/release/bump.mjs.`);
const version = pkg;
const tagIdx = process.argv.indexOf('--tag');
if (tagIdx > 0) {
  const tag = process.argv[tagIdx + 1] || '';
  if (tag !== `v${version}`) fail(`Tag ${tag} does not match version ${version} (expected v${version}).`);
}
const notes = changelogSection(fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8'), version);
if (!notes) fail(`CHANGELOG.md has no "## [${version}]" section. Run scripts/release/bump.mjs.`);

// What ships. User data (nodes/, lanes/, _archive/, schema.yaml, synapses.yaml, generated indexes)
// is never included, so extracting a release over an existing brain/ cannot overwrite it.
const SHIP = ['brain/neurolane.mjs', 'brain/engine', 'brain/setup', 'brain/git-hooks', 'brain/README.md', 'README.md', 'CHANGELOG.md', 'LICENSE'];

const name = `neurolane-v${version}`;
const dist = path.join(ROOT, 'dist');
fs.rmSync(dist, { recursive: true, force: true });
const stage = path.join(dist, name);
for (const rel of SHIP) fs.cpSync(path.join(ROOT, rel), path.join(stage, rel), { recursive: true });
fs.chmodSync(path.join(stage, 'brain/neurolane.mjs'), 0o755);
fs.chmodSync(path.join(stage, 'brain/git-hooks/post-merge'), 0o755);

const run = (cmd, args) => execFileSync(cmd, args, { cwd: dist, stdio: 'inherit' });
run('tar', ['-czf', `${name}.tar.gz`, name]);
run('zip', ['-qrX', `${name}.zip`, name]);
fs.rmSync(stage, { recursive: true });

const sums = [`${name}.tar.gz`, `${name}.zip`].map((f) => `${crypto.createHash('sha256').update(fs.readFileSync(path.join(dist, f))).digest('hex')}  ${f}`);
fs.writeFileSync(path.join(dist, 'SHA256SUMS'), `${sums.join('\n')}\n`);

const repo = process.env.GITHUB_REPOSITORY || 'ankur-dm/neurolane';
const url = `https://github.com/${repo}/releases/download/v${version}/${name}.tar.gz`;
fs.writeFileSync(path.join(dist, 'RELEASE_NOTES.md'), `${notes.trim()}

## Install or upgrade

From the root of your repo (an upgrade never touches your neurons, lanes, schema or synapses):

\`\`\`sh
rm -rf brain/engine brain/setup brain/git-hooks
curl -fsSL ${url} | tar -xz --strip-components=1 ${name}/brain
node brain/neurolane.mjs init            # first install only
node brain/neurolane.mjs install --target all   # or claude, agents, gemini, copilot
\`\`\`

Verify the download against \`SHA256SUMS\`. See the README for every agent platform.
`);
console.log(`Built dist/${name}.tar.gz, dist/${name}.zip, dist/SHA256SUMS and dist/RELEASE_NOTES.md`);
