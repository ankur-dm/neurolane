# Versioning and releases

neurolane has one version for the whole repo: the CLI, the engine, the `brain-*` skills, the hooks and the protocol ship together. The skills are thin prompts over CLI commands, so a skill and the CLI it calls must always come from the same release.

The version lives in `package.json` and `brain/engine/version.mjs`. Tests fail if they differ. `node brain/neurolane.mjs version` prints it, and `install` stamps it into the protocol block and each `SKILL.md`, so you can see which release an agent is reading.

## What a version number promises

neurolane follows [Semantic Versioning](https://semver.org/). Its public contract is:

- the CLI commands, their flags and their output that skills and hooks parse,
- the brain file format (`nodes/*.md` frontmatter, `synapses.yaml`, `lanes/*.yaml`, `schema.yaml`),
- the hook commands written into agent settings, and the install targets and paths.

| Change | Bump |
| --- | --- |
| Remove or rename a command or flag, change the brain file format so existing brains need a migration, move where `install` writes files | **major** (minor while on 0.x) |
| New command, flag, skill, install target or schema key that old brains don't need | **minor** |
| Bug fix, wording, docs, faster code | **patch** |

While the version is `0.x`, a breaking change bumps the minor number and the changelog says how to migrate.

## Cutting a release

1. Make sure `## [Unreleased]` in `CHANGELOG.md` lists what changed (Added, Changed, Deprecated, Removed, Fixed).
2. On a branch, run `node scripts/release/bump.mjs patch` (or `minor`, `major`, or an exact `1.2.0-rc.1`). It sets both version files and moves the Unreleased notes into a dated section.
3. Open a PR titled `Release vX.Y.Z` and merge it once CI passes.
4. Tag the merge commit and push the tag:

   ```sh
   git tag vX.Y.Z <merge commit> && git push origin vX.Y.Z
   ```

5. The `release` workflow runs the tests on Node 18, 20 and 22, checks that the tag matches the version, runs `scripts/release/build.mjs`, and publishes a GitHub Release with the changelog section as notes and these assets:
   - `neurolane-vX.Y.Z.tar.gz` and `neurolane-vX.Y.Z.zip`
   - `SHA256SUMS`

   A version with a pre-release suffix (`-rc.1`, `-beta.2`) is published as a pre-release and never becomes "latest".

To try the build locally: `npm run build` writes the same files to `dist/`.

## Fixing a bad release

Never move or reuse a tag: people pin to it. Publish a new patch release with the fix, and mark the bad GitHub Release as a pre-release or edit its notes to point to the fix.
