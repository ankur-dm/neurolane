// Shared helpers for the release scripts. Zero dependencies.
import fs from 'node:fs';
import path from 'node:path';

export const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?$/;

export function readVersions(root) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  const src = fs.readFileSync(path.join(root, 'brain/engine/version.mjs'), 'utf8');
  const engine = (src.match(/VERSION\s*=\s*'([^']+)'/) || [])[1];
  return { pkg, engine };
}

// The body of "## [x.y.z] - date" in a Keep a Changelog file, without its heading.
export function changelogSection(md, version) {
  const lines = md.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`## [${version}]`));
  if (start < 0) return null;
  let end = lines.findIndex((l, i) => i > start && /^## \[/.test(l));
  if (end < 0) end = lines.length;
  return lines.slice(start + 1, end).filter((l) => !/^\[[^\]]+\]:\s/.test(l)).join('\n').trim();
}
